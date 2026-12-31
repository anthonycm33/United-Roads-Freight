const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const { FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const logger = require("firebase-functions/logger");
const { db, cleanString } = require("./shared");

exports.manageLeadership = require("./leadership").manageLeadership;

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
  return require("./applicationSubmission").handleApplication(request,{db,FieldValue,HttpsError});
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



// Separate staff notification; reuses the existing private HR webhook.
exports.notifyNewStaffApplication = onDocumentCreated({
  document: "staffApplications/{applicationId}",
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
      title: "New Staff Application",
      description: "A new United Roads Freight staff application has been submitted and is awaiting HR review.",
      color: 0x1764b4,
      fields: [{ name: "Status", value: "Pending HR Review" }],
      url: "https://anthonycm33.github.io/United-Roads-Freight/driver-hub.html",
      footer: { text: "URF Driver Hub · Open Management > Staff Applications to review" }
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
