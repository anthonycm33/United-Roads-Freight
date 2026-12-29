// Driver recognition UI. All access, decisions and duplicate checks are server-side.
export function createAwardsHub({auth, manageLeadership}) {
  const $=id=>document.getElementById(id), put=(id,value)=>{$(id).textContent=value;};
  const make=(tag,value,cls)=>{const el=document.createElement(tag);if(value!=null)el.textContent=value;if(cls)el.className=cls;return el;};
  const call=async data=>(await manageLeadership(data)).data;
  const date=value=>value?new Date(value).toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"}):"";
  const message=e=>e?.message || "Unable to complete the request. Try again.";
  let generation=0, mySeq=0, listSeq=0, leader="", canReview=false, busy=false, records=[], catalog=[], drivers=[], editing=null;
  const valid=(token,uid)=>generation===token && auth.currentUser?.uid===uid;
  const authorized=()=>!!leader && auth.currentUser?.uid===leader;
  const currentMonth=()=>{const now=new Date();return now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0");};
  function setBusy(value){
    busy=value;
    for(const id of ["award-refresh","award-submit","award-review-save","award-review-cancel","award-filter-driver","award-filter-status"])$(id).disabled=value;
    $("award-records").querySelectorAll("button").forEach(b=>b.disabled=value);
  }
  function reset(){
    generation++;mySeq++;listSeq++;leader="";canReview=false;records=[];catalog=[];drivers=[];editing=null;
    $("award-management-nav").style.display="none";$("award-submit-mode").hidden=true;$("award-review-form").hidden=true;$("award-nomination-form").reset();$("award-review-form").reset();
    for(const id of ["award-personal-list","award-catalog","award-records","award-member","award-type","award-filter-driver"])$(id).replaceChildren();
    for(const id of ["award-personal-status","award-list-status","award-management-access","award-summary"])put(id,"");
    put("profile-award-count","Checking…");setBusy(false);
  }
  function setLeadership(user,record){
    if(auth.currentUser?.uid!==user?.uid)return;
    leader=typeof record?.role==="string" && record.role?user.uid:"";
    $("award-management-nav").style.display=leader?"inline-block":"none";
  }
  function renderMine(data){
    const own=Array.isArray(data.awards)?data.awards:[], options=Array.isArray(data.catalog)?data.catalog:[];
    const list=$("award-personal-list");list.replaceChildren();
    put("profile-award-count",String(own.length));
    put("award-personal-status",own.length===1?"1 award earned":own.length+" awards earned");
    if(!own.length)list.append(make("p","No awards issued yet. Watch this page for your company achievements.","muted"));
    for(const award of own){
      const el=make("article",null,"award-card");
      const symbol=award.category==="Mileage"?"🏅":award.category==="Service"?"🎖️":"🏆";
      el.append(make("div",symbol,"award-symbol"),make("strong",award.title),make("small",[award.category,award.period,date(award.issuedAt)].filter(Boolean).join(" · "),"muted"),make("p",award.reason||"Awarded by URF leadership.","muted"));list.append(el);
    }
    const container=$("award-catalog");container.replaceChildren();
    for(const type of ["Performance","Mileage","Service"]){
      const details=make("details",null,"award-catalog-group");details.append(make("summary",type+" awards"));
      for(const a of options.filter(a=>a.category===type)){const line=make("div",null,"award-catalog-item");line.append(make("strong",a.title),make("p",a.criteria,"muted"));details.append(line);}
      container.append(details);
    }
  }
  async function loadMine(uid=auth.currentUser?.uid){
    if(!uid || auth.currentUser?.uid!==uid)return;
    const token=generation,seq=++mySeq;put("award-personal-status","Loading achievements…");
    try{const result=await call({operation:"awardsMine"});if(!valid(token,uid)||seq!==mySeq)return;renderMine(result);}
    catch(e){if(valid(token,uid)&&seq===mySeq){put("profile-award-count","Unavailable");put("award-personal-status",message(e));}}
  }
  function fillSelect(el,options,placeholder,selected=""){
    el.replaceChildren(new Option(placeholder,""));
    for(const item of options)el.append(new Option(item.label,item.value));
    el.value=selected;if(el.selectedIndex<0)el.value="";
  }
  function memberOptions(){return drivers.map(d=>({label:[d.name,d.driverNumber].filter(Boolean).join(" · "),value:d.docId}));}
  function updateAwardType(){
    const award=catalog.find(a=>a.code===$("award-type").value);
    $("award-period-field").hidden=!award?.repeatable;$("award-period").required=!!award?.repeatable;$("award-period").disabled=!award?.repeatable;
    if(award?.repeatable && !$("award-period").value)$("award-period").value=currentMonth();
    put("award-criteria",award?award.criteria+(award.category==="Mileage"||award.category==="Service"?" Leadership must verify eligibility before issuing.":""):"Choose an award to see its criteria.");
  }
  function renderRecords(){
    const status=$("award-filter-status").value;
    const data=records.filter(a=>!status||a.status===status);
    const out=$("award-records");out.replaceChildren();
    put("award-summary",records.length+" records loaded · "+records.filter(a=>a.status==="Pending").length+" pending · "+records.filter(a=>a.status==="Issued").length+" issued");
    if(!data.length){out.append(make("p","No award records match this selection.","muted"));return;}
    for(const record of data){
      const article=make("article",null,"award-record");
      const heading=make("div",null,"award-record-heading"), title=make("div");
      title.append(make("strong",record.title),make("small",[record.driverName,record.driverNumber,record.period].filter(Boolean).join(" · "),"muted"));const state=make("span",record.status,"award-state");state.dataset.status=record.status;heading.append(title,state);article.append(heading,make("p",record.reason,"muted"));
      if(record.issuedAt)article.append(make("small","Issued "+date(record.issuedAt),"muted"));
      if(record.events?.length){
        const details=make("details",null,"award-record-history");details.append(make("summary","Review history ("+record.events.length+")"));
        for(const e of [...record.events].reverse()){const line=make("div",null,"award-history-line");line.append(make("strong",e.action+" · "+e.actorName),make("small",date(e.at),"muted"));if(e.note)line.append(make("p",e.note,"muted"));details.append(line);}article.append(details);
      }
      if(canReview && ["Pending","Issued"].includes(record.status)){
        const actions=make("div",null,"award-actions");
        for(const [action,label] of (record.status==="Pending"?[["approve","Approve"],["deny","Deny"]]:[["revoke","Revoke"]])){
          const b=make("button",label,action==="approve"?"":"secondary");b.type="button";b.disabled=busy;b.addEventListener("click",()=>openReview(record,action));actions.append(b);
        }
        article.append(actions);
      }
      out.append(article);
    }
  }
  async function load(){
    if(!authorized())return false;
    const uid=leader,token=generation,seq=++listSeq,filter=$("award-filter-driver").value;
    const previousMember=$("award-member").value,previousType=$("award-type").value;
    setBusy(true);put("award-list-status","Loading award records…");
    try{
      const result=await call({operation:"awardsList",driverDocId:filter});
      if(!valid(token,uid)||seq!==listSeq)return false;
      canReview=result.canReview===true;records=Array.isArray(result.awards)?result.awards:[];drivers=Array.isArray(result.drivers)?result.drivers:[];catalog=Array.isArray(result.catalog)?result.catalog:[];
      fillSelect($("award-member"),memberOptions(),"Select a Driver Hub member",previousMember);
      fillSelect($("award-filter-driver"),memberOptions(),"All members (latest 250)",filter);
      fillSelect($("award-type"),catalog.filter(a=>!a.code.startsWith("referral-")).map(a=>({value:a.code,label:a.category+" · "+a.title})),"Select an award",previousType);
      $("award-submit-mode").hidden=!canReview;$("award-mode").value="nominate";
      put("award-management-access",canReview?"Nominate, issue, approve, deny or revoke awards.":"Nominate awards for review by authorized leadership.");
      updateAwardType();renderRecords();put("award-list-status",result.recentOnly?"Showing up to 250 latest records. Select a member to view their full award history.":"Showing this member’s full award history.");return true;
    }catch(e){if(valid(token,uid)&&seq===listSeq){canReview=false;records=[];drivers=[];catalog=[];renderRecords();put("award-list-status",message(e));}return false;}
    finally{if(valid(token,uid)&&seq===listSeq)setBusy(false);}
  }
  function openReview(record,action){
    if(!authorized()||!canReview||busy)return;
    editing={id:record.id,revision:record.revision,action};$("award-review-form").hidden=false;
    put("award-review-title",action.charAt(0).toUpperCase()+action.slice(1)+" · "+record.title+" — "+record.driverName);
    $("award-review-note").value="";$("award-review-note").required=action!=="approve";
    $("award-review-save").textContent=action.charAt(0).toUpperCase()+action.slice(1);
    $("award-review-form").scrollIntoView({block:"nearest"});$("award-review-note").focus();
  }
  function closeReview(){editing=null;$("award-review-form").hidden=true;}
  async function save(payload){
    if(!authorized()||busy)return;
    const uid=leader,token=generation;setBusy(true);put("award-list-status","Saving award…");
    try{
      const result=await call(payload);if(!valid(token,uid))return;
      closeReview();$("award-nomination-form").reset();const refreshed=await load();
      if(valid(token,uid)){put("award-list-status",(result.message||"Saved.")+(refreshed?"":" Refresh the list to confirm."));loadMine(uid);}
    }catch(e){if(valid(token,uid)){put("award-list-status",message(e));setBusy(false);}}
  }
  $("award-type").addEventListener("change",updateAwardType);
  $("award-refresh").addEventListener("click",()=>{if(!busy)load();});
  $("award-filter-driver").addEventListener("change",()=>{if(!busy)load();});
  $("award-filter-status").addEventListener("change",renderRecords);
  $("award-personal-refresh").addEventListener("click",()=>loadMine());
  $("award-review-cancel").addEventListener("click",closeReview);
  $("award-nomination-form").addEventListener("submit",event=>{event.preventDefault();save({operation:"awardsSubmit",driverDocId:$("award-member").value,awardCode:$("award-type").value,period:$("award-period").value,reason:$("award-reason").value,mode:canReview?$("award-mode").value:"nominate"});});
  $("award-review-form").addEventListener("submit",event=>{event.preventDefault();if(!editing||!canReview)return;save({operation:"awardsReview",...editing,note:$("award-review-note").value});});
  return {reset,setLeadership,loadMine,open(){if(!authorized())return false;if(!busy)load();return true;}};
}
