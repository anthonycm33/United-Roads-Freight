"use strict";

// Public projection only. Never return Firestore document IDs, emails, account
// identifiers, audit data, or other internal leadership/driver fields.
const ROLES = Object.freeze({
  admin: ["Owner / CEO", "Company Owner & Chief Executive Officer", 0],
  ceo: ["Owner / CEO", "Company Owner & Chief Executive Officer", 0],
  coo: ["Chief Operating Officer", "Company Operations & Management", 1],
  chro: ["Chief Human Resources Officer", "Human Resources & Driver Support", 2],
  cfo: ["Chief Financial Officer", "Finance & Administration", 3],
  cpro: ["Chief Public Relations Officer", "Public Relations & Community Outreach", 4],
  director_operations: ["Director of Operations", "Company Operations & Management", 5],
  operations_manager: ["Operations Manager", "Operations & Driver Support", 6],
  hr: ["Human Resources", "Human Resources & Driver Support", 7],
  department_manager: ["Department Manager", "Department Management", 8]
});
const ROLE_KEYS = Object.keys(ROLES);
const DEPARTMENTS = new Set(["Operations","Training","Human Resources","Fleet Management","Safety & Compliance","Recruitment","Public Relations"]);

// Names/titles must be display text, not contact info or login IDs.
function publicText(value, max) {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\s+/g, " ");
  if (!text || text.length > max || /[@<>\x00-\x1f\x7f]/.test(text) ||
      /(?:https?:\/\/|www\.)/i.test(text) ||
      /(?:\d[\s().+-]*){7,}/.test(text) ||
      /^[A-Za-z0-9_-]{24,}$/.test(text)) return "";
  return text;
}
function publicName(data) {
  return publicText(data.publicDisplayName, 80) || publicText(data.displayName, 80) || publicText(data.name, 80);
}
function projectMember(data, backupName = "") {
  const key = data.role;
  if (!Object.hasOwn(ROLES, key)) return null;
  if (/\bets2?\b|euro truck simulator/i.test(String(data.title||"")+" "+String(data.department||"")) && !/\bats\b|american truck simulator/i.test(String(data.title||""))) return null;
  const [defaultTitle, defaultDescription, order] = ROLES[key];
  const name = publicName(data) || backupName;
  if (!name) return null;
  const department = DEPARTMENTS.has(data.department) ? data.department : "";
  const title = publicText(data.title, 100) && !/\bets2?\b|euro truck simulator/i.test(data.title) ? publicText(data.title, 100) :
    (key === "department_manager" && department ? department + " Manager" : defaultTitle);
  const description = (key === "department_manager" && department)
    ? department + " Department" : defaultDescription;
  return { name, title, description, order };
}
async function fetchPublicLeadership(db) {
  const snapshot = await db.collection("leadership")
    .where("role", "in", ROLE_KEYS)
    .select("role", "title", "department", "publicDisplayName", "displayName", "name")
    .get();
  const cards = await Promise.all(snapshot.docs.map(async doc => {
    const data = doc.data();
    if (!Object.hasOwn(ROLES, data.role)) return null;
    let backupName = "";
    if (!publicName(data)) {
      // Older leadership documents may not store a name. Look up only the name
      // fields for that existing leader, never list the private driver roster.
      const linked = await db.collection("drivers").where("authUid","==",doc.id)
        .select("displayName","name").limit(1).get();
      if (!linked.empty) backupName = publicName(linked.docs[0].data());
    }
    return projectMember(data, backupName);
  }));
  return cards.filter(Boolean)
    .sort((a,b) => a.order - b.order || a.name.localeCompare(b.name, "en", {sensitivity:"base"}))
    .map(({name,title,description}) => ({name,title,description}));
}

module.exports = { fetchPublicLeadership, projectMember, publicText };
