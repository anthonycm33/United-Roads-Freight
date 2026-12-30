"use strict";
const {activeMember}=require("./departmentReports");
const GLOBAL=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const DEPARTMENTS=new Set(["Operations","Training","Human Resources","Fleet Management","Safety & Compliance","Recruitment","Public Relations"]);
const str=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
const num=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
const date=v=>{const d=v?.toDate?.()||(typeof v==="string"?new Date(v):null);return d instanceof Date&&Number.isFinite(+d)?d.toISOString():null;};
const validUid=v=>typeof v==="string"&&v.length>0&&v.length<=128&&!v.includes("/");
const eligible=d=>validUid(d?.authUid)&&activeMember(d,d.authUid);
const ownScope=(actor,target)=>eligible(target)&&(target.authUid===actor.uid||GLOBAL.has(actor.role)||(actor.role==="department_manager"&&DEPARTMENTS.has(actor.department)&&target.department===actor.department));
const rosterMember=(s)=>{const d=s.data();return {id:s.id,name:str(d.name||d.displayName)||"URF member",employeeId:str(d.employeeId||d.driverId),rank:str(d.rank||d.position||d.role),department:str(d.department),status:str(d.status||d.driverStatus)};};
const projectStats=d=>{
 if(!d||d.linkStatus!=="verified")return {state:"unverified"};
 const year=Number(d.year),month=Number(d.month);
 const period=Number.isInteger(year)&&year>=2000&&year<=2100&&Number.isInteger(month)&&month>=1&&month<=12?year+"-"+String(month).padStart(2,"0"):null;
 const project=g=>({distance:num(g?.drivenDistance),deliveries:num(g?.jobs),revenue:num(g?.revenue)});
 const ats=project(d.ats),ets2=project(d.ets2);
 return {state:"verified",period,updatedAt:date(d.updatedAt),ats,ets2,deliveries:ats.deliveries!==null&&ets2.deliveries!==null?ats.deliveries+ets2.deliveries:null};
};
function projectTraining(d,records){
 const cleared=str(d.orientationStatus).toLowerCase()==="approved"&&!!d.orientationApprovedAt&&!!(d.driverId||d.employeeId);
 const fast=cleared&&d.orientationFastTrack&&typeof d.orientationFastTrack==="object"?d.orientationFastTrack:null;
 const latest=[...records].sort((a,b)=>(date(b.updatedAt||b.startDate)||"").localeCompare(date(a.updatedAt||a.startDate)||""))[0];
 const progress=latest?num(latest.progress):fast?num(fast.completedDays):null;
 const percent=latest?(progress===null?null:Math.min(100,progress)):fast?(progress===null?null:Math.round(Math.min(7,progress)/7*100)):cleared?100:null;
 return {orientation:fast?"Cleared by exception":cleared?"Cleared":"Not cleared",clearedAt:cleared?date(d.orientationApprovedAt):null,status:latest?str(latest.status||latest.trainingOutcome)||"Not recorded":fast?"Fast-track clearance":cleared?"Completed":"No training record",progress:percent};
}
async function handlePerformance(request,{db,HttpsError}){
 const fail=(code,message)=>{throw new HttpsError(code,message);};
 const uid=request.auth?.uid;if(!uid)fail("unauthenticated","Sign in to continue.");
 const input=request.data||{},drivers=db.collection("drivers");
 if(!["performanceRoster","performanceDetail"].includes(input.operation))fail("invalid-argument","Unknown performance operation.");
 const [own,leader]=await Promise.all([drivers.where("authUid","==",uid).limit(2).get(),db.collection("leadership").doc(uid).get()]);
 if(own.docs.length!==1||!eligible(own.docs[0].data()))fail("permission-denied","An approved, uniquely linked URF member account is required.");
 const l=leader.exists?leader.data():{},actor={uid,role:str(l.role),department:str(l.department)};
 const scope=GLOBAL.has(actor.role)?"Company":actor.role==="department_manager"&&DEPARTMENTS.has(actor.department)?"Department":"Self";
 if(input.operation==="performanceRoster"){
   // Only identity/status fields in the roster; fetch detailed metrics on selection.
   const fields=["authUid","name","displayName","employeeId","driverId","rank","position","role","department","status","driverStatus"];
   const docs=scope==="Company"?(await drivers.select(...fields).get()).docs:scope==="Department"?(await drivers.where("department","==",actor.department).select(...fields).get()).docs:[];
   const candidates=[...new Map([own.docs[0],...docs].map(s=>[s.id,s])).values()].filter(s=>ownScope(actor,s.data()));
   const counts=new Map();for(const s of candidates){const id=s.data().authUid;counts.set(id,(counts.get(id)||0)+1);}
   return {scope,ownId:own.docs[0].id,members:candidates.filter(s=>counts.get(s.data().authUid)===1).map(rosterMember).sort((a,b)=>a.name.localeCompare(b.name))};
 }
 const id=input.driverDocId??own.docs[0].id;
 if(typeof id!=="string"||!id||id.length>150||id.includes("/"))fail("invalid-argument","Select a driver.");
 const target=id===own.docs[0].id?own.docs[0]:await drivers.doc(id).get();
 if(!target.exists||!ownScope(actor,target.data()))fail("permission-denied","This performance dashboard is not accessible.");
 const d=target.data(),targetUid=d.authUid;
 const unique=targetUid===uid?own:await drivers.where("authUid","==",targetUid).limit(2).get();
 if(unique.docs.length!==1||unique.docs[0].id!==id)fail("permission-denied","This member account linkage could not be verified.");
 const section=async fn=>{try{return await fn();}catch{return null;}};
 const full=targetUid===uid||GLOBAL.has(actor.role);
 const canTraining=full||actor.department==="Training";
 const canFleet=full||["Operations","Fleet Management"].includes(actor.department);
 const restricted={restricted:true};
 const [stats,training,fleet,awards,handbook,referrals]=await Promise.all([
   section(async()=>{const s=await db.collection("driverTruckyStats").doc(targetUid).get();return projectStats(s.exists?s.data():null);}),
   canTraining?section(async()=>{const s=await db.collection("trainingRecords").where("driverUid","==",targetUid).select("status","trainingOutcome","progress","updatedAt","startDate").get();return projectTraining(d,s.docs.map(x=>x.data()));}):restricted,
   canFleet?section(async()=>{const s=await db.collection("fleetAssets").where("assignedDriverUid","==",targetUid).select("assignedDriverDocId","status","type","number","model").get();return s.docs.map(x=>x.data()).filter(a=>a.assignedDriverDocId===id&&a.status==="Assigned").map(a=>({type:str(a.type),number:str(a.number),model:str(a.model)})).sort((a,b)=>a.type.localeCompare(b.type)||a.number.localeCompare(b.number));}):restricted,
   full?section(async()=>{const s=await db.collection("driverAwards").where("driverDocId","==",id).select("driverUid","status","title","issuedAt").get();const rows=s.docs.map(x=>x.data()).filter(a=>a.driverUid===targetUid&&a.status==="Issued").map(a=>({title:str(a.title),issuedAt:date(a.issuedAt)})).sort((a,b)=>(b.issuedAt||"").localeCompare(a.issuedAt||""));return {count:rows.length,recent:rows.slice(0,5)};}):restricted,
   full?section(async()=>{const root=db.collection("companyHandbooks"),s=await root.doc("current").get();if(!s.exists)return {state:"unpublished"};const v=s.data();if(typeof v.version!=="string"||!/^\d+(\.\d+){1,2}$/.test(v.version))return null;const a=await root.doc("versions").collection("items").doc(v.version).collection("acknowledgments").doc(targetUid).get();const ack=a.exists?a.data():null;const at=ack&&ack.version===v.version&&ack.digest===v.digest?date(ack.acknowledgedAt):null;return {state:at?"Acknowledged":"Required",version:v.version,acknowledgedAt:at};}):restricted,
   (full||actor.department==="Recruitment")?section(async()=>{const q=await db.collection("driverReferrals").where("referrerUid","==",targetUid).select("referrerDriverDocId","status").get();const rows=q.docs.map(x=>x.data()).filter(r=>r.referrerDriverDocId===id);return {qualified:rows.filter(r=>r.status==="Qualified").length};}):restricted
 ]);
 return {member:rosterMember(target),stats,training,fleet,awards,handbook,referrals};
}
module.exports={handlePerformance,projectStats,projectTraining,ownScope};
