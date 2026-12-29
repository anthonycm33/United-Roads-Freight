"use strict";
const {activeMember}=require("./departmentReports");
const ROLES=new Set(["admin","coo","hr","chro","cpro"]);
const MODERATION_REASONS=["Spam or duplicate","Harassment or abuse","Private information","Not based on URF experience","Other policy violation"];
const clean=(v,max)=>typeof v==="string"?v.trim().slice(0,max):"";
const memberName=d=>clean(d?.name||d?.displayName,100)||"URF Driver";
const timestamp=v=>v?.toMillis?.()||0;
const validRating=n=>Number.isInteger(n)&&n>=1&&n<=5;
const canModerate=d=>ROLES.has(d?.role)||(d?.role==="department_manager"&&d.department==="Public Relations");
function publicReview(d){
 if(d.status!=="Approved"||d.consent!==true||!validRating(d.rating)||typeof d.body!=="string"||!d.body.trim()||d.body.length>1000)return null;
 return {rating:d.rating,body:d.body,displayName:d.anonymous?"URF Driver":clean(d.publicName,100)||"URF Driver",publishedAt:timestamp(d.publishedAt)?new Date(timestamp(d.publishedAt)).toISOString():""};
}
function privateReview(snap){
 if(!snap.exists)return null;
 const d=snap.data();
 return {rating:d.rating,body:d.body,anonymous:!!d.anonymous,displayName:d.anonymous?"URF Driver":d.publicName,status:d.status,revision:d.revision,moderationReason:d.moderationReason||""};
}
// Public read exposes an allowlist only; do not return UIDs, IDs, notes, or unpublished content.
// A short cache reduces anonymous read amplification. Invalidate on any testimonial change.
let cache=null,cacheUntil=0,inflight=null,cacheGeneration=0;
function invalidate(){cacheGeneration++;cache=null;cacheUntil=0;inflight=null;}
async function getPublicTestimonials(db,now=Date.now()){
 if(cache&&now<cacheUntil)return cache;
 if(inflight)return inflight;
 const generation=cacheGeneration;
 const task=(async()=>{
   const approved=await db.collection("driverTestimonials").where("status","==","Approved").select("status","consent","rating","body","anonymous","publicName","publishedAt","uid","driverDocId").get();
   const candidates=approved.docs.map(s=>s.data()).filter(d=>publicReview(d)&&typeof d.driverDocId==="string"&&d.driverDocId&&!d.driverDocId.includes("/")&&typeof d.uid==="string"&&d.uid).sort((a,b)=>timestamp(b.publishedAt)-timestamp(a.publishedAt));
   const out=[];
   // Only currently linked active members remain eligible for public display.
   for(let i=0;i<candidates.length&&out.length<12;i+=12){
     const chunk=candidates.slice(i,i+12);
     const profiles=await Promise.all(chunk.map(d=>db.collection("drivers").doc(d.driverDocId).get()));
     for(let j=0;j<chunk.length&&out.length<12;j++){
       const profile=profiles[j],d=chunk[j];
       if(profile.exists&&activeMember(profile.data(),d.uid))out.push(publicReview(d));
     }
   }
   const result={reviews:out};
   if(generation===cacheGeneration){cache=result;cacheUntil=Date.now()+15000;}
   return result;
 })();
 inflight=task;
 try{return await task;}finally{if(inflight===task)inflight=null;}
}
async function handleTestimonials(request,{db,FieldValue,HttpsError}){
 const fail=(c,m)=>{throw new HttpsError(c,m);};
 const input=request.data||{},op=input.operation;
 if(op==="publicTestimonials")return getPublicTestimonials(db);
 const uid=request.auth?.uid;if(!uid)fail("unauthenticated","Sign in to continue.");
 const reviews=db.collection("driverTestimonials"),drivers=db.collection("drivers"),ownRef=reviews.doc(uid);
 const profileQuery=drivers.where("authUid","==",uid).limit(2),leaderRef=db.collection("leadership").doc(uid);
 const actor=async reader=>{
   const [p,l]=await Promise.all([reader(profileQuery),reader(leaderRef)]);
   if(p.docs.length!==1||!activeMember(p.docs[0].data(),uid))fail("permission-denied","An approved linked URF member account is required.");
   return {profile:p.docs[0],moderator:l.exists&&canModerate(l.data())};
 };
 if(op==="testimonialMine"){
   const a=await actor(r=>r.get());
   return {review:privateReview(await ownRef.get()),canModerate:a.moderator,profileName:memberName(a.profile.data())};
 }
 if(op==="testimonialList"){
   const a=await actor(r=>r.get());if(!a.moderator)fail("permission-denied","Authorized testimonial moderators only.");
   const [pending,approved]=await Promise.all([reviews.where("status","==","Pending").get(),reviews.where("status","==","Approved").get()]);
   const rows=[...pending.docs,...approved.docs].sort((a,b)=>timestamp(b.data().updatedAt)-timestamp(a.data().updatedAt));
   return {reviews:rows.map(s=>({id:s.id,...privateReview(s),memberName:clean(s.data().memberName,100),canModerate:s.id!==uid}))};
 }
 if(op==="testimonialSubmit"){
   if(!validRating(input.rating)||typeof input.body!=="string"||input.body.trim().length<10||input.body.trim().length>1000||typeof input.anonymous!=="boolean"||input.consent!==true||!Number.isInteger(input.revision)||input.revision<0)fail("invalid-argument","Choose 1–5 stars, enter a 10–1,000 character review, and consent to public display.");
   await db.runTransaction(async tx=>{
     const a=await actor(r=>tx.get(r)),old=await tx.get(ownRef);
     const previous=old.exists?old.data():null;
     if((previous?.revision||0)!==input.revision)fail("aborted","Your review changed. Refresh and try again.");
     if(previous&&previous.driverDocId!==a.profile.id)fail("failed-precondition","Your existing testimonial is linked to a different membership. Contact leadership.");
     const at=FieldValue.serverTimestamp(),display=memberName(a.profile.data());
     tx.set(ownRef,{uid,driverDocId:a.profile.id,memberName:display,publicName:input.anonymous?"URF Driver":display,rating:input.rating,body:input.body.trim(),anonymous:input.anonymous,consent:true,status:"Pending",revision:input.revision+1,createdAt:previous?.createdAt||at,updatedAt:at,publishedAt:null});
   });
   invalidate();return {success:true};
 }
 if(op==="testimonialWithdraw"){
   if(!Number.isInteger(input.revision)||input.revision<1)fail("invalid-argument","Refresh your review first.");
   await db.runTransaction(async tx=>{
     const old=await tx.get(ownRef);
     if(!old.exists||old.data().uid!==uid)fail("not-found","No testimonial found.");
     if(old.data().revision!==input.revision)fail("aborted","Your review changed. Refresh and try again.");
     if(old.data().status==="Withdrawn")fail("failed-precondition","Your review is already withdrawn.");
     tx.update(ownRef,{status:"Withdrawn",consent:false,revision:input.revision+1,updatedAt:FieldValue.serverTimestamp()});
   });
   invalidate();return {success:true};
 }
 if(op==="testimonialModerate"){
   if(typeof input.id!=="string"||!/^[A-Za-z0-9_-]{1,150}$/.test(input.id)||!["approve","reject","unpublish"].includes(input.action)||!Number.isInteger(input.revision)||input.revision<1)fail("invalid-argument","Select a valid testimonial and action.");
   if(input.id===uid)fail("permission-denied","Another moderator must review your own testimonial.");
   const approving=input.action==="approve";
   if(!approving&&!MODERATION_REASONS.includes(input.reason))fail("invalid-argument","Choose a policy reason; ratings alone are not a moderation reason.");
   await db.runTransaction(async tx=>{
     const a=await actor(r=>tx.get(r));if(!a.moderator)fail("permission-denied","Authorized testimonial moderators only.");
     const ref=reviews.doc(input.id),snap=await tx.get(ref);if(!snap.exists)fail("not-found","Testimonial not found.");
     const d=snap.data();
     if(d.revision!==input.revision)fail("aborted","This testimonial changed. Refresh and review it again.");
     if((input.action==="unpublish"&&d.status!=="Approved")||(input.action!=="unpublish"&&d.status!=="Pending"))fail("failed-precondition","The testimonial is not awaiting this action.");
     if(approving){
       const profile=await tx.get(drivers.doc(d.driverDocId));
       if(!profile.exists||!activeMember(profile.data(),d.uid)||d.uid!==input.id||!publicReview({...d,status:"Approved"}))fail("failed-precondition","Membership or public consent is no longer valid.");
       const unique=await tx.get(drivers.where("authUid","==",d.uid).limit(2));
       if(unique.docs.length!==1||unique.docs[0].id!==d.driverDocId)fail("failed-precondition","The member account linkage is ambiguous.");
     }
     const at=FieldValue.serverTimestamp();
     tx.update(ref,{status:approving?"Approved":"Rejected",revision:input.revision+1,reviewedBy:uid,reviewedAt:at,updatedAt:at,publishedAt:approving?at:null,moderationReason:approving?"":input.reason});
   });
   invalidate();return {success:true};
 }
 fail("invalid-argument","Unknown testimonial operation.");
}
module.exports={handleTestimonials,getPublicTestimonials,publicReview,canModerate,MODERATION_REASONS,invalidate};
