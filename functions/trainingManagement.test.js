const test=require("node:test"),assert=require("node:assert/strict");
const {handleTrainingManagement,graduationEntry,summarizeGraduations}=require("./trainingManagement");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
function mock(){
 const data=new Map([["leadership/hr",{role:"hr"}],["leadership/trainer",{role:"trainer",department:"Training"}],["leadership/other",{role:"trainer",department:"Training"}],["leadership/wrong",{role:"trainer",department:"Recruitment"}],["trainingRecords/a",{driverUid:"driver",trainerUid:"trainer",dayChecks:[true],status:"in_progress"}]]);
 const snap=k=>({exists:data.has(k),data:()=>data.get(k)});
 const ref=k=>({k,get:async()=>snap(k)});
 const col=(p,uid=null,limit=Infinity)=>({doc:id=>ref(p+"/"+id),where:(f,op,v)=>col(p,v,limit),limit:n=>col(p,uid,n),get:async()=>{const docs=[...data.keys()].filter(k=>k.startsWith(p+"/")&&(uid===null||data.get(k).trainerUid===uid)).slice(0,limit).map(snap);return {docs,size:docs.length};}});
 const db={collection:col,runTransaction:async fn=>{const writes=[];const result=await fn({get:r=>r.get(),update:(r,v)=>writes.push(()=>data.set(r.k,{...data.get(r.k),...v}))});writes.forEach(f=>f());return result;}};
 const run=(uid,operation,args={})=>handleTrainingManagement({auth:uid?{uid}:null,data:{operation,...args}},{db,FieldValue:{serverTimestamp:()=>new Date()},HttpsError});return {data,run};
}
const schedule={orientation:{date:"2027-01-02",time:"12:00"},roadTest:{date:"2027-01-07",time:"18:00"},followUp:{date:"",time:""}};
const request={recordId:"a",expectedTrainerUid:"trainer",revision:0,schedule};
test("only assigned trainers and managers can save dates; existing fields remain intact",async()=>{
 const {data,run}=mock();
 for(const uid of ["driver","other","wrong"])await assert.rejects(run(uid,"trainingScheduleSave",request),{code:"permission-denied"});
 await assert.rejects(run(null,"trainingScheduleSave",request),{code:"unauthenticated"});
 await run("trainer","trainingScheduleSave",request);
 assert.deepEqual(data.get("trainingRecords/a").dayChecks,[true]);
 assert.equal(data.get("trainingRecords/a").trainingSchedule.orientation.date,"2027-01-02");
 await assert.rejects(run("hr","trainingScheduleSave",request),{code:"aborted"});
 await run("hr","trainingScheduleSave",{...request,revision:1});
});
test("date validation and reassignment prevent stale writes",async()=>{
 const {data,run}=mock();
 await assert.rejects(run("hr","trainingScheduleSave",{...request,schedule:{...schedule,roadTest:{date:"2027-02-29",time:"00:00"}}}),{code:"invalid-argument"});
 await assert.rejects(run("hr","trainingScheduleSave",{...request,schedule:{...schedule,followUp:{date:"",time:"01:00"}}}),{code:"invalid-argument"});
 data.get("trainingRecords/a").trainerUid="other";
 await assert.rejects(run("hr","trainingScheduleSave",request),{code:"aborted"});
});
test("graduation statistics are scoped and fast track counted separately",async()=>{
 const {data,run}=mock();
 for(const [id,uid,fast] of [["1","trainer",false],["2","trainer",true],["3","other",false]])data.set("trainingGraduations/"+id,graduationEntry({trainerUid:uid,trainerName:uid,roadTest:{total:90}},"driver"+id,"hr",new Date(),fast));
 const own=await run("trainer","trainingGraduationStats");
 assert.deepEqual(own.rows,[{uid:"trainer",name:"trainer",graduated:1,fastTrack:1}]);assert.equal((await run("hr","trainingGraduationStats")).rows.length,2);
 await assert.rejects(run("driver","trainingGraduationStats"),{code:"permission-denied"});
});
