"use strict";

// Fleet documents are only accessible through this authenticated callable.
// The existing Firestore rules default-deny collections without an allow rule.
const FLEET_OPERATIONS = new Set(["fleetList", "fleetAdd", "fleetUpdate", "fleetMine"]);
const CAN_MANAGE = new Set(["admin", "ceo", "coo", "hr", "chro", "director_operations", "operations_manager", "fleet_manager"]);
const STATUSES = new Set(["Available", "Assigned", "Reserved", "Maintenance", "Testing", "Retired"]);
const GROUPS = new Set(["Company", "Recruitment", "Training", "Other"]);
const TYPES = new Set(["Truck", "Trailer"]);
const ASSETS = "fleetAssets";
const AUDIT = "fleetAssignmentHistory";
const VEHICLE_MODEL = "2025 Kenworth T680 Next Gen · 76-inch sleeper";
const TRAILER_MODEL = "SCS 53-foot dry van";

// Official paint-job catalog approved for the URF ATS fleet. Existing unit
// numbers outside these ranges remain registered as separate equipment.
const OFFICIAL_FLEET = Object.freeze([
  { type: "Truck", first: 2281, last: 2315, family: "T680 NG", model: VEHICLE_MODEL },
  { type: "Truck", first: 2351, last: 2360, family: "W900 Studio", model: "Kenworth W900 · 86-inch Studio sleeper" },
  { type: "Truck", first: 2361, last: 2370, family: "W900 Flat Roof", model: "Kenworth W900 · 72-inch Flat Roof sleeper" },
  { type: "Trailer", first: 81100, last: 81189, family: "53-foot dry van", model: TRAILER_MODEL }
]);

function officialFleetInfo(type, number) {
  const n = Number(number);
  if (!Number.isSafeInteger(n) || String(n) !== String(number)) return null;
  return OFFICIAL_FLEET.find(row => row.type === type && n >= row.first && n <= row.last) || null;
}

// Discontinued Freightliners are not offered as active fleet stock. Keep any
// saved documents and audit history; never hide an outstanding driver link.
function discontinuedFreightliner(asset) {
  if (asset.type !== "Truck") return false;
  const n = Number(asset.number);
  return (Number.isSafeInteger(n) && n >= 2316 && n <= 2350) ||
    /\b(?:freightliner|cascadia)\b/i.test([asset.model, asset.officialModel, asset.officialFamily].filter(Boolean).join(" "));
}
function keepFleetAsset(asset) {
  return !discontinuedFreightliner(asset) || asset.status === "Assigned" ||
    !!(asset.assignedDriverDocId || asset.assignedDriverUid || asset.assignedName || asset.referenceOperator || asset.assignedDriverNumber);
}

function fleetAccess(record) {
  const role = typeof record?.role === "string" ? record.role : "";
  return {
    canView: !!role,
    canManage: CAN_MANAGE.has(role) || (role === "department_manager" && record.department === "Fleet Management")
  };
}

function assetKey(type, number) { return type.toLowerCase() + "-" + number; }
function makeSeed(type, number, group, referenceOperator = "") {
  return Object.freeze({
    id: assetKey(type, number), type, number, group,
    model: officialFleetInfo(type, number)?.model || (type === "Truck" ? VEHICLE_MODEL : TRAILER_MODEL),
    status: referenceOperator ? "Assigned" : group === "Recruitment" ? "Testing" : "Available",
    referenceOperator, assignedDriverDocId: "", assignedDriverUid: "", assignedName: "", assignedDriverNumber: "",
    notes: group === "Recruitment" ? "Recruitment paint-job test; confirm ready before assignment." : "",
    revision: 0
  });
}

// The approved fleet roster supplied by URF. Names are imported as references,
// not guessed Firebase identities. A manager links these to actual members.
const ROSTER = [
  ["2287", "81101", "Anthony M"],
  ["2288", "81100", "Angela L"],
  ["2289", "81102", "C. McCali"],
  ["8793", "81103", "AngryPatriot"],
  ["2281", "81104", ""], ["2282", "81105", ""], ["2283", "81106", ""],
  ["2284", "81107", ""], ["2285", "81108", ""], ["2286", "81109", ""],
  ["2290", "81110", ""]
];
const SEEDS = new Map();
for (const [truck, trailer, name] of ROSTER) {
  for (const row of [makeSeed("Truck", truck, "Company", name), makeSeed("Trailer", trailer, "Company", name)]) {
    SEEDS.set(row.id, row);
  }
}
// Existing roster entries take precedence; no stored assignments, notes or
// status history are overwritten. Newly registered official units are unassigned.
for (const range of OFFICIAL_FLEET) {
  for (let n = range.first; n <= range.last; n++) {
    const row = makeSeed(range.type, String(n), "Company");
    if (!SEEDS.has(row.id)) SEEDS.set(row.id, row);
  }
}
for (const row of [makeSeed("Truck", "9001", "Recruitment"), makeSeed("Trailer", "91001", "Recruitment")]) SEEDS.set(row.id, row);

function clean(value, max, fallback = "") {
  return typeof value === "string" ? value.trim().slice(0, max) : fallback;
}
function iso(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  return null;
}
function recordName(driver = {}) { return clean(driver.name || driver.displayName, 120) || "URF Driver"; }
function recordNumber(driver = {}) { return clean(String(driver.driverId || driver.employeeId || ""), 80); }
function currentAsset(id, source) {
  return {
    id,
    type: source.type, number: source.number, group: source.group, model: source.model,
    status: source.status,
    referenceOperator: clean(source.referenceOperator, 120),
    assignedDriverDocId: clean(source.assignedDriverDocId, 150),
    assignedDriverUid: clean(source.assignedDriverUid, 150),
    assignedName: clean(source.assignedName, 120),
    assignedDriverNumber: clean(source.assignedDriverNumber, 80),
    notes: clean(source.notes, 500),
    revision: Number.isInteger(source.revision) ? source.revision : 0,
    updatedAt: iso(source.updatedAt),
    updatedByName: clean(source.updatedByName, 120)
  };
}
function publicAsset(asset, canManage, directory) {
  const member = directory.get(asset.assignedDriverDocId);
  const isCurrentMember = !!member && member.uid === asset.assignedDriverUid;
  const official = officialFleetInfo(asset.type, asset.number);
  return {
    id: asset.id, type: asset.type, number: asset.number, group: asset.group,
    model: asset.model, status: asset.status, notes: asset.notes,
    ...(discontinuedFreightliner(asset) ? { discontinued: true } : {}),
    officialFamily: official?.family || "",
    officialModel: official?.model || "",
    operator: (isCurrentMember ? member.name : asset.assignedName) || asset.referenceOperator || "",
    driverNumber: isCurrentMember ? member.driverNumber : asset.assignedDriverNumber || "",
    needsLink: asset.status === "Assigned" && !asset.assignedDriverUid,
    missingMember: canManage && !!asset.assignedDriverDocId && !isCurrentMember,
    updatedAt: asset.updatedAt, updatedByName: asset.updatedByName, revision: asset.revision,
    ...(canManage ? { assignedDriverDocId: asset.assignedDriverDocId } : {})
  };
}
function publicHistory(doc) {
  const h = doc.data();
  return {
    id: doc.id, number: h.number, type: h.type, action: h.action, from: h.from, to: h.to,
    actorName: h.actorName, createdAt: iso(h.createdAt)
  };
}
function historyState(asset) {
  if (!asset) return null;
  return {
    status: asset.status,
    operator: asset.assignedName || asset.referenceOperator || "",
    driverNumber: asset.assignedDriverNumber || "",
    notes: asset.notes || ""
  };
}

async function handleFleetOperation(request, { db, FieldValue, HttpsError }) {
  const input = request.data || {};
  const operation = input.operation;
  const fail = (code, message) => { throw new HttpsError(code, message); };
  const requireText = (value, label, max) => {
    if (typeof value !== "string" || !value.trim() || value.trim().length > max) fail("invalid-argument", label + " is required (up to " + max + " characters).");
    return value.trim();
  };
  const optionalText = (value, label, max) => {
    if (value == null || value === "") return "";
    if (typeof value !== "string" || value.trim().length > max) fail("invalid-argument", label + " must be " + max + " characters or fewer.");
    return value.trim();
  };
  if (!request.auth?.uid) fail("unauthenticated", "Sign in to continue.");
  const uid = request.auth.uid;
  const actorRef = db.collection("leadership").doc(uid);
  const assetsCol = db.collection(ASSETS);
  const auditCol = db.collection(AUDIT);

  // Drivers can see only the units explicitly linked to their own authenticated UID.
  // No driver directory, fleet notes, history, or other member data is returned.
  if (operation === "fleetMine") {
    const [snap, members] = await Promise.all([
      assetsCol.where("assignedDriverUid", "==", uid).get(),
      db.collection("drivers").where("authUid", "==", uid).get()
    ]);
    const memberIds = new Set(members.docs.map(d => d.id));
    return { units: snap.docs.map(d => d.data()).filter(d => d.status === "Assigned" && memberIds.has(d.assignedDriverDocId))
      .map(d => ({ type: d.type, number: d.number, group: d.group, model: d.model }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.number.localeCompare(b.number)) };
  }

  if (operation === "fleetList") {
    const actorSnap = await actorRef.get();
    const access = fleetAccess(actorSnap.exists ? actorSnap.data() : null);
    if (!access.canView) fail("permission-denied", "Fleet records are restricted to URF leadership.");
    const [stored, history, drivers] = await Promise.all([
      assetsCol.get(),
      auditCol.orderBy("createdAt", "desc").limit(50).get(),
      access.canManage ? db.collection("drivers").get() : Promise.resolve({ docs: [] })
    ]);
    const directory = new Map();
    for (const d of drivers.docs) {
      const data = d.data();
      if (typeof data.authUid !== "string" || !data.authUid) continue;
      directory.set(d.id, { docId: d.id, uid: data.authUid, name: recordName(data), driverNumber: recordNumber(data), status: clean(data.status || data.driverStatus, 50) });
    }
    const all = new Map([...SEEDS].map(([id, seed]) => [id, currentAsset(id, seed)]));
    for (const d of stored.docs) all.set(d.id, currentAsset(d.id, d.data()));
    const assets = [...all.values()].filter(keepFleetAsset).map(asset => publicAsset(asset, access.canManage, directory))
      .sort((a, b) => a.type.localeCompare(b.type) || a.number.localeCompare(b.number, undefined, { numeric: true }));
    return {
      canManage: access.canManage, assets,
      // Do not return authentication UIDs or email addresses even to fleet writers.
      drivers: access.canManage ? [...directory.values()].map(({ uid: _uid, ...member }) => member)
        .sort((a, b) => a.name.localeCompare(b.name) || a.driverNumber.localeCompare(b.driverNumber)) : [],
      history: history.docs.map(publicHistory)
    };
  }

  if (operation !== "fleetAdd" && operation !== "fleetUpdate") fail("invalid-argument", "Unknown fleet operation.");
  // Quick denial before validation; repeat this check inside the transaction so
  // a concurrent leadership revocation cannot authorize a write.
  const actor = await actorRef.get();
  if (!fleetAccess(actor.exists ? actor.data() : null).canManage) fail("permission-denied", "You have view-only access or are not authorized to manage equipment.");
  let id, newRecord, requestedStatus, driverDocId, expectedRevision, notes;
  if (operation === "fleetAdd") {
    const type = input.type, group = input.group;
    if (!TYPES.has(type) || !GROUPS.has(group)) fail("invalid-argument", "Select a valid equipment type and fleet group.");
    const number = requireText(input.number, "Unit number", 12);
    if (!/^[0-9]{2,10}$/.test(number)) fail("invalid-argument", "Unit number must contain 2–10 digits.");
    const model = requireText(input.model, "Model or equipment description", 120);
    if (discontinuedFreightliner({type, number, model})) fail("failed-precondition", "Freightliner trucks are no longer in the active fleet.");
    requestedStatus = input.status;
    if (!["Available", "Reserved", "Testing", "Maintenance"].includes(requestedStatus)) fail("invalid-argument", "Choose a valid initial equipment status.");
    notes = optionalText(input.notes, "Notes", 500);
    id = assetKey(type, number);
    newRecord = { id, type, number, group, model, status: requestedStatus, referenceOperator: "", assignedDriverDocId: "", assignedDriverUid: "", assignedName: "", assignedDriverNumber: "", notes, revision: 1 };
  } else {
    id = requireText(input.id, "Equipment ID", 30);
    if (!/^(truck|trailer)-[0-9]{2,10}$/.test(id)) fail("invalid-argument", "Invalid equipment ID.");
    requestedStatus = input.status;
    if (!STATUSES.has(requestedStatus)) fail("invalid-argument", "Choose a valid equipment status.");
    expectedRevision = input.revision;
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) fail("invalid-argument", "Refresh the inventory and try again.");
    driverDocId = optionalText(input.driverDocId, "Driver", 150);
    if (requestedStatus === "Assigned" && (!driverDocId || driverDocId.includes("/"))) fail("invalid-argument", "Select an approved Driver Hub member.");
    if (requestedStatus !== "Assigned" && driverDocId) fail("invalid-argument", "Only assigned equipment can be linked to a driver.");
    notes = optionalText(input.notes, "Notes", 500);
  }

  const ref = assetsCol.doc(id);
  const historyRef = auditCol.doc();
  await db.runTransaction(async tx => {
    const freshActor = await tx.get(actorRef);
    const actorData = freshActor.exists ? freshActor.data() : null;
    if (!fleetAccess(actorData).canManage) fail("permission-denied", "Fleet management access has changed. Sign in again.");
    const snap = await tx.get(ref);
    const existing = snap.exists ? currentAsset(id, snap.data()) : SEEDS.has(id) ? currentAsset(id, SEEDS.get(id)) : null;
    const actorName = clean(actorData.name || actorData.displayName, 120) || "URF Management";
    let next;
    if (operation === "fleetAdd") {
      if (existing) fail("already-exists", "That unit number already exists in this equipment type.");
      next = { ...newRecord };
    } else {
      if (!existing) fail("not-found", "That equipment record no longer exists.");
      if (existing.revision !== expectedRevision) fail("aborted", "Another manager updated this unit. Refresh the list and try again.");
      if (discontinuedFreightliner(existing) && requestedStatus !== "Retired") {
        fail("failed-precondition", "Freightliner trucks are discontinued. Existing linked units can only be retired.");
      }
      let member = null;
      if (requestedStatus === "Assigned") {
        const driverSnap = await tx.get(db.collection("drivers").doc(driverDocId));
        if (!driverSnap.exists || typeof driverSnap.get("authUid") !== "string" || !driverSnap.get("authUid")) {
          fail("not-found", "The selected driver is no longer an approved Driver Hub member. Choose another driver.");
        }
        const d = driverSnap.data();
        member = { docId: driverDocId, uid: d.authUid, name: recordName(d), number: recordNumber(d) };
      }
      next = {
        id, type: existing.type, number: existing.number, group: existing.group, model: existing.model,
        status: requestedStatus, referenceOperator: "",
        assignedDriverDocId: member?.docId || "", assignedDriverUid: member?.uid || "",
        assignedName: member?.name || "", assignedDriverNumber: member?.number || "",
        notes, revision: existing.revision + 1
      };
      // No-op saves do not clutter the equipment history.
      if (existing.referenceOperator === next.referenceOperator &&
          existing.status === next.status && existing.assignedDriverDocId === next.assignedDriverDocId &&
          existing.assignedDriverUid === next.assignedDriverUid && existing.assignedName === next.assignedName &&
          existing.assignedDriverNumber === next.assignedDriverNumber && existing.notes === next.notes) return;
    }

    const before = historyState(existing);
    // Compute action from the actual prior state, not from client-supplied labels.
    let action = "Updated";
    if (!existing) action = "Added";
    else if (next.status === "Assigned" && (!existing.assignedDriverUid || existing.status !== "Assigned")) action = existing.referenceOperator ? "Linked assignment" : "Assigned";
    else if (next.status === "Assigned" && existing.assignedDriverUid !== next.assignedDriverUid) action = "Reassigned";
    else if (existing.status === "Assigned" && next.status !== "Assigned") action = "Released";
    else if (existing.status !== next.status) action = "Status changed";

    tx.set(ref, { ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid, updatedByName: actorName });
    tx.set(historyRef, {
      assetId: id, type: next.type, number: next.number, action, from: before, to: historyState(next),
      actorUid: uid, actorRole: actorData.role, actorName, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { success: true, message: operation === "fleetAdd" ? "Equipment added." : "Fleet record saved." };
}

module.exports = { FLEET_OPERATIONS, fleetAccess, handleFleetOperation, SEEDS };
