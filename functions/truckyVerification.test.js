"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {handleTruckyVerification,projectVerification}=require("./truckyVerification");
const {indexMembers,matchMember,steamCandidates}=require("./truckyMatch");
const a="76561198000000001",b="76561198000000002",c="76561198000000003";
const old="2027-01-01T10:00:00.000Z",now="2027-01-01T11:00:00.000Z";
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
function fixture(){
 const data=new Map(Object.entries({
  "drivers/driver-a":{authUid:"a",name:"Driver A",status:"Active",truckySteamId:a,truckyLinkedAt:old,employeeId:"URF-001"},
  "drivers/driver-b":{authUid:"b",name:"Driver B",status:"Approved",truckySteamId:b,truckyLinkedAt:now},
  "drivers/driver-exec":{authUid:"exec",name:"Executive",status:"Active"},
  "drivers/driver-pending":{authUid:"pending",name:"Pending",status:"Pending"},
  "leadership/exec":{role:"admin"},"leadership/b":{role:"hr"},
  "driverTruckyStats/a":{linkStatus:"verified",updatedAt:now,ats:{jobs:5,drivenDistance:100,revenue:1000},month:1,year:2027,legacyEts2Snapshot:{historic:true}},
  "driverTruckyStats/b":{linkStatus:"pending_verification",updatedAt:now,verificationSteamId:b,verificationReason:"no_match"},
  "publicCompanyStats/trucky":{updatedAt:now}
 }));
 const snap=path=>({id:path.split("/").at(-1),ref:{path},exists:data.has(path),data:()=>data.get(path)});
 const query=(col,filters=[],max=Infinity)=>({col,filters,max,doc:id=>({path:col+"/"+id,get:async()=>snap(col+"/"+id)}),where:(k,_op,v)=>query(col,[...filters,d=>d[k]===v],max),limit:n=>query(col,filters,n),get:async()=>({docs:[...data.keys()].filter(k=>k.startsWith(col+"/")).map(snap).filter(s=>filters.every(f=>f(s.data()))).slice(0,max)})});
 const db={collection:query,doc:path=>({path,get:async()=>snap(path)}),async runTransaction(fn){const writes=[];await fn({get:async ref=>ref.path?snap(ref.path):ref.get(),update:(r,v)=>writes.push([r.path,v]),set:(r,v)=>writes.push([r.path,v])});for(const [p,v] of writes)data.set(p,{...data.get(p),...v});}};
 const call=(uid,operation,extra={})=>handleTruckyVerification({auth:uid?{uid}:null,data:{operation,...extra}},{db,HttpsError,FieldValue:{serverTimestamp:()=>"2027-01-01T12:00:00.000Z"}});
 return {data,call};
}
test("membership status is exact, preserves historical verification and distinguishes a new link",()=>{
 assert.equal(projectVerification({truckySteamId:a,truckyLinkedAt:old},{linkStatus:"verified",updatedAt:now}).state,"verified");
 assert.equal(projectVerification({truckySteamId:a,truckyLinkedAt:now},{linkStatus:"verified",updatedAt:old}).state,"waiting");
 assert.equal(projectVerification({truckySteamId:a},{linkStatus:"verified",updatedAt:now,verificationSteamId:b}).state,"waiting");
 assert.equal(projectVerification({truckySteamId:a},{linkStatus:"pending_verification",updatedAt:now,verificationReason:"no_match"}).state,"no_match");
 assert.equal(projectVerification({truckySteamId:a},{},true).state,"duplicate_driver");
 assert.equal(projectVerification({truckySteamId:"oops"},{}).state,"invalid_id");
 assert.equal(projectVerification({},{}).state,"not_linked");
});
test("only active unique members view or update their own linkage; CEO/COO only dashboard",async()=>{
 const {call,data}=fixture();
 await assert.rejects(call(null,"truckyVerificationMine"),{code:"unauthenticated"});
 await assert.rejects(call("pending","truckyVerificationMine"),{code:"permission-denied"});
 await assert.rejects(call("b","truckyVerificationRoster"),{code:"permission-denied"});
 const mine=await call("a","truckyVerificationMine",{targetUid:"b"});assert.equal(mine.steamId,a);assert.equal(mine.stats.ats.jobs,5);
 const roster=await call("exec","truckyVerificationRoster");
 assert.equal(roster.rows.length,3);assert.deepEqual(roster.rows.map(r=>r.state),["verified","no_match","not_linked"]);
 assert.equal(roster.companySyncAt,now);assert.ok(!JSON.stringify(roster).includes(a));
 data.set("leadership/exec",{role:"hr"});await assert.rejects(call("exec","truckyVerificationRoster"),{code:"permission-denied"});
});
test("same ID no-op; new ID hides old stats without deletion and duplicate blocked",async()=>{
 const {call,data}=fixture(),prior=data.get("driverTruckyStats/a");
 await call("a","truckyVerificationLink",{steamId:a});assert.deepEqual(data.get("driverTruckyStats/a"),prior);
 await assert.rejects(call("a","truckyVerificationLink",{steamId:b}),{code:"already-exists"});
 await assert.rejects(call("a","truckyVerificationLink",{steamId:123}),{code:"invalid-argument"});
 const newLink=await call("a","truckyVerificationLink",{steamId:c,targetUid:"b"});
 assert.equal(newLink.steamId,c);assert.equal(newLink.state,"waiting");assert.equal(newLink.stats,undefined);
 assert.deepEqual(data.get("driverTruckyStats/a").ats,prior.ats);
 assert.deepEqual(data.get("driverTruckyStats/a").legacyEts2Snapshot,prior.legacyEts2Snapshot);
 assert.equal(data.get("drivers/driver-b").truckySteamId,b);
});
test("exact string matching rejects rounded numeric values, missing member IDs and ambiguous API rows",()=>{
 assert.deepEqual(steamCandidates({steam_profile:{steam_id:a},steam:{external_user_id:a}}),[a]);
 assert.deepEqual(steamCandidates({steam_profile:{steam_id:Number(a)}}),[]);
 assert.equal(matchMember(indexMembers([{id:7,steam_profile:{steam_id:a}}]),a).memberId,"7");
 assert.equal(matchMember(indexMembers([{id:7,steam_profile:{steam_id:Number(a)}}]),a).reason,"no_match");
 assert.equal(matchMember(indexMembers([{steam_profile:{steam_id:a}}]),a).reason,"member_id_missing");
 assert.equal(matchMember(indexMembers([{id:7,steam_profile:{steam_id:a}},{id:8,steam_profile:{steam_id:a}}]),a).reason,"ambiguous_member");
 assert.equal(matchMember(indexMembers([{id:7,steam_profile:{steam_id:a},steam:{steam_id:b}}]),b).reason,"ambiguous_member");
});
test("verification UI loads, refreshes and resets without exposing a previous member",async()=>{
 const priorDocument=global.document;
 const elements=new Map();
 class El{constructor(){this.value="";this.textContent="";this.children=[];this.handlers={};this.style={};}addEventListener(n,fn){this.handlers[n]=fn;}replaceChildren(){this.children=[];}append(child){this.children.push(child);}}
 const get=id=>{if(!elements.has(id))elements.set(id,new El());return elements.get(id);};
 global.document={getElementById:get,createElement:()=>new El()};
 try{
  const {createTruckyVerificationHub}=await import("../trucky-verification-ui.js");
  const auth={currentUser:{uid:"a"}};
  const calls=[];
  const manageLeadership=async input=>{calls.push(input);return {data:input.operation==="truckyVerificationRoster"?{rows:[{name:"Driver B",state:"no_match",reason:"No match"}],companySyncAt:now}:{steamId:a,state:"verified",reason:"Verified",lastAttempt:now,currentAttemptAt:now,stats:{ats:{jobs:5,drivenDistance:100,revenue:1000},month:1,year:2027,updatedAt:now}}};};
  const hub=createTruckyVerificationHub({auth,manageLeadership});
  await hub.loadMine("a");assert.equal(get("trucky-steam-id").value,a);assert.equal(get("trucky-ats-jobs").textContent,"5");
  get("trucky-verify-refresh").handlers.click();await new Promise(r=>setImmediate(r));assert.equal(calls.at(-1).operation,"truckyVerificationMine");
  hub.authorizeExecutive(auth.currentUser,{role:"hr"});assert.equal(get("trucky-exec-panel").hidden,true);await hub.loadRoster();assert.equal(calls.at(-1).operation,"truckyVerificationMine");
  hub.authorizeExecutive(auth.currentUser,{role:"admin"});await hub.loadRoster();assert.equal(get("trucky-exec-panel").hidden,false);assert.equal(get("trucky-exec-rows").children.length,1);
  hub.reset();assert.equal(get("trucky-steam-id").value,"");assert.equal(get("trucky-ats-jobs").textContent,"—");assert.equal(get("trucky-exec-rows").children.length,0);
 }finally{global.document=priorDocument;}
});
