export function createModHub({auth, manageLeadership}) {
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const status = message => { $("mod-status").textContent = message; };
  const call = async input => (await manageLeadership(input)).data;
  let uid = "", generation = 0, sequence = 0, mods = [], history = [], scopes = [], edit = null, busy = false;
  const current = token => token === generation && !!uid && auth.currentUser?.uid === uid;
  const field = name => $("mod-form").elements.namedItem(name);
  const keys = ["name","game","requirement","version","gameVersion","convoy","downloadUrl","loadOrder","instructions","description","changeNote"];
  function closeEditor() { edit = null; $("mod-form").reset(); $("mod-editor").hidden = true; }
  function reset() {
    generation++; sequence++; uid = ""; mods = []; history = []; scopes = []; busy = false;
    $("mod-nav").hidden = true; $("mod-add").hidden = true; $("mod-add").disabled = true; $("mod-refresh").disabled = false;
    $("mod-list").replaceChildren(); $("mod-history").replaceChildren(); $("mod-game").value = "ATS"; $("mod-requirement").value = "";
    closeEditor(); for (const b of $("mod-form").querySelectorAll("button")) b.disabled = false; status("");
  }
  function authorize(user) {
    if (auth.currentUser?.uid !== user?.uid) return;
    uid = user.uid; $("mod-nav").hidden = false;
  }
  function button(label, action) {
    const node = el("button", label, "secondary"); node.type = "button"; node.disabled = busy;
    node.addEventListener("click", action); return node;
  }
  function date(value) { return value ? new Date(value).toLocaleDateString() : "Date unavailable"; }
  function render() {
    const game = $("mod-game").value, requirement = $("mod-requirement").value;
    const manageable = scopes.includes(game);
    $("mod-add").hidden = !manageable; $("mod-add").disabled = busy;
    const rows = mods.filter(m => m.game === game && (!requirement || m.requirement === requirement)).sort((a,b) => a.archived-b.archived || a.loadOrder-b.loadOrder || a.name.localeCompare(b.name));
    const cards = rows.map(m => {
      const card = el("article", null, "mod-card");
      const heading = el("h3", m.name); card.append(heading);
      const meta = el("div", null, "mod-meta");
      for (const text of [m.archived ? "Archived" : m.requirement, "Priority " + m.loadOrder, "Version " + m.version, game + " " + m.gameVersion, m.convoy]) meta.append(el("span", text));
      card.append(meta, el("p", m.description || ""), el("p", "Updated " + date(m.updatedAt), "muted"));
      const details = el("details"); details.append(el("summary", "Installation instructions"), el("p", m.instructions, "mod-instructions")); card.append(details);
      const actions = el("div", null, "mod-actions");
      if (!m.archived) {
        try {
          const url = new URL(m.downloadUrl);
          if (url.protocol === "https:" && !url.username && !url.password) {
            const link = el("a", "Open official download", "mod-download"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
          }
        } catch (_) {}
      }
      if (manageable) {
        actions.append(button(m.archived ? "Edit & restore" : "Edit", () => openEditor(m)));
        if (!m.archived) actions.append(button("Archive", () => archive(m)));
      }
      card.append(actions); return card;
    });
    $("mod-list").replaceChildren(...(cards.length ? cards : [el("p","No published mods match this selection.","muted")]));
    const entries = history.filter(h => h.game === game).map(h => {
      const item = el("article", null, "mod-card");
      item.append(el("strong", h.action + " · " + h.name), el("p", (h.previousVersion && h.previousVersion !== h.version ? h.previousVersion + " → " : "") + h.version + " · " + date(h.createdAt)), el("p", h.note, "mod-instructions"), el("small", h.actorName || "URF Leadership", "muted")); return item;
    });
    $("mod-history").replaceChildren(...(entries.length ? entries : [el("p","No updates recorded yet.","muted")]));
  }
  async function refresh() {
    const token = generation, seq = ++sequence;
    if (!current(token)) return;
    $("mod-refresh").disabled = true; status("Loading approved mods…");
    try {
      const data = await call({operation:"modsList"});
      if (!current(token) || seq !== sequence) return;
      mods = data.mods || []; history = data.history || []; scopes = data.scopes || []; render(); status("");
    } catch (error) {
      if (!current(token) || seq !== sequence) return;
      mods = []; history = []; scopes = []; closeEditor(); render();
      status(error?.code === "functions/permission-denied" ? "Approved URF membership is required." : "Mod Center unavailable. Please refresh or contact leadership.");
    } finally { if (current(token) && seq === sequence) $("mod-refresh").disabled = false; }
  }
  function open() { if (!uid || auth.currentUser?.uid !== uid) return false; refresh(); return true; }
  function openEditor(m = null) {
    if (busy || !scopes.includes(m?.game || $("mod-game").value)) return;
    closeEditor(); edit = m;
    for (const option of field("game").options) option.disabled = !scopes.includes(option.value);
    for (const k of keys) if (m && k !== "changeNote") field(k).value = m[k] ?? "";
    if (!m) field("game").value = $("mod-game").value;
    $("mod-editor-title").textContent = m ? (m.archived ? "Restore mod" : "Edit mod") : "Add approved mod";
    $("mod-editor").hidden = false; field("name").focus();
  }
  function setBusy(value) {
    busy = value;
    for (const b of $("mod-form").querySelectorAll("button")) b.disabled = value;
    render();
  }
  async function mutate(input) {
    const token = generation;
    if (!current(token) || busy) return;
    setBusy(true); status("Saving…");
    try {
      await call(input);
      if (!current(token)) return;
      closeEditor(); await refresh(); if (current(token) && !$("mod-status").textContent) status("Changes saved.");
    } catch (error) { if (current(token)) status(error?.message || "Unable to save changes."); }
    finally { if (current(token)) setBusy(false); }
  }
  function archive(m) {
    if (busy) return;
    const note = window.prompt("Archive " + m.name + "? Enter a reason. Its download will be removed from the active catalog and its history retained.");
    if (note?.trim()) mutate({operation:"modsArchive", id:m.id, revision:m.revision, note:note.trim()});
  }
  $("mod-form").addEventListener("submit", event => {
    event.preventDefault();
    const mod = Object.fromEntries(keys.map(k => [k, field(k).value.trim()]));
    mod.loadOrder = Number(mod.loadOrder);
    mutate({operation:"modsSave", ...(edit ? {id:edit.id, revision:edit.revision} : {}), mod});
  });
  $("mod-add").addEventListener("click", () => openEditor());
  $("mod-cancel").addEventListener("click", closeEditor);
  $("mod-refresh").addEventListener("click", refresh);
  $("mod-game").addEventListener("change", () => {closeEditor(); render();});
  $("mod-requirement").addEventListener("change", render);
  return {reset, authorize, open};
}
