const test=require("node:test"),assert=require("node:assert/strict");
const {handleRecruitment,verifiedHire,summarize,project}=require("./recruitment");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
const stamp=new Date("2027-01-01T15:30:00Z"),FieldValue={serverTimestamp:()=>stamp};
function setup(){
 const map=new Map(),idSeq={value:0};
 const snap=key=>({id:key.split("/").at(-1),exists:map.has(key),data:()=>map.get(key),get:k=>map.get(key)?.[k]});
 const ref=key=>({key,id:key.split("/").at(-1),get:async()=>snap(key),collection:n=>query(key+"/"+n)});
 const query=(path,filters=[],cap=Infinity,cursor="")=>({
  path,doc:id=>ref(path+"/"+(id??"auto-"+ ++idSeq.value)),
  where:(f,op,v)=>{assert.equal(op,"==");return query(path,[...filters,[f,v]],cap,cursor);},
  orderBy:()=>query(path,filters,cap,cursor),limit:n=>query(path,filters,n,cursor),startAfter:id=>query(path,filters,cap,id),
  get:async()=>{const docs=[...map.keys()].filter(k=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1).sort().map(snap).filter(s=>s.id>cursor&&filters.every(([f,v])=>s.data()[f]===v)).slice(0,cap);return {docs,empty:!docs.length,size:docs.length};}
 });
 const db={collection:query,runTransaction:async fn=>{const staged=[];const tx={get:r=>r.get(),set:(r,v,o)=>staged.push(()=>map.set(r.key,o?.merge?{...map.get(r.key),...v}:v)),create:(r,v)=>staged.push(()=>{assert(!map.has(r.key));map.set(r.key,v);})};const result=await fn(tx);staged.forEach(f=>f());return result;}};
 function member(uid,driverId=uid,status="Active"){map.set("drivers/"+driverId,{authUid:uid,name:uid,status});}
 member("hr");member("r1");member("r2");member("mgr");member("ordinary");member("otherMgr");
 map.set("leadership/hr",{role:"hr",name:"HR"});map.set("leadership/mgr",{role:"department_manager",department:"Recruitment"});map.set("leadership/otherMgr",{role:"department_manager",department:"Training"});
 const application=(id,uid=id,appStatus="pending")=>map.set("applications/"+id,{uid,name:id,email:"sample@example.invalid",discord:"sample",status:appStatus,submittedAt:stamp,internalNotes:"private HR note",age:33,game:"American Truck Simulator"});
 application("a1");application("a2");application("a3");
 const run=(uid,operation,data={})=>handleRecruitment({auth:uid?{uid}:null,data:{operation,...data}},{db,FieldValue,HttpsError,now:stamp});
 const grant=(uid)=>run("hr","recruitmentStaffSave",{uid,active:true,revision:0});
 const assign=(id,assigneeUid,revision=0)=>run("hr","recruitmentAssign",{id,assigneeUid,revision});
 return {map,member,application,run,grant,assign};
}
const update={stage:"interview_completed",interviewDate:"2027-01-01",interviewTime:"14:00",followUpDate:"2027-01-01",recommendation:"recommend_approval",notes:"Interview completed."};
test("only HR/executive may grant recruiter access; unique active membership required",async()=>{
 const {run,grant,member,map}=setup();
 await assert.rejects(run(null,"recruitmentAccess"),{code:"unauthenticated"});
 assert.equal((await run("ordinary","recruitmentAccess")).allowed,false);
 assert.equal((await run("otherMgr","recruitmentAccess")).allowed,false);
 assert.equal((await run("mgr","recruitmentAccess")).manage,true);
 await assert.rejects(run("mgr","recruitmentStaffSave",{uid:"r1",active:true,revision:0}),{code:"permission-denied"});
 await grant("r1");assert.equal((await run("r1","recruitmentAccess")).own,undefined);assert.equal((await run("r1","recruitmentAccess")).allowed,true);
 assert(!map.has("leadership/r1"));member("r2","duplicate");
 await assert.rejects(grant("r2"),{code:"failed-precondition"});
 await run("hr","recruitmentStaffSave",{uid:"r1",active:false,revision:1});assert.equal((await run("r1","recruitmentAccess")).allowed,false);
});
test("only assigned candidates are visible to recruiter; closed candidates omit contact and HR private notes never leak",async()=>{
 const {run,grant,assign,map}=setup();await grant("r1");await grant("r2");await assign("a1","r1");await assign("a2","r2");
 const own=(await run("r1","recruitmentList")).rows;assert.deepEqual(own.map(x=>x.id),["a1"]);assert.equal(own[0].email,"sample@example.invalid");assert.equal(own[0].canAssign,false);
 assert(!JSON.stringify(own).includes("private HR note"));assert(!Object.hasOwn(own[0],"age"));
 const team=(await run("mgr","recruitmentList")).rows;assert.equal(team.length,3);assert(team.every(r=>r.canAssign));
 await assert.rejects(run("r1","recruitmentSave",{id:"a2",revision:1,case:update}),{code:"permission-denied"});
 await assert.rejects(run("r1","recruitmentAssign",{id:"a2",revision:1,assigneeUid:"r1"}),{code:"permission-denied"});
 map.get("applications/a1").status="approved";const closed=(await run("r1","recruitmentList")).rows[0];assert.equal(closed.canEdit,false);assert(!Object.hasOwn(closed,"email"));
});
test("case writes preserve original application and are transactional; records cannot be changed after HR decision",async()=>{
 const {run,grant,assign,map}=setup();await grant("r1");await assign("a1","r1");
 const original=structuredClone(map.get("applications/a1"));
 await run("r1","recruitmentSave",{id:"a1",revision:1,case:{...update,status:"approved",internalNotes:"attempted override"}});
 const record=map.get("recruitmentCases/a1");assert.equal(record.revision,2);assert.equal(record.recommendation,"recommend_approval");assert(record.interviewCompletedAt);assert(record.contactedAt);assert(!Object.hasOwn(record,"status"));assert.deepEqual(map.get("applications/a1"),original);
 await assert.rejects(run("r1","recruitmentSave",{id:"a1",revision:1,case:update}),{code:"aborted"});
 map.get("applications/a1").status="approved";
 await assert.rejects(run("r1","recruitmentSave",{id:"a1",revision:2,case:update}),{code:"failed-precondition"});
 await assert.rejects(assign("a1","",2),{code:"failed-precondition"});
});
test("reassignment preserves previous notes and history; dates and recommendations validated",async()=>{
 const {run,grant,assign,map}=setup();await grant("r1");await grant("r2");await assign("a1","r1");
 for(const fields of [{interviewDate:"2027-02-31"},{interviewTime:"25:00"},{recommendation:"approved"},{stage:"invalid"}])await assert.rejects(run("r1","recruitmentSave",{id:"a1",revision:1,case:{...update,...fields}}),{code:"invalid-argument"});
 await run("r1","recruitmentSave",{id:"a1",revision:1,case:update});
 await assign("a1","r2",2);const record=map.get("recruitmentCases/a1");assert.equal(record.assigneeUid,"r2");assert.equal(record.notes,"");assert.equal(record.stage,"new");
 const audit=[...map].filter(([key])=>key.startsWith("recruitmentCases/a1/events/")).map(([,v])=>v);assert.equal(audit.length,3);assert.equal(audit.at(-1).previousNotes,update.notes);
 await assert.rejects(run("r1","recruitmentSave",{id:"a1",revision:3,case:update}),{code:"permission-denied"});
});
test("recruiter revocation denies future access, but retained pending assignment can be reassigned",async()=>{
 const {run,grant,assign,map}=setup();await grant("r1");await grant("r2");await assign("a1","r1");
 await run("hr","recruitmentStaffSave",{uid:"r1",active:false,revision:1});
 await assert.rejects(run("r1","recruitmentList"),{code:"permission-denied"});assert.equal(map.get("recruitmentCases/a1").assigneeUid,"r1");
 await assert.rejects(assign("a2","r1"),{code:"failed-precondition"});await assign("a1","r2",1);
});
test("only verified post-approval orientation completion counts as successful; no credit from duplicates",()=>{
 const app={uid:"a1",status:"approved",reviewedAt:stamp},record={assigneeUid:"r1",assignedAt:new Date(+stamp-1000)};
 const profile={authUid:"a1",orientationStatus:"approved",orientationApprovedAt:new Date(+stamp+1000)};
 assert(verifiedHire(app,record,[profile]));assert.equal(verifiedHire(app,record,[profile,profile]),null);
 assert.equal(verifiedHire(app,{...record,assignedAt:new Date(+stamp+1000)},[profile]),null);
 assert.equal(verifiedHire({...app,status:"pending"},record,[profile]),null);
 const rows=[{record,application:app,profiles:[profile]},{record,application:app,profiles:[profile]}];
 const result=summarize(rows,new Map([["r1",{name:"Recruiter",active:true}]]),stamp);
 assert.equal(result[0].successful,1);assert.equal(result[0].monthly,1);
});
test("aggregate stats only, due follow-ups use Eastern date and don't count completed/rejected applications",async()=>{
 const {run,grant,assign,map}=setup();await grant("r1");await grant("r2");await assign("a1","r1");await assign("a2","r2");
 await run("r1","recruitmentSave",{id:"a1",revision:1,case:update});
 await run("r2","recruitmentSave",{id:"a2",revision:1,case:update});map.get("applications/a2").status="rejected";
 const result=await run("r1","recruitmentStats");assert.equal(result.mine.due,1);assert.equal(result.leaderboard.find(r=>r.name==="r2").due,0);assert(!Object.hasOwn(result,"team"));assert(!JSON.stringify(result).includes("sample@example.invalid"));
});
test("manager pending/closed filters and pagination work; recruiter sees only current assignments",async()=>{
 const {run,application,grant,assign}=setup();for(let i=0;i<55;i++)application("z"+String(i).padStart(3,"0"));
 const a=await run("hr","recruitmentList");assert.equal(a.rows.length,50);assert(a.cursor);
 const b=await run("hr","recruitmentList",{cursor:a.cursor});assert.equal(b.rows.length,8);assert.equal(b.cursor,null);
 application("closed","closed","approved");assert.deepEqual((await run("hr","recruitmentList",{filter:"approved"})).rows.map(r=>r.id),["closed"]);
 await grant("r1");await assign("z000","r1");assert.deepEqual((await run("r1","recruitmentList")).rows.map(r=>r.id),["z000"]);
});
test("due reminder is scoped to assigned candidates; audit history is manager-only",async()=>{
 const {run,grant,assign}=setup();await grant("r1");await grant("r2");await assign("a1","r1");await assign("a2","r2");
 await run("r1","recruitmentSave",{id:"a1",revision:1,case:update});await run("r2","recruitmentSave",{id:"a2",revision:1,case:update});
 assert.deepEqual(await run("r1","recruitmentDue"),{available:true,count:1});assert.deepEqual(await run("hr","recruitmentDue"),{available:true,count:2});
 await assert.rejects(run("r1","recruitmentHistory",{id:"a1"}),{code:"permission-denied"});
 const result=await run("mgr","recruitmentHistory",{id:"a1"});assert.equal(result.events.length,2);
});
