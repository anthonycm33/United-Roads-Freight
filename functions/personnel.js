"use strict";
const HR=new Set(["admin","coo","chro","hr"]);
const OPS=new Set(["director_operations","operations_manager"]);
const ROLES=new Set([...HR,...OPS,"trainer","department_manager"]);
const str=(v,max=300)=>typeof v==="string"?v.slice(0,max):"";
const date=v=>typeof v==="string"?v.slice(0,40):v?.toDate?.().toISOString()||"";
const num=v=>typeof v==="number"&&Number.isFinite(v)?v:null;
const approved=d=>!!d.authUid&&["","active","inactive","on leave","probation","approved","training","orientation"].includes(String(d.status||d.driverStatus||"").toLowerCase().trim());
const driverId=d=>str(d.employeeId||d.driverId,80);
const basic=(d,id)=>({id,name:str(d.name||d.displayName)||"URF member",employeeId:driverId(d),rank:str(d.rank||d.position||d.role),department:str(d.department||d.division),status:str(d.status||d.driverStatus)||"Active"});
function scope(actor,target,assigned){
 const own=target.authUid===actor.uid, global=HR.has(actor.role)||OPS.has(actor.role);
 const department=actor.role==="department_manager"&&!!actor.department&&actor.department===target.department;
 const trainer=actor.role==="trainer"&&actor.department==="Training"&&assigned;
 if(!approved(target)||!(own||global||department||trainer))return null;
 return {own,hr:HR.has(actor.role),training:own||global||trainer||department&&actor.department==="Training",fleet:own||global||department&&["Operations","Fleet Management"].includes(actor.department),handbook:own||HR.has(actor.role)||OPS.has(actor.role),awards:own||global,history:HR.has(actor.role),requests:own||HR.has(actor.role)};
}
const rows=s=>s.docs.map(d=>d.data());
const field=(d,k)=>str(d[k],2000);
const projectTraining=d=>({status:str(d.status),progress:num(d.progress),startDate:date(d.startDate),completionDate:date(d.completionDate),trainer:str(d.trainerName),roadResult:str(d.roadTest?.result),roadScore:num(d.roadTest?.total),roadApproval:str(d.roadTest?.approvalStatus)});
const projectRequest=(d,hr,type)=>({type,status:str(d.status),submittedAt:date(d.submittedAt),...(type==="Leave"?{startDate:date(d.startDate),returnDate:date(d.expectedReturnDate)}:{currentRank:str(d.currentRank),requestedRank:str(d.requestedRank)}),...(hr?{reason:field(d,"reason"),notes:field(d,"reviewNotes")}: {})});
const byDate=(arr,key)=>arr.sort((a,b)=>String(b[key]||"").localeCompare(String(a[key]||"")));
async function handlePersonnel(request,{db,HttpsError}){
 const fail=(c,m)=>{throw new HttpsError(c,m);};
 const uid=request.auth?.uid;if(!uid)fail("unauthenticated","Sign in to continue.");
 const input=request.data||{}, op=input.operation;
 if(!["personnelList","personnelDetail"].includes(op))fail("invalid-argument","Unknown personnel operation.");
 const drivers=db.collection("drivers"), training=db.collection("trainingRecords");
 const [leader,ownDocs]=await Promise.all([db.collection("leadership").doc(uid).get(),drivers.where("authUid","==",uid).get()]);
 const l=leader.exists?leader.data():{},actor={uid,role:str(l.role),department:str(l.department)};
 // Departed, suspended, pending or otherwise unapproved profiles never grant access.
 if(ownDocs.docs.length&&!ownDocs.docs.some(d=>approved(d.data())))fail("permission-denied","Approved URF membership is required.");
 if(!ownDocs.docs.some(d=>approved(d.data()))&&!ROLES.has(actor.role))fail("permission-denied","Approved URF membership is required.");
 const isTrainer=actor.role==="trainer"&&actor.department==="Training";
 const assigned=isTrainer?new Set(rows(await training.where("trainerUid","==",uid).get()).map(d=>d.driverUid)):new Set();
 const allowed=d=>scope(actor,d,assigned.has(d.authUid));
 if(op==="personnelList"){
   let docs=ownDocs.docs;
   if(HR.has(actor.role)||OPS.has(actor.role))docs=(await drivers.get()).docs;
   else if(actor.role==="department_manager"&&actor.department)docs=[...docs,...(await drivers.where("department","==",actor.department).get()).docs];
   else if(isTrainer){
     // Query by assigned trainee UID only, no global directory for trainers.
     for(const target of assigned){if(typeof target==="string"&&target&&target!==uid) docs.push(...(await drivers.where("authUid","==",target).get()).docs);}
   }
   return {members:[...new Map(docs.map(d=>[d.id,d])).values()].filter(d=>allowed(d.data())).map(d=>basic(d.data(),d.id)).sort((a,b)=>a.name.localeCompare(b.name))};
 }
 const id=input.driverDocId;
 if(typeof id!=="string"||!id||id.length>150||id.includes("/"))fail("invalid-argument","Select a driver.");
 const snap=await drivers.doc(id).get(),d=snap.exists?snap.data():null;
 const access=d&&allowed(d);
 if(!access)fail("permission-denied","This personnel file is not accessible.");
 const targetUid=d.authUid,person=basic(d,id);
 const targetLeader=await db.collection("leadership").doc(targetUid).get();
 person.title=str(targetLeader.exists?targetLeader.get("title")||targetLeader.get("role"):"");
 person.joinDate=date(d.joinDate||d.createdAt);
 person.departmentRole=str(d.departmentRole);
 const sections={overview:{...person,...(access.training?{orientation:d.orientationStatus==="approved"&&d.orientationApprovedAt?"Cleared":"Not cleared"}:{})}};
 // Each section has an allowlisted projection. No bulk documents, raw notes, PDFs, contact data or actor UIDs.
 const fetch=async(col,key,value)=>rows(await db.collection(col).where(key,"==",value).get());
 if(access.training){
   let records=await fetch("trainingRecords","driverUid",targetUid);
   if(isTrainer&&!access.own)records=records.filter(r=>r.trainerUid===uid);
   sections.training={orientation:sections.overview.orientation,clearedAt:date(d.orientationApprovedAt),records:records.map(projectTraining)};
 }
 if(access.fleet){
   const assets=await fetch("fleetAssets","assignedDriverUid",targetUid);
   // Current fleet assignment must match the stable document AND authenticated UID.
   sections.fleet={units:assets.filter(a=>a.assignedDriverDocId===id&&a.status==="Assigned").map(a=>({type:str(a.type),number:str(a.number),model:str(a.model),status:str(a.status)})),w900RankEligible:person.rank.trim().toLowerCase()==="lead driver"};
   // Older fleet history stores only names/ID snapshots, not a verified UID. Do not guess attribution.
 }
 if(access.awards){
   sections.awards=byDate((await fetch("driverAwards","driverDocId",id)).filter(a=>a.driverUid===targetUid&&a.status==="Issued").map(a=>({title:str(a.title),category:str(a.category),period:str(a.period),issuedAt:date(a.issuedAt)})),"issuedAt");
 }
 if(access.handbook){
   const root=db.collection("companyHandbooks"), current=await root.doc("current").get();
   const versions=await root.doc("versions").collection("items").select("version","effectiveDate").get();
   sections.handbook=await Promise.all(versions.docs.map(async v=>{
     const ack=await v.ref.collection("acknowledgments").doc(targetUid).get();
     return {version:str(v.get("version")||v.id),effectiveDate:date(v.get("effectiveDate")),current:current.exists&&current.get("version")===v.id,acknowledgedAt:ack.exists?date(ack.get("acknowledgedAt")):""};
   }));
   byDate(sections.handbook,"effectiveDate");
 }
 if(access.requests){
   const [leave,promotion]=await Promise.all([fetch("leaveRequests","uid",targetUid),fetch("promotionRequests","uid",targetUid)]);
   sections.requests=byDate([...leave.map(x=>projectRequest(x,access.hr,"Leave")),...promotion.map(x=>projectRequest(x,access.hr,"Promotion"))],"submittedAt");
 }
 if(access.hr){
   sections.discipline=byDate((await fetch("disciplinaryRecords","driverDocId",id)).filter(x=>x.driverUid===targetUid).map(x=>({action:str(x.actionType),status:str(x.status),effectiveDate:date(x.effectiveDate),endDate:date(x.endDate),notes:field(x,"notes"),resolution:field(x,"closureReason")})),"effectiveDate");
   sections.history=byDate((Array.isArray(d.activityHistory)?d.activityHistory:[]).map(x=>({type:str(x.type),date:date(x.date),notes:field(x,"notes"),recordedBy:str(x.recordedByName)})),"date");
 }
 return {sections};
}
module.exports={handlePersonnel,scope,approved,projectTraining,projectRequest};
