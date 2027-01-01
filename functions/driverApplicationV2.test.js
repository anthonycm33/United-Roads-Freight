"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {handleApplication,validateV2}=require("./applicationSubmission");
class Err extends Error{constructor(code,message){super(message);this.code=code;}}
const good=()=>({
  name:"Test Applicant",discord:"testapplicant",age:25,timeZone:"Eastern (ET)",game:"American Truck Simulator",
  atsExperience:"1–2 years",previousVtc:"No",previousVtcNames:"",previousVtcReason:"",
  availableDays:"2–3 days",scheduledConvoys:"Sometimes, depending on availability",microphone:"Yes",
  inactivityCommunication:"Yes",fleetUnderstanding:"Yes",equipmentAgreement:"Yes",modAgreement:"Yes",
  trainingAgreement:"Yes",roadTestAgreement:"Yes",realisticDriving:"Yes",handbookAgreement:"Yes",
  reasonForJoining:"Join an ATS community",professionalism:"Follow company rules",goals:"Improve my driving",
  leadershipInterest:"No",heardAboutUs:"YouTube",referralCode:"",
  acknowledgments:{age:true,accurate:true,atsOnly:true,noGuarantee:true,recruitmentProcess:true,companyPolicies:true}
});
function fixture(){
  const data=new Map([
    ["drivers/ref",{authUid:"referrer",name:"Referrer",status:"Active",employeeId:"URF-0001",driverId:"URF-0001"}],
    ["employeeIdRegistry/URF-0001",{driverDocId:"ref"}]
  ]);
  const snap=(path,value)=>({id:path.split("/").at(-1),exists:value!==undefined,data:()=>value});
  const doc=path=>({path,get:async()=>snap(path,data.get(path))});
  const col=(path,filter=null,limit=Infinity)=>({
    doc:id=>doc(path+"/"+id),where:(k,o,v)=>col(path,[k,v],limit),limit:n=>col(path,filter,n),
    get:async()=>{const docs=[...data].filter(([k,v])=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1&&(!filter||v[filter[0]]===filter[1])).slice(0,limit).map(([k,v])=>snap(k,v));return {docs,empty:!docs.length};}
  });
  const db={collection:col,runTransaction:async fn=>{
    const staged=[];const result=await fn({get:r=>r.get(),create:(r,d)=>{assert.ok(!data.has(r.path));staged.push(()=>data.set(r.path,d));}});staged.forEach(f=>f());return result;
  }};
  const deps={db,HttpsError:Err,FieldValue:{serverTimestamp:()=>({toMillis:()=>1})}};
  const call=(application=good(),uid="applicant",operation="driverApplicationV2")=>handleApplication({auth:uid?{uid,token:{email:uid+"@example.test"}}:null,data:{operation,application}},deps);
  return {data,call};
}
test("V2 validates all approved answers and excludes obsolete or untrusted data",()=>{
  const input={...good(),etsExperience:"ignored",password:"never store",uid:"forged",status:"approved",additionalInfo:"ignored",previousVtcNames:"ignored"};
  const a=validateV2(input,Err);
  assert.equal(a.applicationVersion,2);assert.equal(a.game,"American Truck Simulator");
  assert.equal(a.goals,input.goals);assert.equal(a.heardAboutUs,"YouTube");
  for(const k of ["etsExperience","password","uid","status","additionalInfo","previousVtcNames","previousVtcReason"])assert.equal(Object.hasOwn(a,k),false);
  assert.equal(Object.keys(a.acknowledgments).length,6);
});
test("VTC details required only when yes; switching to no discards irrelevant answers",()=>{
  for(const key of ["previousVtcNames","previousVtcReason"]){
    assert.throws(()=>validateV2({...good(),previousVtc:"Yes",previousVtcNames:"Previous VTC",previousVtcReason:"Left", [key]:" "},Err),{code:"invalid-argument"});
  }
  assert.equal(validateV2({...good(),previousVtc:"Yes",previousVtcNames:"Example",previousVtcReason:"Changed schedule"},Err).previousVtcReason,"Changed schedule");
  assert.equal(validateV2({...good(),previousVtc:"No",previousVtcReason:"Stale"},Err).previousVtcReason,undefined);
});
test("all six acknowledgments and enumerated choices enforced on the server",()=>{
  for(const key of Object.keys(good().acknowledgments)){
    const input=good();delete input.acknowledgments[key];assert.throws(()=>validateV2(input,Err),{code:"invalid-argument"});
  }
  for(const input of [{...good(),game:"ETS2"},{...good(),roadTestAgreement:"Maybe"},{...good(),reasonForJoining:" "},{...good(),leadershipInterest:""},{...good(),referralCode:"URF-0000"}]){
    assert.throws(()=>validateV2(input,Err),{code:"invalid-argument"});
  }
  // Honest No answers go to HR; no automated eligibility or hiring decision.
  assert.equal(validateV2({...good(),trainingAgreement:"No"},Err).trainingAgreement,"No");
});
test("V2 saves pending records, email from Auth, and duplicate submissions cannot overwrite history",async()=>{
  const {data,call}=fixture();
  assert.deepEqual(await call({...good(),email:"forged@example.test",status:"approved"}),{status:"pending",existing:false});
  const before=data.get("applications/applicant");
  assert.equal(before.email,"applicant@example.test");assert.equal(before.status,"pending");
  assert.equal(before.applicationVersion,2);assert.equal(before.roadTestAgreement,"Yes");
  assert.deepEqual(await call({...good(),goals:"Different"}),{status:"pending",existing:true});
  assert.equal(data.get("applications/applicant"),before);
  assert.deepEqual(await call(good(),"applicant","status"),{status:"pending"});
  assert.equal(data.has("drivers/applicant"),false);assert.equal(data.has("trainingRecords/applicant"),false);
});
test("underage, unauthenticated or existing-member submissions cannot create application records",async()=>{
  const {data,call}=fixture();
  await assert.rejects(call({...good(),age:17}),{code:"invalid-argument"});
  await assert.rejects(call({...good(),age:18.5}),{code:"invalid-argument"});
  await assert.rejects(call(good(),null),{code:"unauthenticated"});
  await assert.rejects(call(good(),"referrer"),{code:"failed-precondition"});
  assert.equal(data.has("applications/applicant"),false);assert.equal(data.has("applications/referrer"),false);
});
test("valid referral creates application and referral together; invalid referral writes neither",async()=>{
  const {data,call}=fixture();
  await assert.rejects(call({...good(),referralCode:"URF-9999"}),{code:"invalid-argument"});
  assert.equal(data.has("applications/applicant"),false);assert.equal(data.has("driverReferrals/applicant"),false);
  assert.deepEqual(await call({...good(),referralCode:"urf-0001"}),{status:"pending",existing:false});
  assert.equal(data.get("applications/applicant").referralCode,"URF-0001");
  assert.equal(data.get("driverReferrals/applicant").status,"Pending");
});
