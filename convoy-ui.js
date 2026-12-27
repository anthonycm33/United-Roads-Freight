// Server details are kept as an internal ATS catalog record so existing member and
// ATS management authorization remain authoritative; no public URL/ID is committed.
export function createConvoyHub({auth, manageLeadership}) {
  const $=id=>document.getElementById(id);
  const NAME="URF Official ATS Convoy (Connection Settings)";
  const validId=value=>/^[0-9]{15,22}$/.test(String(value||"").trim());
  let uid="",generation=0,sequence=0,entry=null,scopes=[],busy=false,ready=false;
  const current=(token,seq=sequence)=>token===generation&&seq===sequence&&!!uid&&auth.currentUser?.uid===uid;
  const message=text=>{$("urf-convoy-message").textContent=text;};
  const setControls=()=>{
    const id=entry&&!entry.archived&&validId(entry.description)?entry.description.trim():"";
    $("urf-convoy-id").value=id;
    const overviewButton=$("overview-convoy-join");if(overviewButton)overviewButton.hidden=!uid;
    $("urf-convoy-connect").hidden=!id;
    $("urf-convoy-join").hidden=!id;
    $("urf-convoy-settings").hidden=!ready||!scopes.includes("ATS");
    $("urf-convoy-edit").textContent=id?"Update official Convoy Search ID":"Set official Convoy Search ID";
    $("urf-convoy-edit").disabled=busy;
    $("urf-convoy-save").disabled=busy;
    $("urf-convoy-refresh").disabled=busy;
    if(!scopes.includes("ATS")){ $("urf-convoy-form").hidden=true; $("urf-convoy-input").value=""; }
  };
  function reset(){
    generation++;sequence++;uid="";entry=null;scopes=[];busy=false;ready=false;
    $("urf-convoy-card").hidden=true;$("urf-convoy-form").hidden=true;$("urf-convoy-input").value="";
    message("");setControls();
  }
  function authorize(user){
    if(!user?.uid||auth.currentUser?.uid!==user.uid)return;
    uid=user.uid;$("urf-convoy-card").hidden=false;setControls();refresh();
  }
  async function refresh(){
    if(!uid||auth.currentUser?.uid!==uid||busy)return;
    const token=generation,seq=++sequence;
    message("Checking connection details…");
    $("urf-convoy-refresh").disabled=true;
    try{
      const {data}=await manageLeadership({operation:"modsList"});
      if(!current(token,seq))return;
      const matching=(data.mods||[]).filter(m=>m.game==="ATS"&&m.name===NAME);
      entry=matching.sort((a,b)=>Number(a.archived)-Number(b.archived)||String(b.updatedAt||"").localeCompare(String(a.updatedAt||"")))[0]||null;
      scopes=data.scopes||[];ready=true;setControls();
      message(entry&&!entry.archived&&validId(entry.description)?"Ready to launch ATS.":"Official session details have not been configured. Contact ATS Operations.");
    }catch(error){
      if(!current(token,seq))return;
      entry=null;scopes=[];ready=false;setControls();message("Unable to load official server details. Refresh to try again.");
    }finally{if(current(token,seq))$("urf-convoy-refresh").disabled=false;}
  }
  function edit(){
    if(!ready||busy||!scopes.includes("ATS")||!current(generation))return;
    $("urf-convoy-form").hidden=false;$("urf-convoy-input").value=entry&&validId(entry.description)?entry.description.trim():"";$("urf-convoy-input").focus();
  }
  async function save(event){
    event.preventDefault();
    if(!ready||busy||!scopes.includes("ATS")||!current(generation))return;
    const id=$("urf-convoy-input").value.trim();
    if(!validId(id)){message("Enter the numeric Session Search ID, without port suffix or server password.");return;}
    const token=generation;
    busy=true;setControls();message("Saving official server details…");
    try{
      const mod={name:NAME,game:"ATS",requirement:"Optional",version:"Connection settings",gameVersion:"Not applicable",convoy:"Not tested",downloadUrl:"https://store.steampowered.com/app/270880/",loadOrder:9999,instructions:"Internal connection setting; not a mod or load-order item.",description:id,changeNote:"Updated official ATS Convoy connection details."};
      await manageLeadership({operation:"modsSave",...(entry?{id:entry.id,revision:entry.revision}:{}),mod});
      if(!current(token))return;
      $("urf-convoy-form").hidden=true;$("urf-convoy-input").value="";busy=false;await refresh();
    }catch(error){if(current(token))message(error?.message||"Could not save server details.");}
    finally{if(current(token)){busy=false;setControls();}}
  }
  async function copy(){
    if(!current(generation)||!entry||entry.archived||!validId(entry.description))return false;
    const id=entry.description.trim(),token=generation;
    try{
      if(!navigator.clipboard?.writeText)throw Error("Clipboard unavailable");
      await navigator.clipboard.writeText(id);if(!current(token))return false;message("Search ID copied. Paste it into ATS Convoy Lobby search.");return true;
    }catch(error){
      if(!current(token))return false;
      $("urf-convoy-id").focus();$("urf-convoy-id").select();message("Automatic copy unavailable. Press Ctrl+C to copy the selected ID.");return false;
    }
  }
  $("urf-convoy-join").addEventListener("click",event=>{
    if(!current(generation)||!entry||entry.archived||!validId(entry.description)){event.preventDefault();return;}
    // A real link handles launch; clipboard is best-effort and the ID remains visible as fallback.
    copy();
  });
  $("overview-convoy-join")?.addEventListener("click",event=>{
    if(!current(generation)){event.preventDefault();return;}
    if(!entry||entry.archived||!validId(entry.description)){
      event.preventDefault();
      document.querySelector('.dashboard-nav [data-view="convoys"]')?.click();
      return;
    }
    // Keep the overview minimal; display connection details only if clipboard fails.
    const token=generation;
    copy().then(ok=>{
      if(!ok&&current(token)){
        document.querySelector('.dashboard-nav [data-view="convoys"]')?.click();
        $("urf-convoy-id").focus();$("urf-convoy-id").select();
      }
    });
  });
  $("urf-convoy-copy").addEventListener("click",copy);
  $("urf-convoy-refresh").addEventListener("click",refresh);
  $("urf-convoy-edit").addEventListener("click",edit);
  $("urf-convoy-cancel").addEventListener("click",()=>{$("urf-convoy-form").hidden=true;$("urf-convoy-input").value="";});
  $("urf-convoy-form").addEventListener("submit",save);
  return {reset,authorize,refresh};
}
