// Read-only executive dashboard. Uses the existing Firestore rules and fleet callable.
export function createExecutiveHub({auth, db, doc, getDocFromServer, collection, query, where, getCountFromServer, manageLeadership}) {
  const $ = id => document.getElementById(id);
  const roles = new Set(["admin", "coo"]); // Match firestore.rules isExecutive().
  const ids = ["drivers","active","applications","training","leave","promotions","trucks","trailers"];
  let uid = "", generation = 0, sequence = 0;
  const current = (token, seq) => token === generation && seq === sequence && !!uid && auth.currentUser?.uid === uid;
  const clear = (value = "—") => ids.forEach(id => $("exec-"+id).textContent = value);
  function reset() {
    generation++; sequence++; uid = ""; clear();
    $("executive-nav").hidden = true; $("overview-executive-link").hidden = true;
    $("exec-refresh").disabled = false; $("exec-status").textContent = "";
  }
  function authorize(user, leader) {
    if (auth.currentUser?.uid !== user?.uid || !roles.has(leader?.role)) return;
    uid = user.uid; $("executive-nav").hidden = false; $("overview-executive-link").hidden = false;
  }
  async function refresh() {
    if (!uid || auth.currentUser?.uid !== uid) return;
    const token = generation, seq = ++sequence;
    clear("…"); $("exec-refresh").disabled = true; $("exec-status").textContent = "Checking executive access…";
    try {
      const leader = await getDocFromServer(doc(db,"leadership",uid));
      if (!current(token,seq)) return;
      if (!leader.exists() || !roles.has(leader.data().role)) {
        reset(); $("exec-status").textContent = "Executive access is no longer available.";
        document.querySelector('.dashboard-nav [data-view="overview"]')?.click(); return;
      }
      $("exec-status").textContent = "Loading company totals…";
      const count = async (name, ...filters) => (await getCountFromServer(filters.length ? query(collection(db,name),...filters) : collection(db,name))).data().count;
      const results = await Promise.allSettled([
        count("drivers"),
        count("drivers",where("status","==","Active")),
        count("applications",where("status","==","pending")),
        count("trainingRecords",where("status","==","in_progress")),
        count("leaveRequests",where("status","==","Pending")),
        count("promotionRequests",where("status","==","Pending")),
        (async()=>{const result = await manageLeadership({operation:"fleetList"}); if(!Array.isArray(result.data?.assets)) throw Error("Fleet unavailable"); return result.data.assets;})()
      ]);
      if (!current(token,seq)) return;
      // Verify permission again before displaying company-wide metrics.
      const latest = await getDocFromServer(doc(db,"leadership",uid));
      if (!current(token,seq)) return;
      if (!latest.exists() || !roles.has(latest.data().role)) {
        reset(); document.querySelector('.dashboard-nav [data-view="overview"]')?.click(); return;
      }
      for (let i=0;i<6;i++) $("exec-"+ids[i]).textContent = results[i].status==="fulfilled" ? String(results[i].value) : "—";
      const fleet = results[6];
      if (fleet.status==="fulfilled") {
        for (const [id,type] of [["trucks","Truck"],["trailers","Trailer"]]) $("exec-"+id).textContent = String(fleet.value.filter(a=>a.type===type && a.status!=="Retired").length);
      } else { $("exec-trucks").textContent = "—"; $("exec-trailers").textContent = "—"; }
      const partial = results.some(r=>r.status==="rejected");
      $("exec-status").textContent = (partial ? "Some totals are unavailable (—). " : "")+"Updated "+new Date().toLocaleString()+". Refresh for the latest figures.";
    } catch(error) {
      if (current(token,seq)) { clear(); $("exec-status").textContent = "Unable to verify access or retrieve totals. Refresh to try again."; }
    } finally { if (current(token,seq)) $("exec-refresh").disabled = false; }
  }
  function open() {
    if (!uid || auth.currentUser?.uid !== uid) return false;
    refresh(); return true;
  }
  $("exec-refresh").addEventListener("click",refresh);
  document.querySelectorAll("[data-exec-target]").forEach(button=>button.addEventListener("click",()=>{
    if (!uid || auth.currentUser?.uid !== uid) return;
    document.querySelector('.dashboard-nav [data-view="'+button.dataset.execTarget+'"]')?.click();
  }));
  return {reset, authorize, open};
}
