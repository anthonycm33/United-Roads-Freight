"use strict";
const MANAGERS=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const TRAINING_OPERATIONS=new Set(["trainingScheduleSave","trainingGraduationStats"]);
const isTrainer=l=>l?.role==="trainer"&&l.department==="Training";
const clean=(v,max)=>typeof v==="string"?v.trim().slice(0,max):"";
function validDate(v){
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<"2000-01-01"||v>"2100-12-31")return false;
 const d=new Date(v+"T00:00:00Z");return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;
}
function scheduleInput(input,fail){
 const result={};
 for(const key of ["orientation","roadTest","followUp"]){
  const raw=input?.[key];
  if(!raw||typeof raw.date!=="string"||typeof raw.time!=="string")fail("invalid-argument","Provide all schedule fields; blank dates clear appointments.");
  if(raw.date&&!validDate(raw.date))fail("invalid-argument","Enter valid calendar dates.");
  if(raw.time&&(!raw.date||!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time)))fail("invalid-argument","Enter a valid Eastern time with a date.");
  result[key]={date:raw.date,time:raw.time};
 }
 return result;
}
function graduationEntry(actual,driverUid,approvedBy,approvedAt,fast){
 return {driverUid,trainerUid:clean(actual.trainerUid,128),trainerName:clean(actual.trainerName,160)||"Unassigned",approvedBy,approvedAt,fastTrack:!!fast,
  completedDays:Array.isArray(actual.dayChecks)?actual.dayChecks.slice(0,7).filter(Boolean).length:0,
  roadScore:actual.roadTest?.total!=null&&Number.isFinite(Number(actual.roadTest.total))&&Number(actual.roadTest.total)>=0&&Number(actual.roadTest.total)<=100?Number(actual.roadTest.total):null};
}
function summarizeGraduations(docs){
 const rows=new Map();
 for(const d of docs){const r=d.data();const uid=r.trainerUid||"";const row=rows.get(uid)||{uid,name:clean(r.trainerName,160)||"Unassigned",graduated:0,fastTrack:0};if(r.fastTrack)row.fastTrack++;else row.graduated++;rows.set(uid,row);}
 return [...rows.values()].sort((a,b)=>b.graduated-a.graduated||a.name.localeCompare(b.name));
}
async function handleTrainingManagement(request,{db,FieldValue,HttpsError}){
 const fail=(code,message)=>{throw new HttpsError(code,message);};
 const uid=request.auth?.uid,input=request.data||{};
 if(!uid)fail("unauthenticated","Sign in to continue.");
 if(!TRAINING_OPERATIONS.has(input.operation))fail("invalid-argument","Unknown training operation.");
 const leadRef=db.collection("leadership").doc(uid);
 const authorize=lead=>{const l=lead.exists?lead.data():{};if(!MANAGERS.has(l.role)&&!isTrainer(l))fail("permission-denied","Training staff or management access is required.");return MANAGERS.has(l.role);};
 if(input.operation==="trainingGraduationStats"){
  const manager=authorize(await leadRef.get());
  const base=db.collection("trainingGraduations");
  const snap=await (manager?base:base.where("trainerUid","==",uid)).limit(1001).get();
  if(snap.size>1000)fail("resource-exhausted","Graduation history exceeds the reporting limit. Contact administration.");
  return {rows:summarizeGraduations(snap.docs),scope:manager?"company":"assigned"};
 }
 if(typeof input.recordId!=="string"||!input.recordId||input.recordId.includes("/")||input.recordId.length>1500)fail("invalid-argument","Choose a training record.");
 if(!Number.isInteger(input.revision)||input.revision<0)fail("invalid-argument","Refresh the training record first.");
 const schedule=scheduleInput(input.schedule,fail);
 const ref=db.collection("trainingRecords").doc(input.recordId);
 return db.runTransaction(async tx=>{
  const [lead,snap]=await Promise.all([tx.get(leadRef),tx.get(ref)]);
  const manager=authorize(lead);
  if(!snap.exists)fail("not-found","Training record no longer exists.");
  const r=snap.data();
  if(!manager&&r.trainerUid!==uid)fail("permission-denied","You can only schedule training assigned to you.");
  if((r.trainingSchedule?.revision||0)!==input.revision)fail("aborted","The schedule changed. Refresh before saving.");
  if(typeof input.expectedTrainerUid!=="string"||input.expectedTrainerUid!==(r.trainerUid||""))fail("aborted","The trainer assignment changed. Refresh before saving.");
  const next={...schedule,revision:input.revision+1,updatedAt:FieldValue.serverTimestamp(),updatedBy:uid};
  tx.update(ref,{trainingSchedule:next});
  return {revision:next.revision};
 });
}
module.exports={TRAINING_OPERATIONS,handleTrainingManagement,scheduleInput,graduationEntry,summarizeGraduations};
