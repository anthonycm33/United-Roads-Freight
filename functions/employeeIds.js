"use strict";
const {createHash}=require("node:crypto");
const {graduationEntry}=require("./trainingManagement");
const MANAGERS=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const EXECUTIVES=new Set(["admin","coo"]);
const OPERATIONS=new Set(["employeeIdAudit","employeeIdMigrate","employeeIdClearOrientation"]);
const FORMAT=/^URF-(\d{4})$/;
const trim=v=>typeof v==="string"?v.trim():"";
const numberOf=v=>{const m=FORMAT.exec(trim(v));return m&&Number(m[1])>0?Number(m[1]):0};
const format=n=>n>0&&n<=9999?"URF-"+String(n).padStart(4,"0"):"";
const active=d=>!["terminated","removed","resigned","former member","deleted","rejected","pending","suspended"].includes(String(d.status||d.driverStatus||"").trim().toLowerCase());
const cleared=d=>String(d.orientationStatus||"").toLowerCase()==="approved"&&!!d.orientationApprovedAt;
const name=d=>trim(d.name||d.displayName)||"URF member";
function orientationRequirements(record){
 return [
  ["Training status: Passed",["passed","completed"].includes(String(record.status||record.trainingOutcome||record.outcome||"").trim().toLowerCase())],
  ["Seven training days completed",Array.isArray(record.dayChecks)&&record.dayChecks.length>=7&&record.dayChecks.slice(0,7).every(Boolean)],
  ["Road test: Passed (80/100 or higher)",String(record.roadTest?.result||"").trim().toUpperCase()==="PASSED"&&Number(record.roadTest?.total)>=80],
  ["Supervisor approval: Approved",String(record.roadTest?.approvalStatus||"").trim().toUpperCase()==="APPROVED"]
 ];
}
function parseFloor(v,fail){
 if(v===undefined||v===null||v==="")return 0;
 if(typeof v!=="number"||!Number.isInteger(v)||v<0||v>9999)fail("invalid-argument","Enter a highest previously issued number from 0 to 9999.");
 return v;
}
// The allocator never fills historical gaps. A number at or below the high-water
// mark stays unavailable even if the driver account or registry entry is deleted.
function planIds(drivers,ledger,control={},floor=0){
 const records=[...drivers].sort((a,b)=>String(a.data.joinDate||"").localeCompare(String(b.data.joinDate||""))||name(a.data).localeCompare(name(b.data))||a.id.localeCompare(b.id));
 const ledgerMap=new Map(ledger.map(r=>[r.id,r.data]));
 const owners=new Map(),uidOwners=new Map(),rows=[],conflicts=[];
 let high=Math.max(Number.isInteger(control.highWater)?control.highWater:0,floor,0);
 for(const r of ledger)high=Math.max(high,numberOf(r.id));
 for(const r of records){
  const a=trim(r.data.driverId), b=trim(r.data.employeeId), na=numberOf(a),nb=numberOf(b);
  const uid=trim(r.data.authUid);
  if(uid&&uidOwners.has(uid))conflicts.push(name(r.data)+": more than one driver profile is linked to the same account.");
  if(uid)uidOwners.set(uid,r.id);
  high=Math.max(high,na,nb);
  if(na&&nb&&na!==nb)conflicts.push(name(r.data)+": conflicting four-digit IDs "+a+" and "+b+".");
  for(const value of new Set([na,nb].filter(Boolean))){
   const id=format(value), other=owners.get(id), entry=ledgerMap.get(id);
   if(other&&other!==r.id)conflicts.push(id+" is assigned to more than one driver.");
   if(entry&&entry.driverDocId!==r.id)conflicts.push(id+" is reserved by a different driver record.");
   owners.set(id,r.id);
  }
  rows.push({docId:r.id,name:name(r.data),rank:trim(r.data.rank||r.data.position||r.data.role),status:trim(r.data.status||r.data.driverStatus)||"Active",orientation:cleared(r.data)?"Cleared":"Not cleared",linked:!!trim(r.data.authUid),driverId:a,employeeId:b,existing:a||b,proposed:format(na||nb),state:na||nb?"Assigned":a||b?"Legacy":cleared(r.data)?"Cleared without ID":"Awaiting orientation"});
 }
 const initialHigh=high;
 for(const row of rows){
  if(row.state==="Legacy"||row.state==="Cleared without ID"){
   if(!row.linked){conflicts.push(row.name+": no verified account is linked. Resolve the driver profile before allocating an ID.");continue;}
   if(high>=9999){conflicts.push("Employee ID range exhausted.");continue;}
   row.proposed=format(++high);
  }
  row.change=!!row.proposed&&(row.driverId!==row.proposed||row.employeeId!==row.proposed);
  row.register=!!row.proposed&&!ledgerMap.has(row.proposed);
 }
 const currentDocs=new Set(records.map(r=>r.id));
 const reserved=ledger.filter(x=>!currentDocs.has(x.data.driverDocId)||owners.get(x.id)!==x.data.driverDocId).map(x=>x.id).sort();
 const digest=createHash("sha256").update(JSON.stringify({records:rows.map(r=>[r.docId,r.name,r.rank,r.status,r.orientation,r.linked,r.driverId,r.employeeId,r.proposed]),ledger:[...ledger].sort((a,b)=>a.id.localeCompare(b.id)).map(r=>[r.id,r.data.driverDocId]),highWater:control.highWater||0,initialized:!!control.initialized,floor})).digest("hex");
 return {rows,conflicts:[...new Set(conflicts)],reserved,initialHigh,highWater:high,next:format(high+1),digest,initialized:!!control.initialized,changes:rows.filter(r=>r.change).length,registrations:rows.filter(r=>r.register).length};
}
async function handleEmployeeIdOperation(request,{db,FieldValue,HttpsError}){
 const fail=(code,m)=>{throw new HttpsError(code,m)};
 if(!request.auth?.uid)fail("unauthenticated","Sign in to continue.");
 const uid=request.auth.uid, input=request.data||{}, op=input.operation;
 if(!OPERATIONS.has(op))fail("invalid-argument","Unknown employee ID operation.");
 const leaderRef=db.collection("leadership").doc(uid), drivers=db.collection("drivers"), ledger=db.collection("employeeIdRegistry"), controlRef=db.collection("employeeIdControl").doc("sequence");
 const floor=parseFloor(input.floor,fail);
 const load=async tx=>{
  const lead=await tx.get(leaderRef);
  const role=lead.exists?lead.get("role"):"";
  if(!MANAGERS.has(role))fail("permission-denied","HR or executive leadership access is required.");
  const [driverSnap,ledgerSnap,control]=await Promise.all([tx.get(drivers),tx.get(ledger),tx.get(controlRef)]);
  const members=driverSnap.docs.map(d=>({id:d.id,data:d.data(),ref:d.ref}));
  const records=ledgerSnap.docs.map(d=>({id:d.id,data:d.data(),ref:d.ref}));
  return {role,members,records,control:control.exists?control.data():{}};
 };
 if(op==="employeeIdAudit"){
  return db.runTransaction(async tx=>{
   const s=await load(tx);
   const p=planIds(s.members,s.records,s.control,floor);
   return {...p,canMigrate:EXECUTIVES.has(s.role)};
  });
 }
 if(op==="employeeIdMigrate"){
  if(input.confirmed!==true||typeof input.digest!=="string")fail("invalid-argument","Review and confirm a fresh ID audit.");
  return db.runTransaction(async tx=>{
   const s=await load(tx);
   if(!EXECUTIVES.has(s.role))fail("permission-denied","Only executive leadership may migrate existing IDs.");
   const p=planIds(s.members,s.records,s.control,floor);
   if(p.digest!==input.digest)fail("aborted","The roster or ID register changed. Refresh the audit before applying it.");
   if(p.conflicts.length)fail("failed-precondition","Resolve all ID conflicts before migration.");
   if(p.changes+p.registrations+1>450)fail("resource-exhausted","This migration is too large for one atomic transaction. Contact administration; no records were changed.");
   const now=FieldValue.serverTimestamp();
   const byId=new Map(s.members.map(m=>[m.id,m]));
   for(const row of p.rows){
    if(row.register)tx.create(ledger.doc(row.proposed),{driverDocId:row.docId,issuedAt:now,issuedBy:uid,source:"roster-audit",...(row.existing&&row.existing!==row.proposed?{previousId:row.existing}:{} )});
    if(row.change){
     const old=byId.get(row.docId).data;
     const prior=[...new Set([...(Array.isArray(old.previousEmployeeIds)?old.previousEmployeeIds:[]),trim(old.driverId),trim(old.employeeId)].filter(v=>typeof v==="string"&&v&&v!==row.proposed))];
     tx.update(drivers.doc(row.docId),{driverId:row.proposed,employeeId:row.proposed,employeeIdAssignedAt:now,employeeIdAssignedBy:uid,...(prior.length?{previousEmployeeIds:prior}:{} )});
    }
   }
   tx.set(controlRef,{initialized:true,highWater:p.highWater,lastAuditedAt:now,lastAuditedBy:uid},{merge:true});
   return {success:true,changes:p.changes,registrations:p.registrations,next:p.next};
  });
 }
 const recordId=trim(input.recordId),driverUid=trim(input.driverUid);
 if(!recordId||recordId.includes("/")||!driverUid||driverUid.includes("/"))fail("invalid-argument","Select an approved driver and training record.");
 const fast=input.fastTrack===true,reason=trim(input.reason);
 if(fast&&(!reason||reason.length>500))fail("invalid-argument","Enter a reason of up to 500 characters.");
 return db.runTransaction(async tx=>{
  const s=await load(tx);
  if(fast&&!EXECUTIVES.has(s.role))fail("permission-denied","Only executives may fast-track orientation.");
  const trainingRef=db.collection("trainingRecords").doc(recordId),record=await tx.get(trainingRef);
  const matches=s.members.filter(m=>m.data.authUid===driverUid);
  if(matches.length!==1||!record.exists||record.get("driverUid")!==driverUid)fail("failed-precondition","A unique matching training record and driver profile are required.");
  const target=matches[0],d=target.data,actual=record.data();
  if(!active(d))fail("failed-precondition","The member is not currently eligible for orientation clearance.");
  if(cleared(d))fail("failed-precondition","Orientation has already been approved; use the training record cleanup action.");
  const waived=orientationRequirements(actual).filter(([,met])=>!met).map(([label])=>label);
  if(fast){
   if(!waived.length||JSON.stringify(waived)!==JSON.stringify(input.expectedWaivers))fail("aborted","Training requirements changed. Review the waivers or use standard clearance.");
  }else if(waived.length)fail("failed-precondition","All training requirements must be met before standard clearance.");
  if(!s.control.initialized)fail("failed-precondition","An executive must complete the Employee ID Tracker roster audit before the first ID is allocated.");
  const p=planIds(s.members,s.records,s.control,0);
  if(p.conflicts.length||p.changes||p.registrations)fail("failed-precondition","The employee ID register needs a fresh executive audit before assigning IDs.");
  const previous=numberOf(d.driverId)||numberOf(d.employeeId);
  const n=previous||p.highWater+1,assignedId=format(n);
  if(!assignedId)fail("resource-exhausted","All employee IDs have been allocated.");
  const existing=s.records.find(r=>r.id===assignedId);
  if(existing&&existing.data.driverDocId!==target.id)fail("failed-precondition","Employee ID is reserved by another driver.");
  const now=FieldValue.serverTimestamp(),updated={driverId:assignedId,employeeId:assignedId,joinDate:d.joinDate||d.createdAt||new Date().toISOString().slice(0,10),orientationStatus:"approved",orientationApprovedBy:uid,orientationApprovedAt:now};
  if(!previous){updated.employeeIdAssignedAt=now;updated.employeeIdAssignedBy=uid;}
  if(fast){updated.orientationFastTrack={reason,waivedRequirements:waived,sourceRecordId:recordId,trainingStatus:String(actual.status||actual.trainingOutcome||"not_started").slice(0,80),completedDays:Array.isArray(actual.dayChecks)?actual.dayChecks.slice(0,7).filter(Boolean).length:0,roadTestScore:actual.roadTest?.total!=null&&Number.isFinite(Number(actual.roadTest.total))?Number(actual.roadTest.total):null,roadTestResult:String(actual.roadTest?.result||"Not submitted").slice(0,80),supervisorApproval:String(actual.roadTest?.approvalStatus||"Not approved").slice(0,80),approvedBy:uid,approvedAt:now};}
  if(!existing)tx.create(ledger.doc(assignedId),{driverDocId:target.id,issuedAt:now,issuedBy:uid,source:fast?"fast-track":"orientation"});
  tx.set(controlRef,{highWater:Math.max(p.highWater,n)},{merge:true});
  tx.update(drivers.doc(target.id),updated);
  // Preserve verified graduation attribution when the existing clearance workflow removes the active record.
  tx.create(db.collection("trainingGraduations").doc(target.id),graduationEntry(actual,driverUid,uid,now,fast));
  tx.delete(trainingRef);
  return {assignedId};
 });
}
module.exports={EMPLOYEE_ID_OPERATIONS:OPERATIONS,handleEmployeeIdOperation,planIds,numberOf,format,orientationRequirements};
