"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { handleAwardsOperation, CATALOG } = require("./awards");
class HttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fixture() {
  const rows = new Map(Object.entries({
    "leadership/exec": {role:"admin",name:"CEO"},
    "leadership/ops": {role:"operations_manager",name:"Operations"},
    "leadership/pr": {role:"pr",name:"PR"},
    "leadership/fleet": {role:"department_manager",department:"Fleet Management",name:"Fleet Manager"},
    "drivers/driver-a": {name:"Anthony M",authUid:"user-a",driverId:"101",status:"Active"},
    "drivers/driver-b": {name:"Angela L",authUid:"user-b",driverId:"102",status:"Active"},
    "drivers/unlinked": {name:"No account"},
    "drivers/driver-exec": {name:"CEO",authUid:"exec",driverId:"100",status:"Active"}
  }));
  let seq=0;
  const snapshot = path => ({id:path.split("/").at(-1),exists:rows.has(path),data:()=>rows.get(path),get:key=>rows.get(path)?.[key]});
  function query(col, predicates=[], cap=Infinity, sorting=false) {
    return {
      doc(id="audit-"+(++seq)) {const path=col+"/"+id;return {path,get:async()=>snapshot(path)};},
      where(key, op, val) {assert.equal(op,"==");return query(col,[...predicates,d=>d[key]===val],cap,sorting);},
      orderBy() {return query(col,predicates,cap,true);},
      limit(n) {return query(col,predicates,n,sorting);},
      async get() {let docs=[...rows.keys()].filter(p=>p.startsWith(col+"/")).map(snapshot).filter(d=>predicates.every(p=>p(d.data())));if(sorting)docs.reverse();return {docs:docs.slice(0,cap)};}
    };
  }
  const db={collection:query,async runTransaction(fn){const writes=[];await fn({get:async ref=>snapshot(ref.path),set:(ref,data)=>writes.push([ref.path,data])});for(const [p,d] of writes)rows.set(p,d);}};
  const deps={db,FieldValue:{serverTimestamp:()=>({toDate:()=>new Date("2026-12-25T12:00:00.000Z")})},HttpsError};
  const call=(uid,operation,params={})=>handleAwardsOperation({auth:uid?{uid}:null,data:{operation,...params}},deps);
  return {rows,call};
}

const nominate={driverDocId:"driver-a",awardCode:"driver-month",period:"2026-12",reason:"Exemplary professional conduct",mode:"nominate"};
test("catalog and authenticated, private access",async()=>{
 const {call}=fixture();assert.equal(CATALOG.length,27);
 assert.equal(CATALOG.filter(a=>a.code.startsWith("referral-")).length,6);
 assert.equal(new Set(CATALOG.map(a=>a.code)).size,CATALOG.length);
 assert.equal((await call("user-a","awardsMine")).awards.length,0);
 await assert.rejects(call(null,"awardsMine"),{code:"unauthenticated"});
 await assert.rejects(call("user-a","awardsList"),{code:"permission-denied"});
 await assert.rejects(call("user-a","awardsSubmit",nominate),{code:"permission-denied"});
 assert.equal((await call("pr","awardsList")).canReview,false);
 assert.equal((await call("exec","awardsList")).canReview,true);
});
test("nominate, review, duplicate prevention, private personal awards and revoke with history",async()=>{
 const {call}=fixture();await call("pr","awardsSubmit",nominate);
 let r=(await call("exec","awardsList")).awards[0];assert.equal(r.status,"Pending");assert.equal((await call("user-a","awardsMine")).awards.length,0);
 await assert.rejects(call("ops","awardsSubmit",{...nominate,mode:"issue"}),{code:"already-exists"});
 await assert.rejects(call("pr","awardsReview",{id:r.id,revision:1,action:"approve",note:""}),{code:"permission-denied"});
 await call("exec","awardsReview",{id:r.id,revision:1,action:"approve",note:"Verified"});
 assert.equal((await call("user-a","awardsMine")).awards.length,1);assert.equal((await call("user-b","awardsMine")).awards.length,0);
 assert.equal("events" in (await call("user-a","awardsMine")).awards[0],false);
 assert.equal((await call("exec","awardsList",{driverDocId:"driver-b"})).awards.length,0);
 await assert.rejects(call("exec","awardsReview",{id:r.id,revision:1,action:"revoke",note:"Correction"}),{code:"aborted"});
 await assert.rejects(call("exec","awardsReview",{id:r.id,revision:2,action:"revoke",note:""}),{code:"invalid-argument"});
 await call("exec","awardsReview",{id:r.id,revision:2,action:"revoke",note:"Correction"});
 assert.equal((await call("user-a","awardsMine")).awards.length,0);
 r=(await call("exec","awardsList",{driverDocId:"driver-a"})).awards[0];
 assert.equal(r.status,"Revoked");assert.deepEqual(r.events.map(e=>e.action),["Nominated","Approved","Revoked"]);assert.equal("actorUid" in r.events[0],false);
});
test("direct issue, service milestones, deny/re-nominate, self-awards and invalid member validation",async()=>{
 const {call,rows}=fixture();
 await assert.rejects(call("pr","awardsSubmit",{...nominate,mode:"issue"}),{code:"permission-denied"});
 await assert.rejects(call("exec","awardsSubmit",{...nominate,mode:"issue",driverDocId:"driver-exec"}),{code:"permission-denied"});
 await assert.rejects(call("exec","awardsSubmit",{...nominate,driverDocId:"unlinked"}),{code:"not-found"});
 await assert.rejects(call("exec","awardsSubmit",{...nominate,period:"not-a-month"}),{code:"invalid-argument"});
 await call("ops","awardsSubmit",{...nominate,awardCode:"miles-10000",mode:"issue",reason:"Verified 10,000 lifetime miles"});
 await assert.rejects(call("exec","awardsSubmit",{...nominate,awardCode:"miles-10000",period:"2027-01",mode:"issue"}),{code:"already-exists"});
 await call("pr","awardsSubmit",nominate);
 const pending=(await call("exec","awardsList")).awards.find(a=>a.status==="Pending");
 await call("ops","awardsReview",{id:pending.id,revision:1,action:"deny",note:"Need verification"});
 await call("pr","awardsSubmit",nominate);
 const again=(await call("exec","awardsList")).awards.find(a=>a.id===pending.id);
 assert.equal(again.revision,3);assert.equal(again.events.length,3);
 rows.delete("drivers/driver-a");
 assert.equal((await call("user-a","awardsMine")).awards.length,0);
 await assert.rejects(call("exec","awardsReview",{id:again.id,revision:3,action:"approve",note:""}),{code:"failed-precondition"});
});
