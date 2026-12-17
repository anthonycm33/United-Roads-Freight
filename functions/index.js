const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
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
