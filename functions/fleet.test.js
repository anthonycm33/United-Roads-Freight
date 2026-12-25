"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { handleFleetOperation, SEEDS } = require("./fleet");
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
    "drivers/unlinked": {name:"No account"}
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
  const call=(uid,operation,params={})=>handleFleetOperation({auth:uid?{uid}:null,data:{operation,...params}},deps);
  return {rows,call};
}
const update = (id,revision,status,driverDocId="",notes="")=>({id,revision,status,driverDocId,notes});
test("seed roster, authenticated access, and read-only leadership",async()=>{
  const {call}=fixture();
  assert.equal(SEEDS.size,24);
  await assert.rejects(call(null,"fleetList"),{code:"unauthenticated"});
  await assert.rejects(call("user-a","fleetList"),{code:"permission-denied"});
  const admin=await call("exec","fleetList");
  assert.equal(admin.assets.length,24); assert.equal(admin.drivers.length,2);
  assert.equal(admin.assets.filter(a=>a.status==="Assigned").length,8);
  assert.equal(admin.assets.filter(a=>a.status==="Available").length,14);
  assert.equal(admin.assets.filter(a=>a.status==="Testing").length,2);
  assert.equal(admin.assets.find(a=>a.id==="truck-2287").operator,"Anthony M");
  assert.equal(admin.assets.find(a=>a.id==="truck-2287").needsLink,true);
  const pr=await call("pr","fleetList");
  assert.equal(pr.canManage,false);assert.deepEqual(pr.drivers,[]);
  assert.equal("assignedDriverDocId" in pr.assets[0],false);
  assert.equal(JSON.stringify(admin).includes("user-a"),false);
  await assert.rejects(call("pr","fleetUpdate",update("truck-2287",0,"Available")),{code:"permission-denied"});
  assert.equal((await call("fleet","fleetList")).canManage,true);
});
test("link, duplicate prevention, multi-unit assignment, stale updates, release and history",async()=>{
  const {call,rows}=fixture();
  await assert.rejects(call("exec","fleetUpdate",update("truck-2287",0,"Assigned")),{code:"invalid-argument"});
  await assert.rejects(call("exec","fleetUpdate",update("truck-2287",0,"Assigned","unlinked")),{code:"not-found"});
  await call("exec","fleetUpdate",update("truck-2287",0,"Assigned","driver-a","First link"));
  await call("ops","fleetUpdate",update("trailer-81101",0,"Assigned","driver-a"));
  assert.equal((await call("user-a","fleetMine")).units.length,2);
  assert.equal((await call("user-b","fleetMine")).units.length,0);
  await assert.rejects(call("exec","fleetUpdate",update("truck-2287",0,"Available")),{code:"aborted"});
  await call("exec","fleetUpdate",update("truck-2287",1,"Assigned","driver-b"));
  assert.equal((await call("user-b","fleetMine")).units[0].number,"2287");
  await call("exec","fleetUpdate",update("truck-2287",2,"Available"));
  assert.equal((await call("user-b","fleetMine")).units.length,0);
  const result=await call("exec","fleetList");
  assert.equal(result.assets.find(a=>a.id==="truck-2287").operator,"");
  assert.deepEqual(result.history.map(h=>h.action),["Released","Reassigned","Linked assignment","Linked assignment"]);
  assert.equal(result.history[0].from.operator,"Angela L");
  assert.equal(JSON.stringify(result.history).includes("user-b"),false);
  rows.delete("drivers/driver-a");
  assert.equal((await call("user-a","fleetMine")).units.length,0);
  assert.equal((await call("exec","fleetList")).assets.find(a=>a.id==="trailer-81101").missingMember,true);
});
test("add custom unit, validate fields and reject duplicate seed number",async()=>{
  const {call}=fixture();
  const payload={type:"Truck",number:"2287",group:"Company",status:"Available",model:"T680"};
  await assert.rejects(call("exec","fleetAdd",payload),{code:"already-exists"});
  await assert.rejects(call("exec","fleetAdd",{...payload,number:"22A"}),{code:"invalid-argument"});
  await assert.rejects(call("exec","fleetAdd",{...payload,number:"9999",status:"Assigned"}),{code:"invalid-argument"});
  await call("fleet","fleetAdd",{...payload,number:"9999"});
  await assert.rejects(call("exec","fleetAdd",{...payload,number:"9999"}),{code:"already-exists"});
  assert.equal((await call("exec","fleetList")).assets.length,25);
});
