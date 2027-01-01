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

const questions=require("./staffApplicationQuestions.json");
const {applicantV2,STAFF_OPERATIONS}=require("./staffApplications");
function v2(role="trainer",overrides={}){
 const answers={};
 for(const section of questions.roles[role])for(const q of section.questions){
  if(q.type==="number")answers[q.id]=24;
  else if(q.type==="email")answers[q.id]=" Candidate@Example.com ";
  else if(q.type==="choice")answers[q.id]=q.options[0];
  else answers[q.id]=q.optional?"":"Sample response";
 }
 return {positionId:role,division:"ATS",answers,consent:true,website:"",acknowledgments:Object.fromEntries(questions.acknowledgments.map(q=>[q.id,true])),...overrides};
}
test("each role has exactly 23 approved questions, four sections, and six policy acknowledgments",()=>{
 assert.equal(questions.version,2);assert.equal(questions.acknowledgments.length,6);
 for(const sections of Object.values(questions.roles)){
  assert.equal(sections.length,4);const all=sections.flatMap(s=>s.questions);
  assert.equal(all.length,23);assert.equal(new Set(all.map(q=>q.id)).size,23);
 }
 assert(STAFF_OPERATIONS.has("staffApplyV2"));
});
test("trainer and recruiter V2 submissions retain all role-specific answers and historical labels",()=>{
 for(const role of ["trainer","recruiter"]){
  const data=applicantV2({application:v2(role)},HttpsError);
  assert.equal(data.applicationVersion,2);assert.equal(data.division,"ATS");assert.equal(data.email,"candidate@example.com");
  assert.equal(data.sections.flatMap(s=>s.answers).length,23);
  assert.equal(data.acknowledgments.length,6);assert(data.acknowledgments.every(a=>a.confirmed));
  const ids=data.sections.flatMap(s=>s.answers.map(a=>a.id));
  assert(ids.includes(role==="trainer"?"failedRoadTest":"fleetModel"));
  assert(!ids.includes(role==="trainer"?"fleetModel":"failedRoadTest"));
  assert.equal(data.consent,true);
 }
});
test("V2 previous role details are required only when relevant, and optional real-world experience can be blank",()=>{
 const input=v2();input.answers.previousRole="No";input.answers.previousResponsibilities="Should not be recorded";
 let result=applicantV2({application:input},HttpsError);
 assert(!result.sections.flatMap(s=>s.answers).some(a=>a.id==="previousResponsibilities"));
 assert.equal(result.sections.flatMap(s=>s.answers).find(a=>a.id==="realWorld").answer,"");
 input.answers.previousRole="Yes";input.answers.previousResponsibilities="";
 assert.throws(()=>applicantV2({application:input},HttpsError),{code:"invalid-argument"});
});
test("V2 age, position, division, honeypot, privacy consent and each acknowledgment are validated",()=>{
 for(const input of [v2("trainer",{division:"ETS2"}),v2("trainer",{positionId:"ets_head"}),v2("trainer",{consent:false}),v2("trainer",{website:"spam"}),v2("trainer",{acknowledgments:{adult:true}})]){
  assert.throws(()=>applicantV2({application:input},HttpsError),{code:"invalid-argument"});
 }
 for(const age of [17,18.5,121,"24"]){const input=v2();input.answers.age=age;assert.throws(()=>applicantV2({application:input},HttpsError),{code:"invalid-argument"});}
 for(const q of questions.acknowledgments){const input=v2();input.acknowledgments[q.id]=false;assert.throws(()=>applicantV2({application:input},HttpsError),{code:"invalid-argument"});}
});
test("V2 rejects invalid choices and missing required answers but allows honest No answers for human review",()=>{
 const input=v2();input.answers.roadTests="No";input.answers.fairTreatment="No";
 assert.equal(applicantV2({application:input},HttpsError).sections.flatMap(s=>s.answers).find(a=>a.id==="roadTests").answer,"No");
 input.answers.roadTests="Maybe";assert.throws(()=>applicantV2({application:input},HttpsError),{code:"invalid-argument"});
 const other=v2("recruiter");delete other.answers.fleetModel;assert.throws(()=>applicantV2({application:other},HttpsError),{code:"invalid-argument"});
});
test("V2 creates pending applications only for open roles, preserves old records and deduplicates by email and role",async()=>{
 const {map,run}=mock();map.set("staffRecruitment/settings",{trainerOpen:true,recruiterOpen:false});
 await assert.rejects(run("staffApplyV2",{application:v2("recruiter")}),{code:"failed-precondition"});
 await run("staffApply",{application:good});
 const legacyKey=[...map.keys()].find(k=>k.startsWith("staffApplications/"));
 const legacySnapshot=structuredClone(map.get(legacyKey));
 const input=v2();input.answers.email=good.email;
 await run("staffApplyV2",{application:input});
 assert.deepEqual(map.get(legacyKey),legacySnapshot);
 map.set("staffRecruitment/settings",{trainerOpen:true,recruiterOpen:true});
 await run("staffApplyV2",{application:v2("recruiter")});
 const results=[...map].filter(([key])=>key.startsWith("staffApplications/")).map(([,record])=>record);
 assert.equal(results.length,2);
 const record=results.find(r=>r.applicationVersion===2);
 assert.equal(record.positionId,"recruiter");assert.equal(record.status,"pending");
 assert.equal(record.sections.length,4);
 await run("staffApplyV2",{application:v2("recruiter")});assert.equal([...map.keys()].filter(k=>k.startsWith("staffApplications/")).length,2);
});
test("embedded public questionnaire is exactly the server-approved version",()=>{
 const html=require("node:fs").readFileSync(require("node:path").join(__dirname,"..","staff-application.html"),"utf8");
 const embedded=html.match(/<script type="application\/json" id="staff-question-schema">([^]*?)<\/script>/);
 assert(embedded);assert.deepEqual(JSON.parse(embedded[1]),questions);
});
