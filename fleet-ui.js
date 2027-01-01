// Driver Hub fleet UI. The callable is the authority for access and changes.
// During a rolling deployment, older callable responses do not yet include
  // officialFamily. Classify only records actually returned by the server.
const familyOf = a => {
    if (typeof a.officialFamily === "string") return a.officialFamily;
    const n = Number(a.number);
    if (!Number.isSafeInteger(n) || String(n) !== String(a.number)) return "";
    if (a.type === "Trailer" && n >= 81100 && n <= 81189) return "53-foot dry van";
    if (a.type !== "Truck") return "";
    if (n >= 2281 && n <= 2315) return "T680 NG";
    if (n >= 2351 && n <= 2360) return "W900 Studio";
    if (n >= 2361 && n <= 2370) return "W900 Flat Roof";
    return "";
  };

const CATEGORY_LABELS = { t680: "Kenworth T-680", w900: "Kenworth W900", trailers: "Trailers", other: "Other / legacy", all: "All equipment" };
function discontinuedFreightliner(asset) {
  if (asset.type !== "Truck") return false;
  const n = Number(asset.number);
  return (Number.isSafeInteger(n) && n >= 2316 && n <= 2350) ||
    /\b(?:freightliner|cascadia)\b/i.test([asset.model, asset.officialModel, asset.officialFamily].filter(Boolean).join(" "));
}
// Also suppress unused units during a rolling deployment of the callable.
// Keep outstanding links accessible as legacy equipment until retired.
export function visibleFleetAssets(assets) {
  return assets.filter(a => !discontinuedFreightliner(a) || a.status === "Assigned" ||
    !!(a.discontinued || a.operator || a.driverNumber || a.assignedDriverDocId || a.needsLink || a.missingMember));
}
export function fleetCategory(asset) {
  if (asset.type === "Trailer") return "trailers";
  if (asset.type !== "Truck") return "other";
  if (discontinuedFreightliner(asset)) return "other";
  const family = familyOf(asset);
  if (family === "T680 NG") return "t680";
  if (family === "W900 Studio" || family === "W900 Flat Roof") return "w900";
  // Include separately registered units in the appropriate display category,
  // but never change their official designation or their assignment eligibility.
  const model = [asset.officialModel, asset.model].filter(Boolean).join(" ");
  if (/\bt[\s-]*680(?:\b|ng\b)/i.test(model)) return "t680";
  if (/\bw[\s-]*900\b/i.test(model)) return "w900";
  return "other";
}
export function fleetMatches(assets, category, filter, query) {
  query = String(query || "").trim().toLowerCase();
  return visibleFleetAssets(assets).filter(a => (category === "all" || fleetCategory(a) === category) &&
    (!filter || a.status === filter) &&
    [a.number,a.operator,a.driverNumber,a.group,a.model,a.officialModel,familyOf(a),a.notes].some(v => String(v || "").toLowerCase().includes(query)));
}
export function fleetPage(items, requested, pageSize = 15) {
  const pages = Math.max(1,Math.ceil(items.length / pageSize));
  const page = Math.min(pages,Math.max(1,requested));
  const start = items.length ? (page-1)*pageSize+1 : 0;
  const end = Math.min(page*pageSize,items.length);
  return {page,pages,start,end,items:items.slice(start ? start-1 : 0,end)};
}

export function createFleetHub({ auth, manageLeadership }) {
  const $ = id => document.getElementById(id);
  const text = (id, value) => { $(id).textContent = value; };
  const call = async data => (await manageLeadership(data)).data;
  const node = (tag, value, cls) => {
    const el = document.createElement(tag);
    if (value != null) el.textContent = value;
    if (cls) el.className = cls;
    return el;
  };
  const status = value => text("fleet-status-message", value);
  const errorMessage = error => error?.message || "Unable to complete the request. Please try again.";
  let generation = 0, listSeq = 0, mySeq = 0, leadershipUid = "", canManage = false, busy = false, editing = null;
  let assets = [], drivers = [], history = [], category = "t680", page = 1, pageCount = 1;
  const isCurrent = (token, uid) => token === generation && auth.currentUser?.uid === uid;
  const isLeader = () => !!leadershipUid && auth.currentUser?.uid === leadershipUid;
  function closeForms() {
    editing = null;
    $("fleet-editor").hidden = true;
    $("fleet-add-panel").hidden = true;
    $("fleet-edit-form").reset();
    $("fleet-add-form").reset();
  }
  function setBusy(value) {
    busy = value;
    for (const id of ["fleet-refresh", "fleet-add-open", "fleet-edit-save", "fleet-edit-cancel", "fleet-add-save", "fleet-add-cancel"]) $(id).disabled = value;
    $("fleet-inventory").querySelectorAll("button").forEach(button => { button.disabled = value; });
    updatePaging();
  }
  function reset() {
    generation++; listSeq++; mySeq++; leadershipUid = ""; canManage = false;
    assets = []; drivers = []; history = []; category = "t680"; page = 1; pageCount = 1;
    closeForms();
    setBusy(false);
    $("fleet-nav").style.display = "none";
    $("fleet-add-open").hidden = true;
    $("fleet-action-heading").hidden = true;
    for (const id of ["fleet-summary", "fleet-inventory", "fleet-history", "fleet-edit-driver"]) $(id).replaceChildren();
    for (const id of ["fleet-search", "fleet-status-filter"]) $(id).value = "";
    renderCategories(false); text("fleet-results", ""); updatePaging();
    text("fleet-access", ""); status("");
    text("fleet-my-trucks", "Checking…"); text("fleet-my-trailers", "Checking…");
    text("overview-fleet-equipment", "Fleet assignments: Checking…");
    if ($("view-fleet").classList.contains("active")) document.querySelector('.dashboard-nav [data-view="overview"]')?.click();
  }
  function setLeadership(user, record) {
    if (auth.currentUser?.uid !== user?.uid) return;
    leadershipUid = typeof record?.role === "string" && record.role ? user.uid : "";
    $("fleet-nav").style.display = leadershipUid ? "inline-block" : "none";
  }
  function renderSummary() {
    const official = assets.filter(a => !discontinuedFreightliner(a) && !!familyOf(a));
    const counts = [
      ["Official trucks", official.filter(a => a.type === "Truck").length],
      ["Official trailers", official.filter(a => a.type === "Trailer").length],
      ["Available official trucks", official.filter(a => a.type === "Truck" && a.status === "Available").length],
      ["Available official trailers", official.filter(a => a.type === "Trailer" && a.status === "Available").length],
      ["Assigned equipment", assets.filter(a => a.status === "Assigned").length],
      ["Other registered units", assets.length - official.length]
    ];
    $("fleet-summary").replaceChildren(...counts.map(([label, count]) => {
      const card = node("div", null, "fleet-metric");
      card.append(node("small", label), node("strong", count));
      return card;
    }));
  }
  function renderCategories(loaded = true) {
    const totals = Object.fromEntries(Object.keys(CATEGORY_LABELS).map(k=>[k,0]));
    for (const a of assets) { totals[fleetCategory(a)]++; totals.all++; }
    for (const b of $("fleet-categories").querySelectorAll("button[data-category]")) {
      const key=b.dataset.category;
      b.setAttribute("aria-pressed",String(key===category));
      b.querySelector("[data-count]").textContent=loaded?totals[key]+" "+(totals[key]===1?"unit":"units"):"— units";
    }
  }
  function updatePaging() {
    $("fleet-prev").disabled=busy||page<=1;
    $("fleet-next").disabled=busy||page>=pageCount;
    text("fleet-page","Page "+page+" of "+pageCount);
  }
  function renderList() {
    const filtered=fleetMatches(assets,category,$("fleet-status-filter").value,$("fleet-search").value);
    const result=fleetPage(filtered,page);
    page=result.page;pageCount=result.pages;updatePaging();
    text("fleet-results",CATEGORY_LABELS[category]+" · "+(filtered.length?"Showing "+result.start+"–"+result.end+" of "+filtered.length:"0 matching units"));
    const body = $("fleet-inventory");
    body.replaceChildren();
    $("fleet-action-heading").hidden = !canManage;
    if (!filtered.length) {
      const row = node("tr"), cell = node("td", "No equipment matches your filters.", "muted");
      cell.colSpan = canManage ? 6 : 5; row.append(cell); body.append(row); return;
    }
    for (const a of result.items) {
      const row = node("tr");
      const unit = node("td"); unit.append(node("strong", a.number), node("small", a.type));
      const family = discontinuedFreightliner(a) ? "" : familyOf(a);
      const model = node("td", a.group + (family ? " · Official" : " · Other"));
      model.append(node("small", a.officialModel || a.model));
      if (a.officialModel && a.model && a.model !== a.officialModel) model.append(node("small", "Registered: " + a.model));
      const state = node("td"); const label = node("span", a.status, "fleet-state"); label.dataset.status = a.status; state.append(label);
      const operator = node("td", a.operator || "—");
      if (a.driverNumber) operator.append(node("small", "Driver " + a.driverNumber));
      if (a.needsLink) operator.append(node("small", "Imported · member link needed", "fleet-alert"));
      if (a.missingMember) operator.append(node("small", "Member no longer linked", "fleet-alert"));
      row.append(unit, model, state, operator, node("td", a.notes || "—"));
      if (canManage) {
        const assigning = a.status === "Available" && !discontinuedFreightliner(a);
        const action = discontinuedFreightliner(a) ? "Manage" : a.needsLink ? "Link member" : assigning ? "Assign" : "Manage";
        const cell = node("td"), button = node("button", action, assigning ? "" : "secondary");
        button.type = "button"; button.disabled = busy;
        button.setAttribute("aria-label", action + " " + a.type + " " + a.number);
        button.addEventListener("click", () => openEditor(a.id, assigning)); cell.append(button); row.append(cell);
      }
      body.append(row);
    }
  }
  const stateLabel = state => !state ? "Not registered" : [state.status, state.operator, state.driverNumber ? "Driver " + state.driverNumber : ""].filter(Boolean).join(" · ");
  function renderHistory() {
    const panel = $("fleet-history"); panel.replaceChildren();
    if (!history.length) { panel.append(node("p", "No saved changes yet. Imported assignments appear in the inventory.", "muted")); return; }
    for (const h of history) {
      const entry = node("div", null, "fleet-history-entry");
      entry.append(node("strong", h.type + " " + h.number + " · " + h.action));
      const date = h.createdAt ? new Date(h.createdAt).toLocaleString() : "Date unavailable";
      entry.append(node("p", date + " · " + (h.actorName || "URF Management"), "muted"),
        node("p", stateLabel(h.from) + " → " + stateLabel(h.to)));
      if ((h.from?.notes || "") !== (h.to?.notes || "")) entry.append(node("p", "Notes: " + (h.to?.notes || "Cleared"), "muted"));
      panel.append(entry);
    }
  }
  async function load() {
    if (!isLeader()) return false;
    const token = generation, uid = leadershipUid, seq = ++listSeq;
    setBusy(true); status("Loading fleet…"); closeForms();
    try {
      const result = await call({ operation: "fleetList" });
      if (!isCurrent(token, uid) || seq !== listSeq) return false;
      canManage = result.canManage === true;
      assets = Array.isArray(result.assets) ? visibleFleetAssets(result.assets) : [];
      drivers = canManage && Array.isArray(result.drivers) ? result.drivers : [];
      history = Array.isArray(result.history) ? result.history : [];
      $("fleet-add-open").hidden = !canManage;
      text("fleet-access", canManage ? "Management access · Assign, release and update equipment." : "View-only leadership access.");
      renderSummary(); renderCategories(); renderList(); renderHistory(); status(assets.length + " equipment records loaded.");
      return true;
    } catch (error) {
      if (!isCurrent(token, uid) || seq !== listSeq) return false;
      canManage = false; assets = []; drivers = []; history = [];
      $("fleet-add-open").hidden = true; text("fleet-access", "");
      renderSummary(); renderCategories(false); renderList(); renderHistory(); status(errorMessage(error)); return false;
    } finally {
      if (isCurrent(token, uid) && seq === listSeq) setBusy(false);
    }
  }
  function updateDriverField() {
    const assigned = $("fleet-edit-status").value === "Assigned";
    $("fleet-driver-field").hidden = !assigned;
    $("fleet-edit-driver").required = assigned;
    $("fleet-edit-driver").disabled = !assigned;
    text("fleet-edit-hint", discontinuedFreightliner(editing || {}) ? "Discontinued Freightliner: retire this unit to release its remaining link and preserve its history." : assigned ? "Select the actual Driver Hub account for this equipment." : editing?.status === "Assigned" ? "Saving this status releases the current operator's assignment." : "Choose Assigned to select a driver, or choose another equipment status.");
  }
  function openEditor(id, assignImmediately = false) {
    if (!isLeader() || !canManage || busy) return;
    closeForms(); editing = assets.find(item => item.id === id);
    if (!editing) return;
    text("fleet-edit-title", (assignImmediately ? "Assign " : "Manage ") + editing.type + " " + editing.number);
    text("fleet-edit-current", "Current: " + stateLabel({ status: editing.status, operator: editing.operator, driverNumber: editing.driverNumber }));
    for (const option of $("fleet-edit-status").options) {
      option.disabled = discontinuedFreightliner(editing) && option.value !== "Retired";
    }
    $("fleet-edit-status").value = discontinuedFreightliner(editing) ? "Retired" : assignImmediately ? "Assigned" : editing.status;
    const select = $("fleet-edit-driver"); select.replaceChildren(new Option("Select a member", ""));
    for (const d of drivers) select.append(new Option([d.name, d.driverNumber ? "Driver " + d.driverNumber : "", d.status].filter(Boolean).join(" · "), d.docId));
    select.value = editing.assignedDriverDocId || "";
    if (select.selectedIndex < 0) select.value = "";
    $("fleet-edit-notes").value = editing.notes || "";
    updateDriverField(); $("fleet-editor").hidden = false; $("fleet-editor").scrollIntoView({ block: "nearest" }); ($("fleet-edit-status").value === "Assigned" ? $("fleet-edit-driver") : $("fleet-edit-status")).focus();
  }
  async function save(payload) {
    if (!isLeader() || !canManage || busy) return;
    const token = generation, uid = leadershipUid;
    setBusy(true); status("Saving equipment…");
    try {
      const result = await call(payload);
      if (!isCurrent(token, uid)) return;
      closeForms();
      const refreshed = await load();
      if (!isCurrent(token, uid)) return;
      if (refreshed) status(result.message || "Fleet record saved.");
      else status("Change saved, but the list could not be refreshed. Use Refresh to check it.");
      loadMine(uid);
    } catch (error) {
      if (isCurrent(token, uid)) { status(errorMessage(error)); setBusy(false); }
    }
  }
  async function loadMine(uid) {
    if (auth.currentUser?.uid !== uid) return;
    const token = generation, seq = ++mySeq;
    try {
      const result = await call({ operation: "fleetMine" });
      if (!isCurrent(token, uid) || seq !== mySeq) return;
      const units = Array.isArray(result.units) ? result.units : [];
      const trucks = units.filter(a => a.type === "Truck").map(a => a.number);
      const trailers = units.filter(a => a.type === "Trailer").map(a => a.number);
      text("fleet-my-trucks", trucks.join(", ") || "None linked");
      text("fleet-my-trailers", trailers.join(", ") || "None linked");
      text("overview-fleet-equipment", units.length ? "Fleet assignments: Trucks " + (trucks.join(", ") || "—") + " · Trailers " + (trailers.join(", ") || "—") : "Fleet assignments: None linked");
    } catch {
      if (!isCurrent(token, uid) || seq !== mySeq) return;
      text("fleet-my-trucks", "Unable to load"); text("fleet-my-trailers", "Unable to load");
      text("overview-fleet-equipment", "Fleet assignments: Unable to load");
    }
  }
  for (const id of ["fleet-search", "fleet-status-filter"]) $(id).addEventListener("input", () => { page=1; renderList(); });
  for (const button of $("fleet-categories").querySelectorAll("button[data-category]")) {
    button.addEventListener("click",()=>{
      if (category===button.dataset.category) return;
      category=button.dataset.category;page=1;renderCategories();renderList();
    });
  }
  $("fleet-prev").addEventListener("click",()=>{if(!busy&&page>1){page--;renderList();}});
  $("fleet-next").addEventListener("click",()=>{if(!busy&&page<pageCount){page++;renderList();}});
  $("fleet-refresh").addEventListener("click", () => { if (!busy) load(); });
  $("fleet-edit-status").addEventListener("change", updateDriverField);
  $("fleet-edit-cancel").addEventListener("click", closeForms);
  $("fleet-add-cancel").addEventListener("click", closeForms);
  $("fleet-add-open").addEventListener("click", () => {
    if (!isLeader() || !canManage || busy) return;
    closeForms(); $("fleet-add-panel").hidden = false;
    $("fleet-add-panel").scrollIntoView({ block: "nearest" }); $("fleet-add-type").focus();
  });
  $("fleet-edit-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!editing || !isLeader() || !canManage || busy) return;
    const status = $("fleet-edit-status").value, driverDocId = status === "Assigned" ? $("fleet-edit-driver").value : "";
    if (editing.status === "Assigned" && status !== "Assigned" &&
      !window.confirm("Release " + editing.type + " " + editing.number + " from " + (editing.operator || "the current operator") + "?")) return;
    save({ operation: "fleetUpdate", id: editing.id, revision: editing.revision, status, driverDocId, notes: $("fleet-edit-notes").value });
  });
  $("fleet-add-form").addEventListener("submit", event => {
    event.preventDefault();
    save({ operation: "fleetAdd", type: $("fleet-add-type").value, number: $("fleet-add-number").value, group: $("fleet-add-group").value,
      status: $("fleet-add-status").value, model: $("fleet-add-model").value, notes: $("fleet-add-notes").value });
  });
  return { reset, setLeadership, open() { if (!isLeader()) return false; if (!busy) load(); return true; }, loadMine };
}
