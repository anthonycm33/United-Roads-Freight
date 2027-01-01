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
  assert.equal(SEEDS.size,148);
  await assert.rejects(call(null,"fleetList"),{code:"unauthenticated"});
  await assert.rejects(call("user-a","fleetList"),{code:"permission-denied"});
  const admin=await call("exec","fleetList");
  assert.equal(admin.assets.length,148); assert.equal(admin.drivers.length,2);
  assert.equal(admin.assets.filter(a=>a.status==="Assigned").length,8);
  assert.equal(admin.assets.filter(a=>a.status==="Available").length,138);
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
  assert.equal((await call("exec","fleetList")).assets.length,149);
});

test("approved 55-truck and 90-trailer fleet, distinct legacy records, and existing assignment preservation",async()=>{
  const {call,rows}=fixture();
  const before=rows.size;
  const {assets}=await call("exec","fleetList");
  const official=assets.filter(a=>a.officialFamily);
  assert.equal(official.filter(a=>a.type==="Truck").length,55);
  assert.equal(official.filter(a=>a.type==="Trailer").length,90);
  for (const [family,total] of [["T680 NG",35],["W900 Studio",10],["W900 Flat Roof",10],["53-foot dry van",90]]) {
    assert.equal(official.filter(a=>a.officialFamily===family).length,total);
  }
  for (let n=2281;n<=2370;n++) assert.equal(official.some(a=>a.id==="truck-"+n),n<2316||n>2350);
  for (let n=81100;n<=81189;n++) assert.ok(official.some(a=>a.id==="trailer-"+n));
  assert.equal(assets.find(a=>a.id==="truck-8793").operator,"AngryPatriot");
  assert.equal(assets.find(a=>a.id==="truck-8793").officialFamily,"");
  assert.equal(assets.find(a=>a.id==="truck-9001").status,"Testing");
  assert.equal(rows.size,before); // Viewing the seed catalog must not create/overwrite docs.
  const existing={...SEEDS.get("truck-2351"),model:"Existing managed configuration",status:"Maintenance",notes:"Manager notes",revision:4};
  rows.set("fleetAssets/truck-2351",existing);
  const refreshed=(await call("exec","fleetList")).assets.find(a=>a.id==="truck-2351");
  assert.equal(refreshed.status,"Maintenance");
  assert.equal(refreshed.model,"Existing managed configuration");
  assert.equal(refreshed.officialModel,"Kenworth W900 · 86-inch Studio sleeper");
  assert.equal(refreshed.notes,"Manager notes");
  assert.equal(refreshed.revision,4);
  assert.deepEqual(rows.get("fleetAssets/truck-2351"),existing);
  await call("exec","fleetUpdate",update("truck-2370",0,"Assigned","driver-a"));
  await call("exec","fleetUpdate",update("trailer-81189",0,"Assigned","driver-a"));
  assert.deepEqual((await call("user-a","fleetMine")).units.map(a=>a.number).sort(),["2370","81189"]);
  await assert.rejects(call("exec","fleetAdd",{type:"Truck",number:"2360",group:"Company",status:"Available",model:"W900"}),{code:"already-exists"});
});

test("discontinued Freightliners are not seeded, cannot be re-added or assigned, and preserve saved links and audit history",async()=>{
  const {call,rows}=fixture();
  const base={...SEEDS.get("truck-2281"),model:"Freightliner Cascadia",number:"2316",id:"truck-2316",revision:4,notes:"old notes"};
  rows.set("fleetAssets/truck-2316",base);
  rows.set("fleetAssets/truck-2317",{...base,number:"2317",id:"truck-2317",status:"Assigned",assignedDriverDocId:"driver-a",assignedDriverUid:"user-a",assignedName:"Anthony M"});
  rows.set("fleetAssignmentHistory/old",{type:"Truck",number:"2316",action:"Updated",from:null,to:{status:"Available"}});
  let list=await call("exec","fleetList");
  assert.equal(list.assets.some(a=>a.id==="truck-2316"),false);
  assert.equal(list.assets.find(a=>a.id==="truck-2317").officialFamily,"");
  assert.equal(list.assets.find(a=>a.id==="truck-2317").discontinued,true);
  assert.equal(list.history[0].number,"2316");
  assert.deepEqual(rows.get("fleetAssets/truck-2316"),base);
  assert.equal((await call("user-a","fleetMine")).units[0].number,"2317");
  const add={type:"Truck",group:"Company",status:"Available",number:"2350",model:"Kenworth"};
  await assert.rejects(call("exec","fleetAdd",add),{code:"failed-precondition"});
  await assert.rejects(call("exec","fleetAdd",{...add,number:"9998",model:"Freightliner Cascadia"}),{code:"failed-precondition"});
  await assert.rejects(call("exec","fleetUpdate",update("truck-2316",4,"Assigned","driver-b")),{code:"failed-precondition"});
  await assert.rejects(call("exec","fleetUpdate",update("truck-2317",4,"Assigned","driver-b")),{code:"failed-precondition"});
  await call("exec","fleetUpdate",update("truck-2317",4,"Retired"));
  list=await call("exec","fleetList");
  assert.equal(list.assets.some(a=>a.id==="truck-2317"),false);
  assert.equal(rows.get("fleetAssets/truck-2317").status,"Retired");
  assert.equal(list.history[0].action,"Released");
  assert.equal((await call("user-a","fleetMine")).units.length,0);
});
