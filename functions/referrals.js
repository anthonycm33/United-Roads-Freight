"use strict";
const {createHash}=require("node:crypto");
const {activeMember}=require("./departmentReports");
const REVIEW_ROLES=new Set(["admin","coo","hr","chro"]);
const CODE=/^URF-(?!0000)\d{4}$/;
const MILESTONES=[
 [1,"referral-first","First Recruitment Award"],[3,"referral-bronze","Bronze Recruiter"],
 [5,"referral-silver","Silver Recruiter"],[10,"referral-gold","Gold Recruiter"],
 [15,"referral-platinum","Platinum Recruiter"],[25,"referral-excellence","Recruitment Excellence Award"]
];
const digest=value=>createHash("sha256").update(value).digest("hex");
const clean=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
const name=d=>clean(d?.name||d?.displayName)||"URF member";
const ms=v=>v?.toMillis?.()||0;
const iso=v=>ms(v)?new Date(ms(v)).toISOString():"";
const currentActive=d=>["active","approved"].includes(clean(d?.status||d?.driverStatus).toLowerCase());
const monthET=date=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit"}).formatToParts(date).map(x=>[x.type,x.value]));return p.year+"-"+p.month;};
function memberCode(d){return CODE.test(d.employeeId||"")&&d.employeeId===d.driverId?d.employeeId:"";}
async function registeredCode(tx,db,docId,member){
 const code=memberCode(member);if(!code)return "";
 const ledger=await tx.get(db.collection("employeeIdRegistry").doc(code));
 return ledger.exists&&ledger.data().driverDocId===docId?code:"";
}
// Called inside the original application transaction, before any writes.
async function prepareReferral(tx,db,{uid,email,code},fail){
 if(typeof code!=="string"||!CODE.test(code))fail("invalid-argument","Enter a valid URF-0000 referral code or leave it blank.");
 const ledger=await tx.get(db.collection("employeeIdRegistry").doc(code));
 const docId=ledger.exists?ledger.data().driverDocId:"";
 if(typeof docId!=="string"||!docId||docId.includes("/"))fail("invalid-argument","Referral code is unavailable. Check it or leave it blank.");
 const member=await tx.get(db.collection("drivers").doc(docId));
 const d=member.exists?member.data():null;
 if(!d||!d.authUid||d.authUid===uid||!activeMember(d,d.authUid)||memberCode(d)!==code)fail("invalid-argument","Referral code is unavailable. Check it or leave it blank.");
 const owner=await tx.get(db.collection("drivers").where("authUid","==",d.authUid).limit(2));
 if(owner.docs.length!==1||owner.docs[0].id!==docId)fail("invalid-argument","Referral code is unavailable. Check it or leave it blank.");
 const ref=db.collection("driverReferrals").doc(uid);
 const identity=db.collection("referralApplicantKeys").doc(digest(email.trim().toLowerCase()));
 const [previous,key]=await Promise.all([tx.get(ref),tx.get(identity)]);
 if(previous.exists||key.exists)fail("failed-precondition","A referral has already been recorded for this applicant. Submit without a code or contact HR.");
 return {ref,identity,record:{applicantUid:uid,applicationId:uid,referrerUid:d.authUid,referrerDriverDocId:docId,referralCode:code,status:"Pending"}};
}
function referralStage(record,application,profiles,now){
 if(record.status==="Qualified")return {stage:"Qualified"};
 if(!application||application.referralCode!==record.referralCode||application.uid!==record.applicantUid)return {stage:"Application unavailable"};
 const status=String(application.status||"").toLowerCase();
 if(status==="rejected")return {stage:"Rejected"};
 if(status!=="approved")return {stage:"Application pending"};
 if(profiles.length!==1)return {stage:"Membership unavailable"};
 const d=profiles[0];
 if(d.authUid!==record.applicantUid||!currentActive(d))return {stage:"Not active"};
 const approved=ms(d.orientationApprovedAt),reviewed=ms(application.reviewedAt);
 if(d.orientationStatus!=="approved"||!approved||!reviewed||approved<reviewed)return {stage:"Orientation pending"};
 const eligibleAt=approved+30*86400000;
 if(now<eligibleAt)return {stage:"Retention period",eligibleAt:new Date(eligibleAt).toISOString()};
 return {stage:"Ready for HR verification",eligibleAt:new Date(eligibleAt).toISOString()};
}
function safeLeaderboard(rows,roster,now){
 const counts=new Map(),month=monthET(now);
 for(const r of rows){
   if(r.status!=="Qualified")continue;
   const member=roster.get(r.referrerDriverDocId);
   if(!member||member.authUid!==r.referrerUid||!activeMember(member,member.authUid))continue;
   const key=r.referrerDriverDocId,c=counts.get(key)||{name:name(member),lifetime:0,monthly:0};
   c.lifetime++;
   if(ms(r.qualifiedAt)&&monthET(new Date(ms(r.qualifiedAt)))===month)c.monthly++;
   counts.set(key,c);
 }
 return [...counts.values()].sort((a,b)=>b.monthly-a.monthly||b.lifetime-a.lifetime||a.name.localeCompare(b.name)).slice(0,50);
}
async function handleReferral(request,{db,FieldValue,HttpsError,now=new Date()}){
 const fail=(c,m)=>{throw new HttpsError(c,m);};
 const uid=request.auth?.uid;if(!uid)fail("unauthenticated","Sign in to continue.");
 const input=request.data||{},op=input.operation;
 const leadership=db.collection("leadership").doc(uid),drivers=db.collection("drivers"),refs=db.collection("driverReferrals");
 const ownQuery=drivers.where("authUid","==",uid).limit(2);
 const access=async reader=>{
   const [lead,own]=await Promise.all([reader(leadership),reader(ownQuery)]);
   if(own.docs.length!==1||!activeMember(own.docs[0].data(),uid))fail("permission-denied","Approved URF membership is required.");
   return {person:own.docs[0],review:REVIEW_ROLES.has(lead.exists?lead.data().role:""),role:lead.exists?lead.data().role:"",actorName:name(lead.exists?lead.data():own.docs[0].data())};
 };
 const state=async(reader,record)=>{
   if(record.status==="Qualified")return {stage:"Qualified"};
   const [app,profiles]=await Promise.all([
     reader(db.collection("applications").doc(record.applicationId)),
     reader(drivers.where("authUid","==",record.applicantUid).limit(2))
   ]);
   return {...referralStage(record,app.exists?app.data():null,profiles.docs.map(d=>d.data()),+now),applicantName:app.exists?name(app.data()):"Application unavailable"};
 };
 if(op==="referralDashboard"){
   const actor=await access(ref=>ref.get());
   const code=await registeredCode({get:ref=>ref.get()},db,actor.person.id,actor.person.data());
   const [mine,qualified,roster]=await Promise.all([
     refs.where("referrerUid","==",uid).get(),
     refs.where("status","==","Qualified").select("status","referrerUid","referrerDriverDocId","qualifiedAt").get(),
     drivers.select("authUid","status","driverStatus","name","displayName").get()
   ]);
   const owned=mine.docs.filter(x=>x.data().referrerDriverDocId===actor.person.id);
   const stages=await Promise.all(owned.map(x=>state(ref=>ref.get(),x.data())));
   const counts={referred:owned.length,qualified:0,pending:0,orientation:0,retention:0,ready:0,closed:0};
   for(const {stage} of stages){
     if(stage==="Qualified")counts.qualified++;
     else if(stage==="Application pending")counts.pending++;
     else if(stage==="Orientation pending")counts.orientation++;
     else if(stage==="Retention period")counts.retention++;
     else if(stage==="Ready for HR verification")counts.ready++;
     else counts.closed++;
   }
   return {code,counts,canReview:actor.review,leaderboard:safeLeaderboard(qualified.docs.map(d=>d.data()),new Map(roster.docs.map(d=>[d.id,d.data()])),now),month:monthET(now),milestones:MILESTONES.map(([threshold,,title])=>({threshold,title}))};
 }
 if(op==="referralReviewList"){
   const actor=await access(ref=>ref.get());if(!actor.review)fail("permission-denied","HR or executive access is required.");
   const pending=await refs.where("status","==","Pending").get();
   const rows=await Promise.all(pending.docs.map(async snap=>{
     const r=snap.data(),[s,referrer]=await Promise.all([state(ref=>ref.get(),r),drivers.doc(r.referrerDriverDocId).get()]);
     const d=referrer.exists?referrer.data():null;
     const eligibleReferrer=d&&d.authUid===r.referrerUid&&activeMember(d,d.authUid)&&memberCode(d)===r.referralCode;
     return {id:snap.id,applicant:s.applicantName,referrer:d?name(d):"Unavailable",code:r.referralCode,stage:s.stage,eligibleAt:s.eligibleAt||"",submittedAt:iso(r.submittedAt),canQualify:!!eligibleReferrer&&r.referrerUid!==uid&&r.applicantUid!==uid&&s.stage==="Ready for HR verification"};
   }));
   return {rows:rows.sort((a,b)=>Number(b.canQualify)-Number(a.canQualify)||String(b.submittedAt).localeCompare(a.submittedAt)).slice(0,250),total:rows.length,limit:250};
 }
 if(op==="referralQualify"){
   if(input.confirmed!==true||typeof input.id!=="string"||!/^[A-Za-z0-9_-]{1,150}$/.test(input.id))fail("invalid-argument","Confirm verified retention and select a referral.");
   await db.runTransaction(async tx=>{
     const actor=await access(ref=>tx.get(ref));if(!actor.review)fail("permission-denied","HR or executive access is required.");
     const ref=refs.doc(input.id),snap=await tx.get(ref);
     if(!snap.exists)fail("not-found","Referral not found.");
     const r=snap.data();
     if(r.status!=="Pending"||r.referrerUid===uid||r.applicantUid===uid)fail("failed-precondition","Another authorized HR or executive member must verify this referral; existing credit cannot be repeated.");
     const [stage,referrer,prior]=await Promise.all([
       state(ref=>tx.get(ref),r),tx.get(drivers.doc(r.referrerDriverDocId)),
       tx.get(refs.where("referrerDriverDocId","==",r.referrerDriverDocId))
     ]);
     if(stage.stage!=="Ready for HR verification")fail("failed-precondition","The applicant must complete orientation and remain active for at least 30 days.");
     if(!referrer.exists)fail("failed-precondition","Referrer is no longer registered.");
     const member=referrer.data(),code=await registeredCode(tx,db,referrer.id,member);
     if(!code||code!==r.referralCode||member.authUid!==r.referrerUid||!activeMember(member,r.referrerUid))fail("failed-precondition","The referrer is no longer eligible.");
     const owner=await tx.get(drivers.where("authUid","==",r.referrerUid).limit(2));
     if(owner.docs.length!==1||owner.docs[0].id!==referrer.id)fail("failed-precondition","Referrer account linkage is ambiguous.");
     const count=prior.docs.filter(d=>d.data().status==="Qualified"&&d.data().referrerUid===r.referrerUid).length+1;
     const achievements=await Promise.all(MILESTONES.filter(([threshold])=>count>=threshold).map(async ([threshold,awardCode,title])=>{
       const awardRef=db.collection("driverAwards").doc(digest(JSON.stringify([referrer.id,awardCode,""])));
       return {threshold,awardCode,title,awardRef,existing:await tx.get(awardRef)};
     }));
     const timestamp=FieldValue.serverTimestamp();
     tx.update(ref,{status:"Qualified",qualifiedAt:timestamp,qualifiedBy:uid,retentionConfirmed:true});
     for(const m of achievements){
       if(m.existing.exists)continue; // Never reissue an existing or revoked award.
       const reason=m.threshold+" HR-verified successful referral"+(m.threshold===1?"":"s")+".";
       tx.create(m.awardRef,{driverDocId:referrer.id,driverUid:r.referrerUid,driverName:name(member),driverNumber:code,awardCode:m.awardCode,title:m.title,category:"Recruitment",period:"",reason,status:"Issued",revision:1,issuedAt:timestamp,updatedAt:timestamp,events:[{action:"Issued by verified referrals",actorUid:uid,actorName:actor.actorName,at:now.toISOString(),note:reason}]});
     }
   });
   return {success:true};
 }
 fail("invalid-argument","Unknown referral operation.");
}
module.exports={prepareReferral,handleReferral,referralStage,safeLeaderboard,memberCode,monthET,MILESTONES};
