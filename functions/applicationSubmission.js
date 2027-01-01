"use strict";
const {prepareReferral}=require("./referrals");
async function handleApplication(request,{db,FieldValue,HttpsError}) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const uid = request.auth.uid;
  const operation = request.data?.operation==="referralApplication"?"submit":request.data?.operation;
  if (!["status", "submit"].includes(operation)) {
    throw new HttpsError("invalid-argument", "Unknown application operation.");
  }
  const applications = db.collection("applications");
  const ownQuery = applications.where("uid", "==", uid);
  const ref = applications.doc(uid);
  function summarize(snapshot) {
    if (snapshot.empty) return { status: "not_found" };
    const rows = snapshot.docs.map(d => d.data()).sort((a,b) =>
      (b.submittedAt?.toMillis?.() || 0) - (a.submittedAt?.toMillis?.() || 0));
    const status = String(rows[0].status || "").toLowerCase();
    return { status: ["pending","approved","rejected"].includes(status) ? status : "unknown" };
  }
  if (operation === "status") return summarize(await ownQuery.get());
  const input = request.data?.application;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpsError("invalid-argument", "Application answers are required.");
  }
  const email = request.auth.token.email;
  if (typeof email !== "string" || !email) {
    throw new HttpsError("failed-precondition", "An email login is required.");
  }
  const limits = {
    name:80, discord:60, atsExperience:100,
    game:100, previousVtc:100, previousVtcNames:1000, drivingExperience:1500,
    drivingPlatform:100, scheduledConvoys:100, convoyRules:100,
    singlePlayerInterest:100, realisticDriving:100, availableDays:100,
    availableTimes:150, companyEvents:100, mileagePolicy:100,
    reasonForJoining:1500, professionalism:1500, conflictHandling:1500,
    handbookAgreement:100, respectAgreement:100, heardAboutUs:200, additionalInfo:1500
  };
  const optional = new Set(["previousVtcNames","additionalInfo"]);
  const answers = {};
  for (const [field,max] of Object.entries(limits)) {
    const value = input[field];
    if (typeof value !== "string" || value.trim().length > max ||
        (!optional.has(field) && !value.trim())) {
      throw new HttpsError("invalid-argument", "Check the " + field + " answer.");
    }
    answers[field] = value.trim();
  }
  if (!["ATS","American Truck Simulator"].includes(answers.game)) throw new HttpsError("invalid-argument","URF applications are for American Truck Simulator only.");
  answers.game = "American Truck Simulator";
  if (!Number.isInteger(input.age) || input.age < 18 || input.age > 120) {
    throw new HttpsError("invalid-argument", "Applicants must be at least 18 years old.");
  }
  return db.runTransaction(async tx => {
    const existing = await tx.get(ownQuery);
    if (!existing.empty) return { ...summarize(existing), existing: true };
    const exact = await tx.get(ref);
    if (exact.exists) throw new HttpsError("failed-precondition", "Contact URF HR about this application.");
    const leadership = await tx.get(db.collection("leadership").doc(uid));
    const drivers = await tx.get(db.collection("drivers").where("authUid","==",uid).limit(1));
    if (leadership.exists || !drivers.empty) {
      throw new HttpsError("failed-precondition", "This account already has Driver Hub access.");
    }
    const referralCode=operation==="submit"&&typeof input.referralCode==="string"?input.referralCode.trim().toUpperCase():"";
    const referral=referralCode?await prepareReferral(tx,db,{uid,email,code:referralCode},(c,m)=>{throw new HttpsError(c,m);}):null;
    const submittedAt=FieldValue.serverTimestamp();
    tx.create(ref, { ...answers, age:input.age, uid, email, status:"pending", submittedAt,
      ...(referral?{referralCode}: {}) });
    if(referral){
      tx.create(referral.ref,{...referral.record,submittedAt});
      tx.create(referral.identity,{applicantUid:uid,createdAt:submittedAt});
    }
    return { status:"pending", existing:false };
  });
}
module.exports={handleApplication};
