"use strict";
const { createHash } = require("node:crypto");
const { MILESTONES } = require("./referrals");
const AWARD_OPERATIONS = new Set(["awardsMine", "awardsList", "awardsSubmit", "awardsReview"]);
const REVIEW_ROLES = new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const CATALOG = Object.freeze([
  ["driver-month","Driver of the Month","Performance","Outstanding overall performance, professionalism and teamwork.",true],
  ["safety-excellence","Safety Excellence Award","Performance","Safe driving and compliance with company policies.",true],
  ["outstanding-service","Outstanding Service Award","Performance","Exceptional service beyond normal duties.",true],
  ["leadership-excellence","Leadership Excellence Award","Performance","Exceptional leadership and department management.",true],
  ["trainer-month","Trainer of the Month","Performance","Dedication to developing new drivers.",true],
  ["recruiter-month","Recruiter of the Month","Performance","Quality recruitment and member retention.",true],
  ...[[10000,"Bronze Mileage Award"],[25000,"Silver Mileage Award"],[50000,"Gold Mileage Award"],[100000,"Platinum Mileage Award"],[250000,"Diamond Mileage Award"],[500000,"Elite Mileage Award"],[1000000,"Million Mile Club"]].map(([n,title])=>["miles-"+n,title,"Mileage",n.toLocaleString("en-US")+" verified lifetime miles.",false]),
  ...[["30-days","30-Day Service Award"],["90-days","90-Day Service Award"],["6-months","6-Month Service Award"],["1-year","1-Year Service Award"],["2-years","2-Year Service Award"],["3-years","3-Year Service Award"],["5-years","5-Year Service Award"]].map(([id,title])=>["service-"+id,title,"Service","Verified continuous company membership for "+id.replaceAll("-"," ")+".",false]),
  ...MILESTONES.map(([n,code,title])=>[code,title,"Recruitment",n+" HR-verified successful referrals.",false]),
  ["founding-member","Founding Member Award","Service","Verified founding member of United Roads Freight.",false]
].map(([code,title,category,criteria,repeatable])=>Object.freeze({code,title,category,criteria,repeatable})));
const BY_CODE = new Map(CATALOG.map(a=>[a.code,a]));
const clean = (v,max) => typeof v === "string" ? v.trim().slice(0,max) : "";
const name = d => clean(d?.name || d?.displayName,120) || "URF member";
const driverNumber = d => clean(String(d?.driverId || d?.employeeId || ""),80);
const iso = ts => ts && typeof ts.toDate === "function" ? ts.toDate().toISOString() : null;
function publicRecord(d, manager) {
  const a=d.data(), award=BY_CODE.get(a.awardCode);
  const base={id:d.id,awardCode:a.awardCode,title:award?.title || a.title || "Company award",category:award?.category || a.category,period:a.period || "",reason:a.reason || "",issuedAt:iso(a.issuedAt)};
  return manager ? {...base,driverDocId:a.driverDocId,driverName:a.driverName,driverNumber:a.driverNumber,status:a.status,revision:a.revision,updatedAt:iso(a.updatedAt),events:(a.events || []).map(e=>({action:e.action,actorName:e.actorName,at:e.at,note:e.note}))} : base;
}
async function handleAwardsOperation(request,{db,FieldValue,HttpsError}) {
  const input=request.data || {}, op=input.operation;
  const fail=(code,msg)=>{throw new HttpsError(code,msg);};
  const required=(v,label,max)=>{if(typeof v!=="string" || !v.trim() || v.trim().length>max)fail("invalid-argument",label+" is required (maximum "+max+" characters).");return v.trim();};
  const optional=(v,label,max)=>{if(v==null || v==="")return "";return required(v,label,max);};
  if(!request.auth?.uid)fail("unauthenticated","Sign in to continue.");
  const uid=request.auth.uid;
  const awards=db.collection("driverAwards"), members=db.collection("drivers"), actorRef=db.collection("leadership").doc(uid);
  const roleOf=s=>s.exists ? clean(s.data().role,100):"";
  if(op==="awardsMine"){
    const own=await members.where("authUid","==",uid).get();
    const ownIds=new Set(own.docs.map(d=>d.id));
    const found=await awards.where("driverUid","==",uid).get();
    return {catalog:CATALOG,awards:found.docs.filter(d=>d.data().status==="Issued" && ownIds.has(d.data().driverDocId)).map(d=>publicRecord(d,false)).sort((a,b)=>String(b.issuedAt).localeCompare(String(a.issuedAt)))};
  }
  const initial=await actorRef.get(), role=roleOf(initial);
  if(!role)fail("permission-denied","Leadership access is required.");
  if(op==="awardsList"){
    const filter=optional(input.driverDocId,"Member",150);
    if(filter.includes("/"))fail("invalid-argument","Invalid member.");
    const [driverSnap,awardSnap]=await Promise.all([members.get(),filter ? awards.where("driverDocId","==",filter).get() : awards.orderBy("updatedAt","desc").limit(250).get()]);
    return {catalog:CATALOG,canReview:REVIEW_ROLES.has(role),drivers:driverSnap.docs.filter(d=>typeof d.data().authUid==="string" && d.data().authUid).map(d=>({docId:d.id,name:name(d.data()),driverNumber:driverNumber(d.data())})).sort((a,b)=>a.name.localeCompare(b.name)),awards:awardSnap.docs.map(d=>publicRecord(d,true)).sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt))),recentOnly:!filter};
  }
  if(op==="awardsSubmit"){
    const driverDocId=required(input.driverDocId,"Member",150);
    if(driverDocId.includes("/"))fail("invalid-argument","Invalid member.");
    const award=BY_CODE.get(input.awardCode);
    if(!award)fail("invalid-argument","Choose a valid award.");
    if(award.code.startsWith("referral-"))fail("failed-precondition","Recruitment milestone awards are issued only through verified referrals.");
    const reason=required(input.reason,"Reason and evidence",500);
    const mode=input.mode;
    if(!["nominate","issue"].includes(mode))fail("invalid-argument","Choose a nomination or direct award.");
    if(mode==="issue" && !REVIEW_ROLES.has(role))fail("permission-denied","Only authorized award reviewers can issue awards.");
    const period=award.repeatable ? required(input.period,"Recognition month",7) : "";
    if(award.repeatable && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || period>"9999-12"))fail("invalid-argument","Choose a valid recognition month.");
    const key=createHash("sha256").update(JSON.stringify([driverDocId,award.code,period])).digest("hex");
    const ref=awards.doc(key);
    await db.runTransaction(async tx=>{
      const actor=await tx.get(actorRef), freshRole=roleOf(actor);
      if(!freshRole || (mode==="issue" && !REVIEW_ROLES.has(freshRole)))fail("permission-denied","Your award permissions changed.");
      const driver=await tx.get(members.doc(driverDocId)), existing=await tx.get(ref);
      const member=driver.exists ? driver.data():null;
      if(!member || typeof member.authUid!=="string" || !member.authUid)fail("not-found","Choose a current linked Driver Hub member.");
      if(member.authUid===uid)fail("permission-denied","Another leader must nominate or issue your own award.");
      const prev=existing.exists ? existing.data():null;
      if(prev && ["Pending","Issued"].includes(prev.status))fail("already-exists","This member already has this award or an active nomination for that period.");
      const events=prev?.events || [];
      if(events.length>=50)fail("failed-precondition","Award history limit reached. Contact URF administration.");
      const status=mode==="issue"?"Issued":"Pending";
      const now=FieldValue.serverTimestamp();
      tx.set(ref,{driverDocId,driverUid:member.authUid,driverName:name(member),driverNumber:driverNumber(member),awardCode:award.code,title:award.title,category:award.category,period,reason,status,revision:(prev?.revision || 0)+1,issuedAt:mode==="issue"?now:null,updatedAt:now,events:[...events,{action:mode==="issue"?"Issued directly":"Nominated",actorUid:uid,actorName:name(actor.data()),at:new Date().toISOString(),note:reason}]});
    });
    return {success:true,message:mode==="issue"?"Award issued.":"Nomination submitted for review."};
  }
  if(op==="awardsReview"){
    if(!REVIEW_ROLES.has(role))fail("permission-denied","Only authorized award reviewers can approve, deny or revoke awards.");
    const id=required(input.id,"Award record",64);
    if(!/^[a-f0-9]{64}$/.test(id))fail("invalid-argument","Invalid award record.");
    const action=input.action;
    if(!["approve","deny","revoke"].includes(action))fail("invalid-argument","Invalid review action.");
    const note=action==="approve"?optional(input.note,"Review note",500):required(input.note,"Reason",500);
    if(!Number.isInteger(input.revision)||input.revision<1)fail("invalid-argument","Refresh the list before reviewing.");
    await db.runTransaction(async tx=>{
      const actor=await tx.get(actorRef);
      if(!REVIEW_ROLES.has(roleOf(actor)))fail("permission-denied","Your award permissions changed.");
      const ref=awards.doc(id), record=await tx.get(ref);
      if(!record.exists)fail("not-found","Award record not found.");
      const current=record.data();
      if(current.revision!==input.revision)fail("aborted","Another leader changed this award. Refresh and try again.");
      if(current.driverUid===uid)fail("permission-denied","Another leader must review your own award.");
      if((action==="revoke" && current.status!=="Issued") || (action!=="revoke" && current.status!=="Pending"))fail("failed-precondition","This award is not in the required status.");
      const events=current.events || [];
      if(events.length>=50)fail("failed-precondition","Award history limit reached. Contact URF administration.");
      if(action==="approve"){
        const member=await tx.get(members.doc(current.driverDocId));
        if(!member.exists || member.data().authUid!==current.driverUid)fail("failed-precondition","The member account is no longer linked. Deny this nomination and submit a new one if appropriate.");
      }
      const now=FieldValue.serverTimestamp();
      tx.set(ref,{...current,status:action==="approve"?"Issued":action==="deny"?"Denied":"Revoked",revision:current.revision+1,issuedAt:action==="approve"?now:current.issuedAt,updatedAt:now,events:[...events,{action:action==="approve"?"Approved":action==="deny"?"Denied":"Revoked",actorUid:uid,actorName:name(actor.data()),at:new Date().toISOString(),note}]});
    });
    return {success:true,message:action==="approve"?"Award approved and issued.":action==="deny"?"Nomination denied.":"Award revoked; history retained."};
  }
  fail("invalid-argument","Unknown awards operation.");
}
module.exports={AWARD_OPERATIONS,handleAwardsOperation,CATALOG};
