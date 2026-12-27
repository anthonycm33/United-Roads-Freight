"use strict";

// All catalog access goes through manageLeadership; client Firestore access is denied.
const MOD_OPERATIONS = new Set(["modsList", "modsSave", "modsArchive", "modsCompanyDownload"]);
const { companyFileList, downloadCompanyFile } = require("./companyDownloads");
const GAMES = ["ATS", "ETS2"];
const CATALOG = "officialMods";
const HISTORY = "officialModHistory";
function modScopes(leader = {}) {
  if (["admin", "ceo", "coo", "director_operations"].includes(leader.role)) return [...GAMES];
  if (leader.role !== "operations_manager") return [];
  const title = String(leader.title || "").toLowerCase();
  const ats = /\bats\b|american truck simulator/.test(title);
  const ets = /\bets2?\b|euro truck simulator/.test(title);
  return ats || ets ? GAMES.filter(g => g === "ATS" ? ats : ets) : [...GAMES];
}
function validateMod(data, HttpsError) {
  const fail = message => { throw new HttpsError("invalid-argument", message); };
  const field = (key, max, required = true) => {
    const value = data[key] == null && !required ? "" : data[key];
    if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) fail("Invalid " + key + " (maximum " + max + " characters).");
    return value.trim();
  };
  const choice = (key, options) => {
    if (!options.includes(data[key])) fail("Choose a valid " + key + ".");
    return data[key];
  };
  const url = field("downloadUrl", 2000);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) throw Error();
  } catch (_) { fail("Enter a valid HTTPS link to an authorized download or Workshop page."); }
  if (!Number.isInteger(data.loadOrder) || data.loadOrder < 1 || data.loadOrder > 9999) fail("Load order must be a whole number from 1 to 9999.");
  return {
    name: field("name", 120), game: choice("game", GAMES),
    requirement: choice("requirement", ["Required", "Optional"]),
    version: field("version", 80), gameVersion: field("gameVersion", 100),
    convoy: choice("convoy", ["Tested compatible", "Not tested", "Not compatible"]),
    downloadUrl: url, loadOrder: data.loadOrder, instructions: field("instructions", 4000),
    description: field("description", 500, false), changeNote: field("changeNote", 500)
  };
}
function iso(value) { return value?.toDate?.().toISOString() || null; }
function catalogRow(doc) {
  const d = doc.data();
  const {name, game, requirement, version, gameVersion, convoy, downloadUrl, loadOrder, instructions, description, revision, archived} = d;
  return {id: doc.id, name, game, requirement, version, gameVersion, convoy, downloadUrl, loadOrder, instructions, description, revision, archived: !!archived, updatedAt: iso(d.updatedAt)};
}
async function handleModOperation(request, {db, FieldValue, HttpsError}) {
  const fail = (code, msg) => { throw new HttpsError(code, msg); };
  if (!request.auth) fail("unauthenticated", "Sign in to access the Official Mod Center.");
  const uid = request.auth.uid, input = request.data || {};
  const leaderRef = db.collection("leadership").doc(uid);
  const leader = await leaderRef.get();
  if (!leader.exists) {
    const member = await db.collection("drivers").where("authUid", "==", uid).limit(1).get();
    if (member.empty) fail("permission-denied", "An approved URF membership is required.");
  }
  const scopes = modScopes(leader.exists ? leader.data() : {});
  if (input.operation === "modsList") {
    const [catalog, history, companyFiles] = await Promise.all([
      db.collection(CATALOG).get(),
      db.collection(HISTORY).orderBy("createdAt", "desc").limit(100).get(),
      companyFileList()
    ]);
    return {scopes, companyFiles, mods: catalog.docs.map(catalogRow).filter(m => !m.archived || scopes.includes(m.game)),
      history: history.docs.map(doc => {
        const {name, game, version, previousVersion, action, note, actorName, createdAt} = doc.data();
        return {id:doc.id, name, game, version, previousVersion, action, note, actorName, createdAt:iso(createdAt)};
      })};
  }
  if (input.operation === "modsCompanyDownload") return downloadCompanyFile(input.id, HttpsError);
  if (!scopes.length) fail("permission-denied", "Only authorized operations and executive leadership may manage mods.");
  if (!["modsSave", "modsArchive"].includes(input.operation)) fail("invalid-argument", "Unknown mod operation.");
  const create = input.operation === "modsSave" && !input.id;
  if (!create && (typeof input.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.id))) fail("invalid-argument", "Invalid mod ID.");
  const ref = create ? db.collection(CATALOG).doc() : db.collection(CATALOG).doc(input.id);
  const audit = db.collection(HISTORY).doc();
  const record = input.operation === "modsSave" ? validateMod(input.mod || {}, HttpsError) : null;
  await db.runTransaction(async tx => {
    const [currentLeader, snap] = await Promise.all([tx.get(leaderRef), tx.get(ref)]);
    const actor = currentLeader.exists ? currentLeader.data() : {};
    const allowed = modScopes(actor);
    const old = snap.exists ? snap.data() : null;
    if (!allowed.length) fail("permission-denied", "Mod management permission has been removed.");
    if (!create && !old) fail("not-found", "This mod no longer exists.");
    if (create && old) fail("already-exists", "Mod already exists.");
    if (old && !allowed.includes(old.game) || record && !allowed.includes(record.game)) fail("permission-denied", "You may only manage mods for your assigned game.");
    if (old && (!Number.isInteger(input.revision) || old.revision !== input.revision)) fail("aborted", "This mod changed. Refresh before editing.");
    if (input.operation === "modsArchive" && old.archived) fail("failed-precondition", "This mod is already archived.");
    const revision = old ? old.revision + 1 : 1;
    const stamp = FieldValue.serverTimestamp();
    let next, note, action;
    if (record) {
      const {changeNote, ...fields} = record;
      note = changeNote; action = !old ? "Added" : old.archived ? "Restored" : "Updated";
      next = {...fields, archived:false, revision, updatedAt:stamp, updatedBy:uid};
      tx.set(ref, next);
    } else {
      note = typeof input.note === "string" ? input.note.trim() : "";
      if (!note || note.length > 500) fail("invalid-argument", "Enter an archive reason (up to 500 characters).");
      action = "Archived"; next = {...old, archived:true, revision, updatedAt:stamp, updatedBy:uid};
      tx.update(ref, {archived:true, revision, updatedAt:stamp, updatedBy:uid});
    }
    tx.set(audit, {modId:ref.id, name:next.name, game:next.game, version:next.version,
      previousVersion:old?.version || "", action, note, actorUid:uid,
      actorName:String(actor.name || actor.displayName || actor.title || "URF Leadership").slice(0,120), createdAt:stamp});
  });
  return {success:true};
}
module.exports = {MOD_OPERATIONS, handleModOperation, modScopes, validateMod};
