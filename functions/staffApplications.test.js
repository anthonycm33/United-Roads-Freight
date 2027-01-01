const test=require("node:test");
const assert=require("node:assert/strict");
const {handleStaffApplication,openings,DEFAULT,applicant}=require("./staffApplications");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
const FieldValue={serverTimestamp:()=>new Date()};
function mock(){
 const map=new Map();
 const snap=(key)=>({exists:map.has(key),data:()=>map.get(key),get:k=>map.get(key)?.[k]});
 const ref=key=>({key,get:async()=>snap(key)});
 const db={collection:name=>({doc:id=>ref(name+"/"+id),where:(field,op,value)=>({count:()=>({get:async()=>({data:()=>({count:[...map].filter(([k,v])=>k.startsWith(name+"/")&&v[field]===value).length})})})})}),runTransaction:async f=>{
  const staged=[];const tx={get:async r=>snap(r.key),set:(r,v,o)=>staged.push(()=>map.set(r.key,o?.merge?{...map.get(r.key),...v}:v)),create:(r,v)=>staged.push(()=>{assert(!map.has(r.key));map.set(r.key,v)}),update:(r,v)=>staged.push(()=>map.set(r.key,{...map.get(r.key),...v})),delete:r=>staged.push(()=>map.delete(r.key))};
  const result=await f(tx);staged.forEach(fn=>fn());return result;
 }};
 const run=(operation,data={},uid)=>handleStaffApplication({data:{operation,...data},auth:uid?{uid}:null,rawRequest:{ip:"203.0.113.1"}},{db,FieldValue,HttpsError});
 return {map,run};
}
const good={name:"Test Candidate",email:"example@example.com",discord:"example",positionId:"trainer",division:"ATS",experience:"Experience",availability:"Weekends",motivation:"Build the division",qualifications:"Team management",goals:"Recruit",adult:true,consent:true,website:""};
test("initial recruitment is paused; no retired positions are exposed",()=>assert.deepEqual(openings(DEFAULT),[]));
test("trainer and recruiter are independent of retired head position",()=>assert.deepEqual(openings({headFilled:false,headOpen:true,trainerOpen:true,recruiterOpen:true}).map(p=>p.id),["trainer","recruiter"]));
test("reject underage and wrong division",()=>{
 assert.throws(()=>applicant({...{application:{...good,adult:false}}},HttpsError),{code:"invalid-argument"});
 assert.throws(()=>applicant({application:{...good,division:"ETS2"}},HttpsError),{code:"invalid-argument"});
});
test("public submission is idempotent and does not expose applicant data",async()=>{
 const {map,run}=mock();map.set("staffRecruitment/settings",{trainerOpen:true});assert.deepEqual(await run("staffApply",{application:good}),{success:true});
 assert.deepEqual(await run("staffApply",{application:{...good,email:" EXAMPLE@example.com "}}),{success:true});
 assert.equal([...map.keys()].filter(k=>k.startsWith("staffApplications/")).length,1);
 await assert.rejects(run("staffApply",{application:{...good,positionId:"recruiter"}}),{code:"failed-precondition"});
 await assert.rejects(run("staffList",{status:"all"}),{code:"unauthenticated"});
});
test("executive settings, review permissions, concurrency and deletion",async()=>{
 const {map,run}=mock();map.set("leadership/ceo",{role:"admin"});map.set("leadership/hr",{role:"hr"});map.set("leadership/driver",{role:"trainer"});
 const next={revision:0,trainerOpen:true,recruiterOpen:true};
 map.set("staffRecruitment/settings",{headOpen:true,trainerOpen:true,recruiterOpen:false,revision:0});
 await assert.rejects(run("staffSaveSettings",{settings:next},"hr"),{code:"permission-denied"});
 await assert.rejects(run("staffSaveSettings",{settings:{...next,trainerOpen:"yes"}},"ceo"),{code:"invalid-argument"});
 await run("staffApply",{application:good});
 const id=[...map.keys()].find(k=>k.startsWith("staffApplications/")).split("/")[1];
 await assert.rejects(run("staffDelete",{id,revision:0},"driver"),{code:"permission-denied"});
 const review={status:"interview",internalNotes:"private",interviewDate:"2027-01-01",interviewTime:"12:00",interviewerName:"HR",interviewResult:"Scheduled"};
 await run("staffReview",{id,revision:0,review},"hr");
 await assert.rejects(run("staffDelete",{id,revision:0},"hr"),{code:"aborted"});
 await run("staffSaveSettings",{settings:next},"ceo");
 assert.equal(map.get("staffRecruitment/settings").headOpen,true);
 await assert.rejects(run("staffApply",{application:{...good,positionId:"ets_head",division:"ETS2"}}),{code:"invalid-argument"});
 await run("staffApply",{application:{...good,positionId:"recruiter"}});
 await run("staffDelete",{id,revision:1},"hr");assert(!map.has("staffApplications/"+id));
 assert.deepEqual((await run("staffOpenings")).positions.map(p=>p.id),["trainer","recruiter"]);
});
test("public submit rate limited",async()=>{
 const {run,map}=mock();map.set("staffRecruitment/settings",{trainerOpen:true});for(let i=0;i<5;i++)await run("staffApply",{application:good});
 await assert.rejects(run("staffApply",{application:good}),{code:"resource-exhausted"});
});
