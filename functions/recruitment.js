"use strict";
const {activeMember}=require("./departmentReports");
const {monthET}=require("./referrals");
const RECRUITMENT_OPERATIONS=new Set(["recruitmentAccess","recruitmentList","recruitmentTeam","recruitmentSearch","recruitmentStaffSave","recruitmentAssign","recruitmentSave","recruitmentStats","recruitmentDue","recruitmentHistory"]);
const HR=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const STAGES=["new","contacted","interview_scheduled","interview_completed","follow_up","ready_for_hr"];
const RECOMMENDATIONS=["none","recommend_approval","recommend_decline","follow_up"];
const PAGE=50, STATS_LIMIT=500;
const clean=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
const name=d=>clean(d?.name||d?.displayName)||"URF member";
const ms=v=>typeof v?.toMillis==="function"?v.toMillis():v instanceof Date?+v:0;
const iso=v=>ms(v)?new Date(ms(v)).toISOString():"";
const status=a=>String(a?.status||"").toLowerCase();
const validId=v=>typeof v==="string"&&v.length>0&&v.length<=150&&!v.includes("/")&&v!=="."&&v!=="..";
const dateET=now=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day;};
const dateOk=v=>typeof v==="string"&&(v===""||(/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(+new Date(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v));
function verifiedHire(application,record,profiles){
 if(status(application)!=="approved"||!application.uid||!record.assigneeUid||!ms(record.assignedAt)||!ms(application.reviewedAt)||ms(record.assignedAt)>ms(application.reviewedAt)||profiles.length!==1)return null;
 const d=profiles[0];if(d.authUid!==application.uid||d.orientationStatus!=="approved"||!ms(d.orientationApprovedAt)||ms(d.orientationApprovedAt)<ms(application.reviewedAt))return null;
 return d.orientationApprovedAt;
}
function summarize(rows,roster,now){
 const result=new Map(),today=dateET(now),month=monthET(now),seen=new Set();
 for(const {record:r,application:a,profiles} of rows){
  if(!r.assigneeUid)continue;
  const item=result.get(r.assigneeUid)||{uid:r.assigneeUid,name:roster.get(r.assigneeUid)?.name||r.assigneeName||"Former recruiter",assigned:0,contacted:0,interviews:0,approved:0,successful:0,monthly:0,due:0};
  item.assigned++;if(ms(r.contactedAt))item.contacted++;if(ms(r.interviewCompletedAt))item.interviews++;
  if(status(a)==="approved")item.approved++;
  if(status(a)==="pending"&&r.followUpDate&&r.followUpDate<=today)item.due++;
  const completed=verifiedHire(a,r,profiles);
  if(completed&&!seen.has(a.uid)){seen.add(a.uid);item.successful++;if(monthET(new Date(ms(completed)))===month)item.monthly++;}
  result.set(r.assigneeUid,item);
 }
 for(const [uid,member] of roster)if(member.active&&!result.has(uid))result.set(uid,{uid,name:member.name,assigned:0,contacted:0,interviews:0,approved:0,successful:0,monthly:0,due:0});
 return [...result.values()].sort((a,b)=>b.monthly-a.monthly||b.successful-a.successful||b.interviews-a.interviews||a.name.localeCompare(b.name));
}
function project(appSnap,caseSnap,manager,actor){
 const a=appSnap.data();if(!a)return null;const r=caseSnap?.data()||{};
 const open=status(a)==="pending";
 // Recruiters get contact details only while actively assigned an open application.
 return {id:appSnap.id,name:clean(a.name,100)||"Applicant",status:status(a)||"unknown",submittedAt:iso(a.submittedAt),source:clean(a.heardAboutUs,100),
  ...(open?{email:clean(a.email,254),discord:clean(a.discord,100)}:{}),
  case:{revision:r.revision||0,assigneeUid:r.assigneeUid||"",assigneeName:r.assigneeName||"",stage:r.stage||"new",
    interviewDate:r.interviewDate||"",interviewTime:r.interviewTime||"",followUpDate:r.followUpDate||"",recommendation:r.recommendation||"none",notes:clean(r.notes,2000),
    updatedAt:iso(r.updatedAt),assignedAt:iso(r.assignedAt),contactedAt:iso(r.contactedAt),interviewCompletedAt:iso(r.interviewCompletedAt)},
  canAssign:manager&&open,canEdit:open&&(manager||r.assigneeUid===actor)};
}
async function handleRecruitment(request,{db,FieldValue,HttpsError,now=new Date()}){
 const fail=(c,m)=>{throw new HttpsError(c,m);};
 const uid=request.auth?.uid, input=request.data||{},op=input.operation;
 if(!uid)fail("unauthenticated","Sign in to continue.");
 if(!RECRUITMENT_OPERATIONS.has(op))fail("invalid-argument","Unknown recruitment operation.");
 const members=db.collection("drivers"), leaders=db.collection("leadership"), staff=db.collection("recruitmentStaff"), cases=db.collection("recruitmentCases"), applications=db.collection("applications");
 const read=(reader,ref)=>reader(ref);
 async function member(reader,target){const s=await read(reader,members.where("authUid","==",target).limit(2));return s.docs.length===1&&activeMember(s.docs[0].data(),target)?s.docs[0]:null;}
 async function actor(reader){
  const [l,s,d]=await Promise.all([read(reader,leaders.doc(uid)),read(reader,staff.doc(uid)),member(reader,uid)]);
  const leader=l.data()||{},grant=s.data()||{};
  const manage=HR.has(leader.role)||(leader.role==="department_manager"&&leader.department==="Recruitment"&&!!d);
  const configure=HR.has(leader.role);
  const own=!!d&&grant.active===true&&grant.driverDocId===d.id;
  return {manage,configure,own,allowed:manage||own,name:name(d?.data()||leader)};
 }
 const direct=ref=>ref.get(), access=await actor(direct);
 if(op==="recruitmentAccess")return {allowed:access.allowed,manage:access.manage,configure:access.configure};
 if(!access.allowed)fail("permission-denied","Recruitment access is required.");
 async function team(reader=direct){
  const snapshot=await read(reader,staff.limit(501));
  if(snapshot.docs.length>500)fail("resource-exhausted","Recruitment team directory exceeds its current limit.");
  const rows=await Promise.all(snapshot.docs.map(async s=>{
   const grant=s.data(),d=grant.active===true?await member(reader,s.id):null;
   return [s.id,{uid:s.id,name:grant.name||"URF member",active:!!d&&d.id===grant.driverDocId,granted:grant.active===true,revision:grant.revision||0}];
  }));return new Map(rows);
 }
 if(op==="recruitmentTeam"){
  if(!access.manage)fail("permission-denied","Recruitment manager access required.");
  return {members:[...(await team()).values()]};
 }
 if(op==="recruitmentSearch"){
  if(!access.configure)fail("permission-denied","HR or executive access required.");
  const term=clean(input.term,80).toLowerCase();if(term.length<2)fail("invalid-argument","Enter at least two letters of a member name or ID.");
  const snapshot=await members.limit(1001).get();
  if(snapshot.docs.length>1000)fail("resource-exhausted","Directory limit reached. Contact URF administration.");
  const candidates=snapshot.docs.filter(d=>{const m=d.data();return m.authUid&&activeMember(m,m.authUid)&&[m.name,m.displayName,m.employeeId,m.driverId].some(v=>clean(v).toLowerCase().includes(term));}).slice(0,30);
  const result=await Promise.all(candidates.map(async d=>{const m=d.data(),unique=await member(direct,m.authUid);if(unique?.id!==d.id)return null;const grant=(await staff.doc(m.authUid).get()).data()||{};return {uid:m.authUid,name:name(m),driverNumber:clean(m.employeeId||m.driverId,40),granted:grant.active===true,revision:grant.revision||0};}));
  return {members:result.filter(Boolean)};
 }
 if(op==="recruitmentStaffSave"){
  if(!access.configure)fail("permission-denied","HR or executive access required.");
  if(!validId(input.uid)||typeof input.active!=="boolean"||!Number.isSafeInteger(input.revision)||input.revision<0)fail("invalid-argument","Choose a member and refresh their current access.");
  return db.runTransaction(async tx=>{
   const get=ref=>tx.get(ref),fresh=await actor(get);if(!fresh.configure)fail("permission-denied","HR or executive access required.");
   const ref=staff.doc(input.uid),snap=await get(ref),prev=snap.data()||{};
   if((prev.revision||0)!==input.revision)fail("aborted","Recruiter access changed. Refresh before retrying.");
   const d=input.active?await member(get,input.uid):null;
   if(input.active&&!d)fail("failed-precondition","Select a uniquely linked active URF member.");
   if(!input.active&&!snap.exists)fail("not-found","Recruiter access not found.");
   const next={active:input.active,revision:(prev.revision||0)+1,driverDocId:d?.id||prev.driverDocId,name:d?name(d.data()):prev.name,updatedAt:FieldValue.serverTimestamp(),updatedBy:uid};
   tx.set(ref,next,{merge:true});tx.create(ref.collection("events").doc(),{action:input.active?"granted":"revoked",actorUid:uid,at:FieldValue.serverTimestamp()});
   return {success:true};
  });
 }
 if(op==="recruitmentList"){
  if(input.cursor!=null&&!validId(input.cursor))fail("invalid-argument","Invalid page.");
  const filter=input.filter||"pending";if(access.manage&&!["pending","approved","rejected","all"].includes(filter))fail("invalid-argument","Invalid status filter.");
  let q=access.manage?(filter==="all"?applications:applications.where("status","==",filter)):cases.where("assigneeUid","==",uid);
  q=q.orderBy("__name__").limit(PAGE+1);if(input.cursor)q=q.startAfter(input.cursor);
  const list=await q.get(),page=list.docs.slice(0,PAGE);
  const rows=await Promise.all(page.map(async s=>{
   const [a,c]=access.manage?[s,await cases.doc(s.id).get()]:[await applications.doc(s.id).get(),s];
   if(!a.exists||(!access.manage&&c.data()?.assigneeUid!==uid))return null;
   return project(a,c,access.manage,uid);
  }));
  return {rows:rows.filter(Boolean),cursor:list.docs.length>PAGE?page.at(-1).id:null,today:dateET(now),manage:access.manage,configure:access.configure};
 }
 if(op==="recruitmentDue"){
  const q=access.manage?cases:cases.where("assigneeUid","==",uid);
  const snap=await q.limit(STATS_LIMIT+1).get();
  if(snap.docs.length>STATS_LIMIT)return {available:false};
  const today=dateET(now),due=snap.docs.filter(d=>{const r=d.data();return r.assigneeUid&&r.followUpDate&&r.followUpDate<=today;});
  const pending=await Promise.all(due.map(async d=>status((await applications.doc(d.id).get()).data())==="pending"));
  return {available:true,count:pending.filter(Boolean).length};
 }
 if(op==="recruitmentHistory"){
  if(!access.manage)fail("permission-denied","Recruitment manager access required.");
  if(!validId(input.id))fail("invalid-argument","Choose an application.");
  const list=await cases.doc(input.id).collection("events").orderBy("at","desc").limit(25).get();
  return {events:list.docs.map(d=>{const e=d.data();return {action:e.action,actorName:e.actorName,at:iso(e.at),previousStage:e.previousStage,stage:e.stage,
    previousNotes:e.previousNotes,previousInterviewDate:e.previousInterviewDate,previousInterviewTime:e.previousInterviewTime,previousFollowUpDate:e.previousFollowUpDate,previousRecommendation:e.previousRecommendation,revision:e.revision};})};
 }
 if(op==="recruitmentStats"){
  // Explicitly fail rather than presenting partial data as a complete leaderboard.
  const snap=await cases.limit(STATS_LIMIT+1).get();if(snap.docs.length>STATS_LIMIT)return {available:false,reason:"Recruitment history exceeds the current reporting limit. Contact URF administration."};
  const roster=await team();
  const rows=await Promise.all(snap.docs.map(async s=>{
   const record=s.data(),a=(await applications.doc(s.id).get()).data();
   const profiles=status(a)==="approved"&&a.uid?(await members.where("authUid","==",a.uid).limit(2).get()).docs.map(d=>d.data()):[];
   return {record,application:a,profiles};
  }));
  // Only aggregate counts leave this operation; no unrelated candidate details.
  const results=summarize(rows,roster,now);
  return {available:true,month:monthET(now),mine:results.find(r=>r.uid===uid)||null,leaderboard:results.filter(r=>roster.get(r.uid)?.active).map(({uid,...r})=>r),
    ...(access.manage?{team:results.map(({uid,...r})=>r)}:{})};
 }
 if(!validId(input.id)||!Number.isSafeInteger(input.revision)||input.revision<0)fail("invalid-argument","Choose an application and refresh its current revision.");
 return db.runTransaction(async tx=>{
  const get=ref=>tx.get(ref),fresh=await actor(get);
  if(!fresh.allowed)fail("permission-denied","Recruitment access changed.");
  const ref=cases.doc(input.id),[a,s]=await Promise.all([get(applications.doc(input.id)),get(ref)]);
  const record=s.data()||{};
  // Check access before exposing case existence or revision.
  if(op==="recruitmentAssign"&&!fresh.manage)fail("permission-denied","Recruitment manager access required.");
  if(op==="recruitmentSave"&&!fresh.manage&&record.assigneeUid!==uid)fail("permission-denied","Only your assigned applicants may be updated.");
  if(!a.exists||status(a.data())!=="pending")fail("failed-precondition","Only pending applications can be updated.");
  if((record.revision||0)!==input.revision)fail("aborted","Case changed. Refresh before editing.");
  let changes,action;
  if(op==="recruitmentAssign"){
   if(input.assigneeUid!==""&&!validId(input.assigneeUid))fail("invalid-argument","Select an eligible recruiter or unassign.");
   if(input.assigneeUid===record.assigneeUid)return {success:true};
   const grant=input.assigneeUid?(await get(staff.doc(input.assigneeUid))).data():null;
   const d=input.assigneeUid?await member(get,input.assigneeUid):null;
   if(input.assigneeUid&&(!d||!grant?.active||d.id!==grant.driverDocId))fail("failed-precondition","The selected recruiter is no longer active.");
   changes={assigneeUid:input.assigneeUid,assigneeName:d?name(d.data()):"",assignedAt:input.assigneeUid?FieldValue.serverTimestamp():null,
    // Previous assignee's work remains in the audit history; current attribution starts fresh.
    stage:"new",interviewDate:"",interviewTime:"",followUpDate:"",recommendation:"none",notes:"",contactedAt:null,interviewCompletedAt:null};action="assignment";
  }else if(op==="recruitmentSave"){
   if(!record.assigneeUid)fail("failed-precondition","Assign a recruiter first.");
   const v=input.case||{};
   if(!STAGES.includes(v.stage)||!RECOMMENDATIONS.includes(v.recommendation)||!dateOk(v.interviewDate)||!dateOk(v.followUpDate)||typeof v.interviewTime!=="string"||
     (v.interviewTime!==""&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(v.interviewTime))||!!v.interviewDate!==!!v.interviewTime||
     (v.stage==="interview_scheduled"&&!v.interviewDate)||typeof v.notes!=="string"||v.notes.length>2000)fail("invalid-argument","Check stage, interview date/time, follow-up date and notes.");
   changes={stage:v.stage,interviewDate:v.interviewDate,interviewTime:v.interviewTime,followUpDate:v.followUpDate,recommendation:v.recommendation,notes:v.notes.trim(),
    contactedAt:record.contactedAt||(["contacted","interview_scheduled","interview_completed"].includes(v.stage)?FieldValue.serverTimestamp():null),
    interviewCompletedAt:record.interviewCompletedAt||(v.stage==="interview_completed"?FieldValue.serverTimestamp():null)};action="case update";
  }else fail("invalid-argument","Unknown recruitment operation.");
  const revision=(record.revision||0)+1;
  tx.set(ref,{...changes,revision,updatedAt:FieldValue.serverTimestamp(),updatedBy:uid},{merge:true});
  // Preserve the previous workflow metadata instead of overwriting historical work on reassignment.
  tx.create(ref.collection("events").doc(),{action,actorUid:uid,actorName:fresh.name,previousAssignee:record.assigneeUid||"",previousStage:record.stage||"new",
    previousInterviewDate:record.interviewDate||"",previousInterviewTime:record.interviewTime||"",previousFollowUpDate:record.followUpDate||"",previousRecommendation:record.recommendation||"none",previousNotes:record.notes||"",
    assignee:changes.assigneeUid??record.assigneeUid??"",stage:changes.stage,revision,at:FieldValue.serverTimestamp()});
  return {success:true};
 });
}
module.exports={RECRUITMENT_OPERATIONS,handleRecruitment,verifiedHire,summarize,project};
