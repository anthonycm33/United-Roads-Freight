"use strict";
const {activeMember}=require("./departmentReports");
const EXEC=new Set(["admin","coo"]);
const TRUCKY_OPERATIONS=new Set(["truckyVerificationMine","truckyVerificationLink","truckyVerificationRoster"]);
const idOk=v=>typeof v==="string"&&/^\d{17}$/.test(v);
const uidOk=v=>typeof v==="string"&&v.length>0&&v.length<=128&&!v.includes("/");
const date=v=>{const d=v?.toDate?.()||(typeof v==="string"?new Date(v):null);return d instanceof Date&&Number.isFinite(+d)?d.toISOString():null;};
const clean=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
const REASONS={
 no_match:"No exact SteamID64 match in the Trucky company member list. Confirm your linked Steam account and VTC membership.",
 ambiguous_member:"Multiple or conflicting Trucky membership entries matched. Leadership should check the Trucky roster.",
 member_id_missing:"Trucky returned a matching Steam account without a usable member ID.",
 duplicate_driver:"More than one URF driver record uses this SteamID64. Leadership must resolve the duplicate.",
 waiting:"SteamID64 saved. Waiting for the next successful company sync.",
 pending:"The latest company sync could not verify your membership. Confirm your SteamID64 and Trucky membership."
};
function projectVerification(driver={},stats={},duplicates=false){
 const steamId=clean(driver.truckySteamId,40), linkedAt=date(driver.truckyLinkedAt);
 const lastAttempt=date(stats.verificationAttemptAt||stats.updatedAt);
 const sameId=!stats.verificationSteamId||stats.verificationSteamId===steamId;
 const current=!!lastAttempt&&sameId&&(!linkedAt||lastAttempt>=linkedAt);
 const lastVerifiedAt=date(stats.lastVerifiedAt||(stats.linkStatus==="verified"?stats.updatedAt:null));
 const result={state:"not_linked",reason:"No SteamID64 saved.",linkedAt,lastAttempt,currentAttemptAt:current?lastAttempt:null,lastVerifiedAt};
 if(!steamId)return result;
 if(!idOk(steamId))return {...result,state:"invalid_id",reason:"The saved SteamID64 is not a valid 17-digit value."};
 if(duplicates)return {...result,state:"duplicate_driver",reason:REASONS.duplicate_driver};
 if(!current)return {...result,state:"waiting",reason:REASONS.waiting};
 if(stats.linkStatus==="verified")return {...result,state:"verified",reason:"Verified against URF's Trucky membership list."};
 const code=Object.hasOwn(REASONS,stats.verificationReason)?stats.verificationReason:"pending";
 return {...result,state:code,reason:REASONS[code]};
}
const isMember=(d,uid)=>uidOk(uid)&&activeMember(d,uid);
const numeric=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:0;
function ownProjection(d,stats,duplicates){
 const result=projectVerification(d,stats,duplicates);
 const payload={...result,steamId:clean(d.truckySteamId,40)};
 if(result.state==="verified"){
   payload.stats={ats:{drivenDistance:numeric(stats.ats?.drivenDistance),jobs:numeric(stats.ats?.jobs),revenue:numeric(stats.ats?.revenue)},month:Number(stats.month)||null,year:Number(stats.year)||null,updatedAt:date(stats.updatedAt)};
 }
 return payload;
}
async function handleTruckyVerification(request,{db,FieldValue,HttpsError}){
 const fail=(code,message)=>{throw new HttpsError(code,message);};
 const uid=request.auth?.uid,input=request.data||{},op=input.operation;
 if(!uidOk(uid))fail("unauthenticated","Sign in to continue.");
 if(!TRUCKY_OPERATIONS.has(op))fail("invalid-argument","Unknown Trucky operation.");
 const drivers=db.collection("drivers"),stats=db.collection("driverTruckyStats");
 const ownQuery=drivers.where("authUid","==",uid).limit(2);
 const leader=db.collection("leadership").doc(uid);
 const stateRef=stats.doc(uid);
 if(op==="truckyVerificationRoster"){
   const [own,ls]=await Promise.all([ownQuery.get(),leader.get()]);
   if(own.docs.length!==1||!isMember(own.docs[0].data(),uid)||!ls.exists||!EXEC.has(ls.data().role))fail("permission-denied","CEO or COO access is required.");
   const [roster,allStats,company]=await Promise.all([drivers.get(),stats.get(),db.doc("publicCompanyStats/trucky").get()]);
   const counts=new Map(),uids=new Map();
   for(const s of roster.docs){const d=s.data(),id=d.truckySteamId;if(idOk(id))counts.set(id,(counts.get(id)||0)+1);if(uidOk(d.authUid))uids.set(d.authUid,(uids.get(d.authUid)||0)+1);}
   const statMap=new Map(allStats.docs.map(x=>[x.id,x.data()]));
   const rows=roster.docs.filter(s=>isMember(s.data(),s.data().authUid)).map(s=>{
     const d=s.data(),id=d.truckySteamId;
     const v=projectVerification(d,statMap.get(d.authUid),counts.get(id)>1);
     if(uids.get(d.authUid)>1){v.state="duplicate_driver";v.reason="Multiple URF profiles are linked to the same login. Leadership must resolve the duplicate.";}
     return {name:clean(d.name||d.displayName)||"URF member",employeeId:clean(d.employeeId||d.driverId,80),...v};
   }).sort((a,b)=>a.name.localeCompare(b.name));
   return {rows,companySyncAt:date(company.exists?company.data().updatedAt:null)};
 }
 if(op==="truckyVerificationLink"){
   const steamId=typeof input.steamId==="string"?input.steamId.trim():"";
   if(!idOk(steamId))fail("invalid-argument","Enter a valid 17-digit SteamID64.");
   await db.runTransaction(async tx=>{
     const [own,duplicate,prior]=await Promise.all([tx.get(ownQuery),tx.get(drivers.where("truckySteamId","==",steamId).limit(2)),tx.get(stateRef)]);
     if(own.docs.length!==1||!isMember(own.docs[0].data(),uid))fail("permission-denied","An approved, uniquely linked URF member is required.");
     const member=own.docs[0],d=member.data();
     if(duplicate.docs.some(s=>s.id!==member.id))fail("already-exists","That SteamID64 is already linked to another URF profile.");
     if(d.truckySteamId===steamId)return; // Do not invalidate an already verified account.
     const old=prior.exists?prior.data():{};
     tx.update(member.ref,{truckySteamId:steamId,truckyLinkStatus:"pending_verification",truckyLinkedAt:FieldValue.serverTimestamp()});
     // Existing ATS stats and historical data are retained; they are not shown as
     // verified for the newly linked account until the server matches it.
     tx.set(stateRef,{linkStatus:"pending_verification",verificationReason:"waiting",
       ...(old.linkStatus==="verified"&&old.updatedAt?{lastVerifiedAt:old.lastVerifiedAt||old.updatedAt}:{}),
       message:"SteamID64 saved. Waiting for the next successful company sync."},{merge:true});
   });
 }
 const own=await ownQuery.get();
 if(own.docs.length!==1||!isMember(own.docs[0].data(),uid))fail("permission-denied","An approved, uniquely linked URF member is required.");
 const d=own.docs[0].data();
 const [s,duplicates]=await Promise.all([stateRef.get(),idOk(d.truckySteamId)?drivers.where("truckySteamId","==",d.truckySteamId).limit(2).get():Promise.resolve({docs:[]})]);
 return ownProjection(d,s.exists?s.data():{},duplicates.docs.length>1);
}
module.exports={TRUCKY_OPERATIONS,handleTruckyVerification,projectVerification,idOk};
