const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const logger = require("firebase-functions/logger");

initializeApp();
const db = getFirestore();

const ALLOWED_ROLES = new Set([
  "admin",
  "coo",
  "hr",
  "chro",
  "director_operations",
  "operations_manager",
  "cpro",
  "department_manager",
  "trainer"
]);

const ALLOWED_DEPARTMENTS = new Set([
  "Operations",
  "Training",
  "Human Resources",
  "Fleet Management",
  "Safety & Compliance",
  "Recruitment",
  "Public Relations"
]);

function cleanString(value, field, max = 100) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new HttpsError("invalid-argument", field + " is required and must be " + max + " characters or fewer.");
  }
  return value.trim();
}

async function requireExecutive(request) {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Sign in to continue.");
  }
  const callerRef = db.collection("leadership").doc(request.auth.uid);
  const callerSnap = await callerRef.get();
  const role = callerSnap.exists ? callerSnap.get("role") : null;
  if (!["admin", "coo"].includes(role)) {
    throw new HttpsError("permission-denied", "Only the CEO and COO can manage leadership permissions.");
  }
  return { uid: request.auth.uid, role };
}


async function requireHROrExecutive(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const snap = await db.collection("leadership").doc(request.auth.uid).get();
  const role = snap.exists ? snap.get("role") : null;
  if (!["admin", "coo", "hr", "chro", "director_operations", "operations_manager"].includes(role)) {
    throw new HttpsError("permission-denied", "HR or executive access is required.");
  }
  return { uid: request.auth.uid, role };
}

async function audit(actor, action, targetUid, details = {}) {
  await db.collection("leadershipAudit").add({
    actorUid: actor.uid,
    actorRole: actor.role,
    action,
    targetUid,
    details,
    createdAt: FieldValue.serverTimestamp()
  });
}

exports.manageLeadership = onCall({
  region: "us-central1",
  invoker: "public",
  serviceAccount: "urf-leadership-runtime@united-roads-freight.iam.gserviceaccount.com"
}, async (request) => {
  try {
  const data = request.data || {};
  const operation = data.operation;
  if (operation === "findTrainerCandidates") {
    const actor = await requireHROrExecutive(request);
    const term = cleanString(data.term, "Search term", 80).toLowerCase();
    const snap = await db.collection("drivers").get();
    const drivers = [];
    for (const doc of snap.docs) {
      const d = doc.data(), uid = d.authUid;
      if (!uid) continue;
      const current = await db.collection("leadership").doc(uid).get();
      const currentRole = current.exists ? current.get("role") : "";
      if (current.exists && currentRole !== "trainer") continue;
      const haystack = [d.name,d.displayName,d.email,d.driverId,d.employeeId].filter(Boolean).join(" ").toLowerCase();
      if (haystack.includes(term)) drivers.push({uid,name:d.name||d.displayName||"URF Driver",email:d.email||"",driverId:d.driverId||d.employeeId||""});
      if (drivers.length >= 25) break;
    }
    return { drivers };
  }
  if (operation === "appointTrainer") {
    const actor = await requireHROrExecutive(request);
    const uid = cleanString(data.uid, "Driver UID", 128);
    const driverSnap = await db.collection("drivers").where("authUid", "==", uid).limit(1).get();
    if (driverSnap.empty) throw new HttpsError("not-found", "Select an existing approved Driver Hub member.");
    const ref = db.collection("leadership").doc(uid);
    const existing = await ref.get();
    if (existing.exists && existing.get("role") !== "trainer") {
      throw new HttpsError("failed-precondition", "This member already has another leadership role. Update it through Executive Administration instead.");
    }
    const driver = driverSnap.docs[0].data();
    await ref.set({
      role:"trainer", department:"Training", title:"Trainer",
      name:driver.name||driver.displayName||"", email:driver.email||"",
      updatedAt:FieldValue.serverTimestamp(), updatedBy:actor.uid,
      ...(existing.exists ? {} : {createdAt:FieldValue.serverTimestamp()})
    }, {merge:true});
    await audit(actor, existing.exists ? "updated" : "appointed", uid, {role:"trainer",department:"Training"});
    return {success:true,message:"Trainer access granted. They are now available in the trainer list."};
  }
  const actor = await requireExecutive(request);

  if (operation === "list") {
    const [leadershipSnap, auditSnap, driversSnap] = await Promise.all([
      db.collection("leadership").get(),
      db.collection("leadershipAudit").orderBy("createdAt", "desc").limit(30).get(),
      db.collection("drivers").get()
    ]);
    const driverByUid = new Map();
    driversSnap.docs.forEach(driverDoc => {
      const driver = driverDoc.data();
      if (driver.authUid) driverByUid.set(driver.authUid, driver);
    });
    const members = leadershipSnap.docs.map(doc => {
      const driver = driverByUid.get(doc.id) || {};
      return {
        uid: doc.id,
        role: doc.get("role") || "",
        department: doc.get("department") || driver.department || driver.division || "",
        title: doc.get("title") || "",
        name: doc.get("name") || doc.get("displayName") || driver.name || driver.displayName || "",
        email: doc.get("email") || driver.email || ""
      };
    });
    const history = auditSnap.docs.map(doc => {
      const item = doc.data();
      return {
        actorUid: item.actorUid || "",
        actorRole: item.actorRole || "",
        action: item.action || "",
        targetUid: item.targetUid || "",
        details: item.details || {},
        createdAt: item.createdAt && item.createdAt.toDate ? item.createdAt.toDate().toISOString() : null
      };
    });
    return { members, history };
  }

  if (operation === "searchDrivers") {
    const term = cleanString(data.term, "Search term", 80).toLowerCase();
    const snap = await db.collection("drivers").get();
    const matches = [];
    for (const doc of snap.docs) {
      const driver = doc.data();
      const uid = driver.authUid;
      if (typeof uid !== "string" || !uid) continue;
      const haystack = [
        driver.name, driver.displayName, driver.email, driver.driverId, driver.employeeId
      ].filter(Boolean).join(" ").toLowerCase();
      if (haystack.includes(term)) {
        matches.push({
          uid,
          name: driver.name || driver.displayName || "URF Driver",
          email: driver.email || "",
          driverId: driver.driverId || driver.employeeId || "",
          department: driver.department || driver.division || ""
        });
      }
      if (matches.length >= 25) break;
    }
    return { drivers: matches };
  }

  if (operation === "set") {
    const uid = cleanString(data.uid, "Driver UID", 128);
    const role = cleanString(data.role, "Leadership role", 40);
    if (!ALLOWED_ROLES.has(role)) {
      throw new HttpsError("invalid-argument", "That leadership role is not supported.");
    }

    const driverSnap = await db.collection("drivers").where("authUid", "==", uid).limit(1).get();
    if (driverSnap.empty) {
      throw new HttpsError("not-found", "Select an existing URF driver with an approved Driver Hub account.");
    }

    const currentRef = db.collection("leadership").doc(uid);
    const currentSnap = await currentRef.get();
    const currentRole = currentSnap.exists ? currentSnap.get("role") : null;

    if (uid === actor.uid && currentRole !== role) {
      throw new HttpsError("failed-precondition", "You cannot change your own CEO/COO access here.");
    }

    const department = data.department == null || !String(data.department).trim()
      ? (role === "cpro" ? "Public Relations" : "")
      : String(data.department).trim();
    const title = data.title == null ? "" : String(data.title).trim();
    if (department && !ALLOWED_DEPARTMENTS.has(department)) {
      throw new HttpsError("invalid-argument", "Choose a valid company department.");
    }
    if (["department_manager", "trainer"].includes(role) && !department) {
      throw new HttpsError("invalid-argument", "A department is required for this role.");
    }
    if (role === "trainer" && department !== "Training") {
      throw new HttpsError("invalid-argument", "Trainer access must be assigned to the Training department.");
    }
    if (title.length > 100) {
      throw new HttpsError("invalid-argument", "Position title is too long.");
    }

    const driver = driverSnap.docs[0].data();
    const leadershipRecord = {
      role,
      department: department || "",
      title: title || "",
      name: driver.name || driver.displayName || "",
      email: driver.email || "",
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid
    };
    if (!currentSnap.exists) leadershipRecord.createdAt = FieldValue.serverTimestamp();

    await currentRef.set(leadershipRecord, { merge: true });
    await audit(actor, currentSnap.exists ? "updated" : "appointed", uid, {
      role, department: department || "", title: title || ""
    });
    return { success: true, message: "Leadership permissions saved." };
  }

  if (operation === "remove") {
    const uid = cleanString(data.uid, "Driver UID", 128);
    if (uid === actor.uid) {
      throw new HttpsError("failed-precondition", "You cannot remove your own CEO/COO access.");
    }
    const targetRef = db.collection("leadership").doc(uid);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      throw new HttpsError("not-found", "That leadership record no longer exists.");
    }
    const targetRole = targetSnap.get("role");
    if (["admin", "coo"].includes(targetRole)) {
      const executives = await db.collection("leadership").where("role", "in", ["admin", "coo"]).get();
      if (executives.size <= 1) {
        throw new HttpsError("failed-precondition", "At least one CEO/COO account must remain.");
      }
    }
    await targetRef.delete();
    await audit(actor, "removed", uid, { previousRole: targetRole || "" });
    return { success: true, message: "Leadership access removed. The driver's account and driver record were not deleted." };
  }

  throw new HttpsError("invalid-argument", "Unknown leadership management operation.");
  } catch (error) {
    logger.error("manageLeadership failed", {
      code: error && error.code ? error.code : "unknown",
      message: error && error.message ? error.message : String(error),
      stack: error && error.stack ? error.stack : ""
    });
    if (error instanceof HttpsError) throw error;
    throw new HttpsError(
      "internal",
      "Leadership service failed: " + (error && error.message ? error.message : "Unknown server error.")
    );
  }
});

 
// Allows an authenticated URF driver to submit only their own SteamID64.
// Trucky membership is verified separately by the server-side sync.
exports.linkTruckySteamId = onCall({
  region: "us-central1",
  invoker: "public"
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to link your Trucky account.");
  const steamId = cleanString(request.data?.steamId, "SteamID64", 17);
  if (steamId.length !== 17 || ![...steamId].every((character) => character >= "0" && character <= "9")) {
    throw new HttpsError("invalid-argument", "Enter a valid 17-digit SteamID64.");
  }
  const driverSnap = await db.collection("drivers")
    .where("authUid", "==", request.auth.uid).limit(1).get();
  if (driverSnap.empty) {
    throw new HttpsError("permission-denied", "An approved URF driver profile is required.");
  }
  const duplicateSnap = await db.collection("drivers")
    .where("truckySteamId", "==", steamId).limit(2).get();
  if (duplicateSnap.docs.some(doc => doc.get("authUid") !== request.auth.uid)) {
    throw new HttpsError("already-exists", "That SteamID64 is already linked to another URF driver.");
  }
  await driverSnap.docs[0].ref.update({
    truckySteamId: steamId,
    truckyLinkStatus: "pending_verification",
    truckyLinkedAt: FieldValue.serverTimestamp()
  });
  return { success: true, message: "SteamID64 saved. Your Trucky membership is awaiting verification." };
});
 
// Permanently removes a driver's URF account and associated operational records.
// Authorization is checked server-side; the browser cannot choose collections to delete.
exports.deleteDriverAccount = onCall({
  region: "us-central1",
  invoker: "public",
  serviceAccount: "urf-leadership-runtime@united-roads-freight.iam.gserviceaccount.com"
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const actorSnap = await db.collection("leadership").doc(request.auth.uid).get();
  const actorRole = actorSnap.exists ? actorSnap.get("role") : "";
  const allowed = ["admin", "coo", "chro", "hr", "director_operations", "operations_manager"];
  if (!allowed.includes(actorRole)) {
    throw new HttpsError("permission-denied", "You are not authorized to permanently delete driver accounts.");
  }

  const uid = cleanString(request.data?.uid, "Driver account UID", 128);
  if (uid === request.auth.uid) {
    throw new HttpsError("failed-precondition", "You cannot delete your own account.");
  }

  const driversSnap = await db.collection("drivers").get();
  const driverDocs = driversSnap.docs.filter(doc => {
    const data = doc.data();
    return doc.id === uid || data.authUid === uid;
  });
  if (!driverDocs.length) {
    throw new HttpsError("not-found", "No driver record is linked to that account.");
  }
  if (driverDocs.some(doc => doc.get("authUid") !== uid)) {
    throw new HttpsError("failed-precondition", "This driver record is not linked to a verified Firebase Auth UID. Link the correct account before deleting it; no records were deleted.");
  }
  const targetDriverIds = new Set(driverDocs.map(doc => doc.id));
  const targetEmail = driverDocs.map(doc => String(doc.get("email") || "").toLowerCase()).find(Boolean) || "";
  const targetLeadership = await db.collection("leadership").doc(uid).get();
  const targetRole = targetLeadership.exists ? targetLeadership.get("role") : "";
  if (["admin", "coo"].includes(targetRole)) {
    throw new HttpsError("failed-precondition", "CEO and COO accounts cannot be deleted through Driver Management.");
  }

  // Revoke sign-in first. If later cleanup is interrupted, an authorized manager can retry.
  try {
    await getAuth().deleteUser(uid);
  } catch (error) {
    if (error.code !== "auth/user-not-found") {
      logger.error("Driver Auth deletion failed", {
        code: error.code || "unknown",
        message: error.message || "No error message supplied",
        errorInfo: error.errorInfo || null
      });
      throw new HttpsError("internal", "Firebase could not disable the driver's login. No Firestore records were deleted.");
    }
  }

  const cleanup = [
    { name: "drivers", fields: ["authUid"], matchDocId: true },
    { name: "driverTruckyStats", fields: ["uid", "authUid", "driverUid"], matchDocId: true, matchDriverDocId: true },
    { name: "applications", fields: ["uid", "authUid", "applicantUid"], matchEmail: true },
    { name: "leaveRequests", fields: ["uid", "authUid"] },
    { name: "promotionRequests", fields: ["uid", "authUid"] },
    { name: "trainingRecords", fields: ["driverUid", "uid", "authUid"] },
    { name: "incidentReports", fields: ["driverUid", "reporterUid", "uid", "authUid"], matchDriverDocId: true },
    { name: "disciplinaryRecords", fields: ["driverUid", "uid", "authUid"], matchDriverDocId: true },
    { name: "leadership", fields: [], matchDocId: true },
  ];

  const refsToDelete = new Map();
  const deletedCounts = {};
  for (const spec of cleanup) {
    const snap = await db.collection(spec.name).get();
    for (const doc of snap.docs) {
      const data = doc.data();
      const matchesField = spec.fields.some(field => data[field] === uid);
      const matchesDocId = !!spec.matchDocId && doc.id === uid;
      const matchesDriverDocId = !!spec.matchDriverDocId && targetDriverIds.has(data.driverDocId);
      const matchesEmail = !!spec.matchEmail && !!targetEmail && String(data.email || "").toLowerCase() === targetEmail;
      if (matchesField || matchesDocId || matchesDriverDocId || matchesEmail) {
        refsToDelete.set(spec.name + "/" + doc.id, { ref: doc.ref, collection: spec.name });
      }
    }
  }

  // Preserve company audit continuity while anonymizing actions performed by the deleted account.
  const leadershipAuditSnap = await db.collection("leadershipAudit").get();
  for (const auditDoc of leadershipAuditSnap.docs) {
    const auditData = auditDoc.data();
    if (auditData.targetUid === uid) {
      refsToDelete.set("leadershipAudit/" + auditDoc.id, { ref: auditDoc.ref, collection: "leadershipAudit" });
    } else if (auditData.actorUid === uid) {
      await auditDoc.ref.update({
        actorUid: "deleted-account",
        actorRole: "former-member",
        details: { anonymized: true }
      });
    }
  }

  const refs = [...refsToDelete.values()];
  for (let offset = 0; offset < refs.length; offset += 450) {
    const batch = db.batch();
    refs.slice(offset, offset + 450).forEach(item => {
      batch.delete(item.ref);
      deletedCounts[item.collection] = (deletedCounts[item.collection] || 0) + 1;
    });
    await batch.commit();
  }

  // Preserve company announcements while removing references to the deleted account.
  const announcementsSnap = await db.collection("companyAnnouncements").get();
  for (const announcementDoc of announcementsSnap.docs) {
    const announcement = announcementDoc.data();
    const updates = {};
    if (announcement.createdBy === uid) updates.createdBy = "deleted-account";
    if (announcement.updatedBy === uid) updates.updatedBy = "deleted-account";
    if (Object.keys(updates).length) await announcementDoc.ref.update(updates);
  }

  // Anonymous audit: no target UID, name, email, driver ID, or actor UID is retained.
  await db.collection("accountDeletionAudit").add({
    action: "driver_account_permanently_deleted",
    performedByRole: actorRole,
    deletedRecordCounts: deletedCounts,
    createdAt: FieldValue.serverTimestamp()
  });

  logger.info("URF driver account permanently deleted", {
    performedByRole: actorRole,
    deletedRecordCounts: deletedCounts
  });
  return {
    success: true,
    message: "The driver's Firebase login and associated URF records were permanently deleted.",
    deletedRecordCounts: deletedCounts
  };
});



// Applicant endpoint: uses only the authenticated UID, never returns private
// HR data, and cannot overwrite an existing application (including legacy IDs).
exports.driverApplication = onCall({
  region: "us-central1",
  invoker: "public",
  serviceAccount: "urf-leadership-runtime@united-roads-freight.iam.gserviceaccount.com"
}, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in to continue.");
  const uid = request.auth.uid;
  const operation = request.data?.operation;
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
    name:80, discord:60, atsExperience:100, etsExperience:100,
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
    tx.create(ref, { ...answers, age:input.age, uid, email, status:"pending",
      submittedAt:FieldValue.serverTimestamp() });
    return { status:"pending", existing:false };
  });
});


// The webhook is stored in Firebase Secret Manager, never in the website or Git.
// Firestore creates this event only after the application is saved successfully.
// Existing applications, review edits and duplicate form submissions do not trigger it.
const hrApplicationsWebhook = defineSecret("URF_HR_APPLICATION_WEBHOOK");
exports.notifyNewDriverApplication = onDocumentCreated({
  document: "applications/{applicationId}",
  region: "us-central1",
  secrets: [hrApplicationsWebhook],
  retry: true,
  timeoutSeconds: 30
}, async event => {
  if (!event.data || event.data.get("status") !== "pending") return;
  let url;
  try {
    url = new URL(hrApplicationsWebhook.value().trim());
    if (url.protocol !== "https:" || url.hostname !== "discord.com" ||
        url.username || url.password || url.port ||
        !/^\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
        url.search || url.hash) throw new Error("Invalid webhook");
  } catch (_) {
    logger.error("HR application notification webhook configuration is invalid.");
    return;
  }
  // No name, email, account UID, answers, or HR notes are sent to Discord.
  const payload = {
    username: "URF Recruitment",
    allowed_mentions: { parse: [] },
    embeds: [{
      title: "New Driver Application",
      description: "A new United Roads Freight driver application has been submitted and is awaiting HR review.",
      color: 0x1764b4,
      fields: [{ name: "Status", value: "Pending HR Review" }],
      url: "https://anthonycm33.github.io/United-Roads-Freight/driver-hub.html",
      footer: { text: "URF Driver Hub · Open the Applications tab to review" }
    }]
  };
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
  } catch (_) {
    // Do not log the exception: it could contain the webhook credential.
    throw new Error("Discord application notification network request failed.");
  }
  if (response.ok) {
    logger.info("HR application notification delivered.");
    return;
  }
  if (response.status === 429 || response.status >= 500) {
    throw new Error("Discord application notification temporarily unavailable (HTTP " + response.status + ").");
  }
  logger.error("HR application notification rejected by Discord.", { status: response.status });
});


// Private handbook files and acknowledgments are never written to GitHub or exposed
// through client Firestore reads. Only this callable uses the Admin SDK.
const handbookRoot = db.collection("companyHandbooks");
const handbookCurrent = handbookRoot.doc("current");
const handbookVersions = handbookRoot.doc("versions").collection("items");
const handbookReportRoles = new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const handbookPublishRoles = new Set(["admin","coo"]);

async function handbookMember(uid, tx) {
  const get = ref => tx ? tx.get(ref) : ref.get();
  const [leadership, drivers] = await Promise.all([
    get(db.collection("leadership").doc(uid)),
    get(db.collection("drivers").where("authUid","==",uid))
  ]);
  // Same approved membership source as the hub: an HR-created driver record or
  // an assigned leadership record. Exclude explicitly departed driver records.
  const eligible = drivers.docs.some(d => handbookEligibleDriver(d.data()));
  if (!leadership.exists && !eligible)
    throw new HttpsError("permission-denied","Approved URF membership is required.");
  return { role: leadership.exists ? leadership.get("role") : "" };
}
function handbookEligibleDriver(d) {
  const status = String(d.status || d.driverStatus || "").trim().toLowerCase();
  return !["rejected","pending","terminated","removed","resigned","former member","deleted"].includes(status);
}
function handbookMeta(snap) {
  if (!snap.exists) return null;
  const d = snap.data();
  return { version:d.version, effectiveDate:d.effectiveDate, digest:d.digest, size:d.size };
}
function handbookAck(snap) {
  return snap.exists ? (snap.get("acknowledgedAt")?.toDate?.().toISOString() || null) : null;
}
function handbookVersion(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(?:\.(0|[1-9]\d{0,3}))?$/.test(value))
    throw new HttpsError("invalid-argument","Use a version such as 1.2 or 1.3.");
  return value;
}
function handbookCompare(a,b) {
  const aa=a.split(".").map(Number), bb=b.split(".").map(Number);
  for(let i=0;i<3;i++){const diff=(aa[i]||0)-(bb[i]||0);if(diff)return diff;}
  return 0;
}
exports.companyHandbook = onCall({
  region:"us-central1", invoker:"public",
  serviceAccount:"urf-leadership-runtime@united-roads-freight.iam.gserviceaccount.com"
}, async request => {
  if(!request.auth) throw new HttpsError("unauthenticated","Sign in to continue.");
  const uid=request.auth.uid, data=request.data || {}, op=data.operation;
  if(!["status","download","acknowledge","report","publish"].includes(op))
    throw new HttpsError("invalid-argument","Unknown handbook operation.");
  const member=await handbookMember(uid);
  const canReport=handbookReportRoles.has(member.role), canPublish=handbookPublishRoles.has(member.role);
  if(op==="publish"){
    if(!canPublish) throw new HttpsError("permission-denied","Executive access is required.");
    const version=handbookVersion(data.version), effectiveDate=data.effectiveDate;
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
      const actor=await handbookMember(uid,tx);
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
    for(const doc of leaders.docs){
      const d=doc.data();
      if(!roster.has(doc.id))roster.set(doc.id,{name:d.name||d.displayName||d.username||"Leadership member",driverId:""});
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
    await handbookMember(uid,tx);
    const latest=handbookMeta(await tx.get(handbookCurrent));
    if(!latest || latest.version!==data.version || latest.digest!==data.digest)
      throw new HttpsError("failed-precondition","The handbook version changed. Refresh and review it.");
    const ack=await tx.get(ackRef);
    // An acknowledgement is immutable and retries never change its timestamp.
    if(!ack.exists) tx.create(ackRef,{uid,version:latest.version,digest:latest.digest,acknowledgedAt:FieldValue.serverTimestamp()});
  });
  return {version:current.version,acknowledgedAt:handbookAck(await ackRef.get())};
});
