export function createModHub({auth, manageLeadership}) {
  const $ = id => document.getElementById(id);
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const status = message => { $("mod-status").textContent = message; };
  const call = async input => (await manageLeadership(input)).data;
  let uid = "", generation = 0, sequence = 0, mods = [], history = [], scopes = [], edit = null, busy = false, loaded = false;
  // Link is configured through the existing authenticated mod catalog, never committed to GitHub.
  const FOLDER_NAME = "URF Official Server Mods (Google Drive)";
  const COMPANY_FILES = [
    {name:"URF Official Fleet Pack",filename:"URF_Official_Fleet_Pack_V1.0.scs",version:"1.0",size:"5.9 MB"},
    {name:"URF Recruitment Fleet 9001 / 91001",filename:"URF_Recruitment_Fleet_9001_91001_V0.3.scs",version:"0.3",size:"683 KB"},
    {name:"URF Custom Floor Mats",filename:"URF_Custom_Floor_Mats.scs",version:"Not specified",size:"203 KB"},
    {name:"URF Custom Truck Mudflaps",filename:"URF_Custom_Truck_Mudflaps.scs",version:"Not specified",size:"373 KB"},
    {name:"URF Custom Trailer Mudflaps",filename:"URF_Custom_Trailer_Mudflaps.scs",version:"Not specified",size:"379 KB"}
  ];
  const isFolder = m => m.game === "ATS" && m.name === FOLDER_NAME;
  const isConnectionSetting = m => m.game === "ATS" && m.name === "URF Official ATS Convoy (Connection Settings)";
  function folderUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && url.hostname === "drive.google.com" && !url.port && !url.username && !url.password
        && /^\/drive\/folders\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return url.href;
    } catch (_) {}
    return "";
  }
  const folderEntry = () => mods.filter(isFolder).sort((a,b)=>Number(a.archived)-Number(b.archived)||String(b.updatedAt||"").localeCompare(String(a.updatedAt||"")))[0];
  const current = token => token === generation && !!uid && auth.currentUser?.uid === uid;
  const field = name => $("mod-form").elements.namedItem(name);
  const keys = ["name","game","requirement","version","gameVersion","convoy","downloadUrl","loadOrder","instructions","description","changeNote"];
  const actionPanel = el("div",null,"mod-card");
  actionPanel.hidden = true;
  actionPanel.setAttribute("aria-labelledby","mod-action-heading");
  $("mod-status").after(actionPanel);
  function closeAction() { actionPanel.hidden = true; actionPanel.replaceChildren(); }
  function closeEditor() { edit = null; $("mod-form").reset(); $("mod-editor").hidden = true; }
  function openAction({title,description,label,value="",type="text",maxLength,submitLabel,onSubmit}) {
    closeEditor(); closeAction();
    const heading = el("h3",title); heading.id = "mod-action-heading";
    const form = el("form");
    const labelNode = el("label",label);
    const input = el("input"); input.type=type; input.value=value; input.required=true; input.maxLength=maxLength; input.autocomplete="off";
    labelNode.append(input);
    const feedback = el("p",null,"status"); feedback.setAttribute("role","status");
    const actions = el("div",null,"mod-actions");
    const submit = el("button",submitLabel); submit.type="submit";
    const cancel = button("Cancel",closeAction);
    actions.append(submit,cancel); form.append(labelNode,feedback,actions);
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      if (busy || !current(generation)) return;
      feedback.textContent="";
      const result = await onSubmit(input.value.trim());
      if (!actionPanel.hidden && result) feedback.textContent=result;
    });
    actionPanel.append(heading,el("p",description,"muted"),form);
    actionPanel.hidden=false;
    actionPanel.scrollIntoView({block:"center",behavior:"smooth"});
    input.focus({preventScroll:true});
  }
  function reset() {
    generation++; sequence++; uid = ""; mods = []; history = []; scopes = []; busy = false; loaded = false; $("company-file-section").hidden = true; $("company-file-list").replaceChildren(); $("company-folder-actions").replaceChildren();
    $("mod-nav").hidden = true; $("overview-download-link").hidden = true; $("mod-archive-filter-label").hidden = true; $("mod-add").hidden = true; $("mod-add").disabled = true; $("mod-refresh").disabled = false;
    $("mod-list").replaceChildren(); $("mod-history").replaceChildren(); $("mod-game").value = "ATS"; $("mod-requirement").value = ""; $("mod-search").value = ""; $("mod-convoy-filter").value = ""; $("mod-archive-filter").value = "active"; $("mod-match-count").textContent = ""; for (const id of ["mod-total","mod-required-total","mod-optional-total","mod-tested-total"]) $(id).textContent = "—";
    closeEditor(); closeAction(); for (const b of $("mod-form").querySelectorAll("button")) b.disabled = false; status("");
  }
  function authorize(user) {
    if (auth.currentUser?.uid !== user?.uid) return;
    uid = user.uid; $("mod-nav").hidden = false; $("overview-download-link").hidden = false;
  }
  function button(label, action) {
    const node = el("button", label, "secondary"); node.type = "button"; node.disabled = busy;
    node.addEventListener("click", action); return node;
  }
  function date(value) { return value ? new Date(value).toLocaleDateString() : "Date unavailable"; }
  function editFolder() {
    if (!loaded || busy || !scopes.includes("ATS") || !current(generation)) return;
    const existing = folderEntry();
    openAction({title:"Google Drive company folder",description:"Keep the folder restricted in Google Drive and grant access to approved drivers.",label:"Google Drive sharing link",value:existing?.downloadUrl||"",type:"url",maxLength:2000,submitLabel:"Save folder link",onSubmit:async input=>{
      const url=folderUrl(input);
      if (!url) return "Enter a valid https://drive.google.com/drive/folders/… link.";
      if (!scopes.includes("ATS")) return "You no longer have access to manage ATS downloads.";
      const mod = {name:FOLDER_NAME,game:"ATS",requirement:"Optional",version:"Folder",gameVersion:"Not applicable",convoy:"Not tested",downloadUrl:url,loadOrder:9999,
        instructions:"Open the shared Drive folder and select the approved .scs files. Google Drive controls file access.",description:"Official company file folder (not a load-order item).",changeNote:"Updated official ATS company download folder."};
      return await mutate({operation:"modsSave",...(existing?{id:existing.id,revision:existing.revision}:{}),mod});
    }});
  }
  function renderCompanyFiles(game,search) {
    const section = $("company-file-section"), actions = $("company-folder-actions");
    section.hidden = game !== "ATS" || !loaded;
    actions.replaceChildren();
    if (section.hidden) { $("company-file-list").replaceChildren(); return; }
    const folder = folderEntry(), url = folder && !folder.archived ? folderUrl(folder.downloadUrl) : "";
    if (url) {
      const link = el("a","Open Google Drive — all five mods ↗","mod-download");
      link.href=url; link.target="_blank"; link.rel="noopener noreferrer"; actions.append(link);
    } else actions.append(el("p","The company download folder has not been configured. Contact Operations.","muted"));
    if (scopes.includes("ATS")) {
      actions.append(button(url?"Change folder link":"Set Google Drive folder link",editFolder));
      if (folder && !folder.archived) actions.append(button("Archive folder link",()=>archive(folder)));
    }
    const rows = COMPANY_FILES.filter(item=>!search || [item.name,item.filename,item.version].some(x=>String(x||"").toLowerCase().includes(search)));
    const cards = rows.map(item=>{
      const card=el("article",null,"mod-card");
      card.append(el("h3",item.name),el("p",item.filename,"muted"));
      const meta=el("div",null,"mod-meta");
      for (const value of ["Version "+item.version,item.size,"Convoy status not verified"]) meta.append(el("span",value));
      card.append(meta);
      return card;
    });
    $("company-file-list").replaceChildren(...(cards.length?cards:[el("p","No company files match your search.","muted")]));
  }
  function render() {
    const game = $("mod-game").value, requirement = $("mod-requirement").value;
    const manageable = scopes.includes(game);
    $("mod-add").hidden = !manageable; $("mod-add").disabled = busy;
    $("mod-archive-filter-label").hidden = !manageable;
    if (!manageable) $("mod-archive-filter").value = "active";
    const search = $("mod-search").value.trim().toLowerCase(), convoy = $("mod-convoy-filter").value, archiveFilter = $("mod-archive-filter").value;
    renderCompanyFiles(game,search);
    const published = mods.filter(m => m.game === game && !m.archived && !isFolder(m) && !isConnectionSetting(m));
    const counts = {"mod-total":published.length,"mod-required-total":published.filter(m=>m.requirement==="Required").length,"mod-optional-total":published.filter(m=>m.requirement==="Optional").length,"mod-tested-total":published.filter(m=>m.convoy==="Tested compatible").length};
    for (const [id,value] of Object.entries(counts)) $(id).textContent = loaded ? String(value) : "—";
    const rows = mods.filter(m => !isFolder(m) && !isConnectionSetting(m) && m.game === game && (!requirement || m.requirement === requirement) && (!convoy || m.convoy === convoy)
      && (archiveFilter === "all" || (archiveFilter === "archived" ? m.archived : !m.archived))
      && (!search || [m.name,m.description,m.version,m.gameVersion].some(value=>String(value||"").toLowerCase().includes(search))))
      .sort((a,b) => a.archived-b.archived || a.loadOrder-b.loadOrder || a.name.localeCompare(b.name));
    $("mod-match-count").textContent = loaded ? rows.length+" matching download"+(rows.length===1?"":"s") : "";
    const cards = rows.map(m => {
      const card = el("article", null, "mod-card");
      card.dataset.convoy = m.convoy; card.dataset.archived = String(!!m.archived);
      const heading = el("h3", m.name); card.append(heading);
      const meta = el("div", null, "mod-meta");
      for (const text of [m.archived ? "Archived" : m.requirement, "Priority " + m.loadOrder, "Version " + m.version, game + " " + m.gameVersion, m.convoy]) meta.append(el("span", text));
      card.append(meta, el("p", m.description || ""), el("p", "Updated " + date(m.updatedAt), "muted"));
      if (m.convoy !== "Tested compatible") card.append(el("p", m.convoy==="Not compatible" ? "Do not enable for company Convoy sessions." : "Convoy compatibility has not been verified.", "muted"));
      const details = el("details"); details.append(el("summary", "Installation instructions"), el("p", m.instructions, "mod-instructions")); card.append(details);
      const actions = el("div", null, "mod-actions");
      if (!m.archived) {
        try {
          const url = new URL(m.downloadUrl);
          if (url.protocol === "https:" && !url.username && !url.password) {
            const link = el("a", "Open authorized download ↗", "mod-download"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
          }
        } catch (_) {}
      }
      if (manageable) {
        actions.append(button(m.archived ? "Edit & restore" : "Edit", () => openEditor(m)));
        if (!m.archived) actions.append(button("Archive", () => archive(m)));
      }
      card.append(actions); return card;
    });
    $("mod-list").replaceChildren(...(cards.length ? cards : [el("p",loaded?"No downloads match this selection.":"Downloads are not available yet.","muted")]));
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
      mods = data.mods || []; history = data.history || []; scopes = data.scopes || []; loaded = true; render(); status("");
    } catch (error) {
      if (!current(token) || seq !== sequence) return;
      mods = []; history = []; scopes = []; loaded = false; closeEditor(); closeAction(); render();
      status(error?.code === "functions/permission-denied" ? "Approved URF membership is required." : "Mod Center unavailable. Please refresh or contact leadership.");
    } finally { if (current(token) && seq === sequence) $("mod-refresh").disabled = false; }
  }
  function open() { if (!uid || auth.currentUser?.uid !== uid) return false; refresh(); return true; }
  function openEditor(m = null) {
    if (busy || !scopes.includes(m?.game || $("mod-game").value)) return;
    closeEditor(); closeAction(); edit = m;
    for (const option of field("game").options) option.disabled = !scopes.includes(option.value);
    for (const k of keys) if (m && k !== "changeNote") field(k).value = m[k] ?? "";
    if (!m) field("game").value = $("mod-game").value;
    $("mod-editor-title").textContent = m ? (m.archived ? "Restore mod" : "Edit mod") : "Add approved mod";
    $("mod-editor").hidden = false; field("name").focus();
  }
  function setBusy(value) {
    busy = value;
    for (const b of $("mod-form").querySelectorAll("button")) b.disabled = value;
    for (const b of actionPanel.querySelectorAll("button")) b.disabled = value;
    render();
  }
  async function mutate(input) {
    const token = generation;
    if (!current(token) || busy) return;
    setBusy(true); status("Saving…");
    try {
      await call(input);
      if (!current(token)) return;
      closeEditor(); closeAction(); await refresh(); if (current(token) && !$("mod-status").textContent) status("Changes saved."); return "";
    } catch (error) { if (current(token)) {const message=error?.message || "Unable to save changes.";status(message);return message;} }
    finally { if (current(token)) setBusy(false); }
  }
  function archive(m) {
    if (busy || !loaded || !current(generation) || !scopes.includes(m.game) || m.archived) return;
    openAction({title:"Remove "+m.name+" from active downloads?",description:"The listing will be archived, not permanently deleted. Its download will no longer appear for drivers and its history will be retained.",label:"Archive reason",value:m.game==="ATS" && m.name==="URF Official Mods"?"Replaced by Google Drive Company Download Center":"",maxLength:500,submitLabel:"Confirm archive",onSubmit:async note=>{
      if (!note) return "Enter an archive reason.";
      if (!scopes.includes(m.game)) return "You no longer have access to manage these downloads.";
      return await mutate({operation:"modsArchive",id:m.id,revision:m.revision,note});
    }});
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
  $("mod-game").addEventListener("change", () => {closeEditor(); closeAction(); $("mod-archive-filter").value = "active"; render();});
  $("mod-requirement").addEventListener("change", render);
  $("mod-search").addEventListener("input", render);
  $("mod-convoy-filter").addEventListener("change", render);
  $("mod-archive-filter").addEventListener("change", render);
  return {reset, authorize, open};
}
