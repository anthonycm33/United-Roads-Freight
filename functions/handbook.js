

// Private handbook files and acknowledgments are never written to GitHub or exposed
// through client Firestore reads. Only this callable uses the Admin SDK.
const handbookReportRoles = new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const handbookPublishRoles = new Set(["admin","coo"]);
const handbookLeaderRoles = new Set(["admin","coo","hr","chro","director_operations","operations_manager","cpro","department_manager","trainer"]);

async function handbookMember(uid, tx, db, HttpsError) {
  const get = ref => tx ? tx.get(ref) : ref.get();
  const [leadership, drivers] = await Promise.all([
    get(db.collection("leadership").doc(uid)),
    get(db.collection("drivers").where("authUid","==",uid))
  ]);
  // Same approved membership source as the hub: an HR-created driver record or
  // an assigned leadership record. Exclude explicitly departed driver records.
  const eligible = drivers.docs.some(d => handbookEligibleDriver(d.data()));
  const role = leadership.exists ? leadership.get("role") : "";
  const validLeader = handbookLeaderRoles.has(role);
  if ((!eligible && drivers.docs.length > 0) || (!eligible && !validLeader))
    throw new HttpsError("permission-denied","Approved URF membership is required.");
  return { role: validLeader ? role : "" };
}
function handbookEligibleDriver(d) {
  const status = String(d.status || d.driverStatus || "").trim().toLowerCase();
  return ["","active","inactive","on leave","probation","approved","training","orientation"].includes(status);
}
function handbookMeta(snap) {
  if (!snap.exists) return null;
  const d = snap.data();
  return { version:d.version, effectiveDate:d.effectiveDate, digest:d.digest, size:d.size };
}
function handbookAck(snap) {
  return snap.exists ? (snap.get("acknowledgedAt")?.toDate?.().toISOString() || null) : null;
}
function handbookVersion(value, HttpsError) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(?:\.(0|[1-9]\d{0,3}))?$/.test(value))
    throw new HttpsError("invalid-argument","Use a version such as 1.2 or 1.3.");
  return value;
}
function handbookCompare(a,b) {
  const aa=a.split(".").map(Number), bb=b.split(".").map(Number);
  for(let i=0;i<3;i++){const diff=(aa[i]||0)-(bb[i]||0);if(diff)return diff;}
  return 0;
}
async function handleHandbookOperation(request, {db, FieldValue, HttpsError}) {
  const handbookRoot = db.collection("companyHandbooks");
  const handbookCurrent = handbookRoot.doc("current");
  const handbookVersions = handbookRoot.doc("versions").collection("items");
  if(!request.auth) throw new HttpsError("unauthenticated","Sign in to continue.");
  const uid=request.auth.uid, data=request.data?.handbook || {}, op=data.operation;
  if(!["status","download","acknowledge","report","publish"].includes(op))
    throw new HttpsError("invalid-argument","Unknown handbook operation.");
  const member=await handbookMember(uid, null, db, HttpsError);
  const canReport=handbookReportRoles.has(member.role), canPublish=handbookPublishRoles.has(member.role);
  if(op==="publish"){
    if(!canPublish) throw new HttpsError("permission-denied","Executive access is required.");
    const version=handbookVersion(data.version,HttpsError), effectiveDate=data.effectiveDate;
    if(typeof effectiveDate!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) ||
        Number.isNaN(Date.parse(effectiveDate)) || new Date(effectiveDate).toISOString().slice(0,10)!==effectiveDate)
      throw new HttpsError("invalid-argument","Choose a valid effective date.");
    // 700 KiB cap keeps each immutable PDF below Firestore's document limit.
    if(typeof data.pdfBase64!=="string" || data.pdfBase64.length>Math.ceil(700*1024/3)*4)
      throw new HttpsError("invalid-argument","Choose a PDF under 700 KiB.");
    const pdf=Buffer.from(data.pdfBase64,"base64");
    if(pdf.length>700*1024 || pdf.length<8 || pdf.toString("base64")!==data.pdfBase64 ||
        pdf.subarray(0,5).toString()!=="%PDF-")
      throw new HttpsError("invalid-argument","Choose a valid PDF under 700 KiB.");
    const digest=require("node:crypto").createHash("sha256").update(pdf).digest("hex");
    const meta={version,effectiveDate,digest,size:pdf.length};
    await db.runTransaction(async tx=>{
      const actor=await handbookMember(uid,tx,db,HttpsError);
      if(!handbookPublishRoles.has(actor.role)) throw new HttpsError("permission-denied","Executive access is required.");
      const previous=await tx.get(handbookCurrent);
      const ref=handbookVersions.doc(version);
      const priorVersion=await tx.get(ref);
      if(priorVersion.exists || (previous.exists && handbookCompare(version,previous.get("version"))<=0))
        throw new HttpsError("already-exists","Choose a new, higher version number; published versions cannot be replaced.");
      tx.create(ref,{...meta,pdf,createdBy:uid,createdAt:FieldValue.serverTimestamp()});
      tx.set(handbookCurrent,{...meta,publishedBy:uid,publishedAt:FieldValue.serverTimestamp()});
    });
    return {published:true,...meta};
  }
  if(op==="report" && !canReport) throw new HttpsError("permission-denied","HR or executive access is required.");
  const current=handbookMeta(await handbookCurrent.get());
  if(op==="status"){
    const acknowledgedAt=current ? handbookAck(await handbookVersions.doc(current.version).collection("acknowledgments").doc(uid).get()) : null;
    return {current, acknowledgedAt, canReport, canPublish};
  }
  if(!current) throw new HttpsError("failed-precondition","No handbook has been published yet.");
  if(op==="report"){
    const [drivers, leaders, acknowledgments]=await Promise.all([
      db.collection("drivers").get(),db.collection("leadership").get(),
      handbookVersions.doc(current.version).collection("acknowledgments").get()
    ]);
    const roster=new Map();
    for(const doc of drivers.docs){
      const d=doc.data();
      if(typeof d.authUid==="string" && d.authUid && handbookEligibleDriver(d))
        roster.set(d.authUid,{name:d.name||d.displayName||"URF Driver",driverId:d.driverId||d.employeeId||""});
    }
    const linked = new Set(drivers.docs.map(doc => doc.data().authUid).filter(Boolean));
    for(const doc of leaders.docs){
      const d=doc.data();
      if(handbookLeaderRoles.has(d.role) && !linked.has(doc.id) && !roster.has(doc.id))roster.set(doc.id,{name:d.name||d.displayName||d.username||"Leadership member",driverId:""});
    }
    const dates=new Map(acknowledgments.docs.map(d=>[d.id,handbookAck(d)]));
    const members=[...roster].map(([id,entry])=>({...entry,acknowledgedAt:dates.get(id)||null}))
      .sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    return {version:current.version,members};
  }
  if(data.version!==current.version || data.digest!==current.digest)
    throw new HttpsError("failed-precondition","The handbook version changed. Refresh and review the current version.");
  const ref=handbookVersions.doc(current.version);
  if(op==="download"){
    const file=await ref.get();
    if(!file.exists || file.get("digest")!==current.digest) throw new HttpsError("failed-precondition","Handbook file is unavailable.");
    return {version:current.version,pdfBase64:Buffer.from(file.get("pdf")).toString("base64")};
  }
  if(data.accepted!==true) throw new HttpsError("invalid-argument","Confirm the acknowledgment.");
  const ackRef=ref.collection("acknowledgments").doc(uid);
  await db.runTransaction(async tx=>{
    await handbookMember(uid,tx,db,HttpsError);
    const latest=handbookMeta(await tx.get(handbookCurrent));
    if(!latest || latest.version!==data.version || latest.digest!==data.digest)
      throw new HttpsError("failed-precondition","The handbook version changed. Refresh and review it.");
    const ack=await tx.get(ackRef);
    // An acknowledgement is immutable and retries never change its timestamp.
    if(!ack.exists) tx.create(ackRef,{uid,version:latest.version,digest:latest.digest,acknowledgedAt:FieldValue.serverTimestamp()});
  });
  return {version:current.version,acknowledgedAt:handbookAck(await ackRef.get())};
}

module.exports = {handleHandbookOperation};
