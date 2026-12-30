export function createPerformanceHub({auth,manageLeadership}){
 const $=id=>document.getElementById("performance-"+id);
 const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
 const format=(value,unit="")=>value===null||value===undefined?"Not available":Number(value).toLocaleString(undefined,{maximumFractionDigits:1})+(unit?" "+unit:"");
 const currency=(v,c)=>v===null||v===undefined?"Not available":new Intl.NumberFormat(undefined,{style:"currency",currency:c,maximumFractionDigits:0}).format(v);
 const time=v=>v?new Date(v).toLocaleString():"Not recorded";
 let uid="",generation=0,sequence=0,members=[],ownId="",selected="";
 const current=(g,s,u)=>g===generation&&s===sequence&&u===uid&&u===auth.currentUser?.uid;
 const call=async data=>(await manageLeadership(data)).data;
 function reset(){
  generation++;sequence++;uid="";members=[];ownId="";selected="";
  $("nav").hidden=true;$("scope").hidden=true;$("person").replaceChildren();$("metrics").replaceChildren();
  $("selector").replaceChildren();$("status").textContent="";$("refresh").disabled=false;
 }
 function authorize(user,allowed){uid=allowed?user.uid:"";$("nav").hidden=!uid;}
 function tile(parent,label,value,detail){
  const card=el("article",undefined,"dash-card performance-tile");
  card.append(el("h3",label),el("strong",value,"performance-value"));
  if(detail)card.append(el("p",detail));parent.append(card);return card;
 }
 const empty=s=>s?.restricted?"Not in your access scope":"Unavailable";
 function render(data){
  const m=data.member,person=$("person"),grid=$("metrics");person.replaceChildren();grid.replaceChildren();
  person.append(el("h3",m.name),el("p",[m.employeeId||"ID not assigned",m.rank||"Rank not assigned",m.department||"Department not assigned",m.status].filter(Boolean).join(" · ")));
  const stats=data.stats;
  const period=stats?.period?new Date(stats.period+"-01T12:00:00").toLocaleDateString(undefined,{month:"long",year:"numeric"}):"Period not recorded";
  const header=el("article",undefined,"dash-card performance-wide");
  header.append(el("h3","Trucky driving statistics"),el("p",stats?.state==="verified"?period+" · Last synced: "+time(stats.updatedAt):stats?.state==="unverified"?"No verified Trucky statistics yet. Link your Trucky account in My Profile and wait for a successful sync.":"Trucky statistics could not be loaded."));
  if(stats?.state==="verified"){
   const p=el("div",undefined,"performance-games");
   for(const [title,g,unit,c] of [["American Truck Simulator",stats.ats,"mi","USD"],["Euro Truck Simulator 2",stats.ets2,"km","EUR"]]){
    const game=el("div",undefined,"performance-game");game.append(el("h4",title),el("strong",format(g.distance,unit),"performance-value"),el("p",format(g.deliveries)+" deliveries"),el("p","In-game revenue: "+currency(g.revenue,c)));p.append(game);
   }
   header.append(p,el("p","Combined deliveries: "+format(stats.deliveries)));
  }
  grid.append(header);
  const t=data.training;
  const training=tile(grid,"Training & orientation",t&&!t.restricted?t.orientation:empty(t),t&&!t.restricted?t.status:"");
  if(t&&!t.restricted){
   training.append(el("p","Recorded progress: "+(t.progress===null?"Not available":t.progress+"%")));
   if(t.progress!==null){const bar=el("progress");bar.max=100;bar.value=t.progress;bar.setAttribute("aria-label","Recorded training progress");training.append(bar);}
   if(t.clearedAt)training.append(el("p","Cleared: "+time(t.clearedAt)));
  }
  const hb=data.handbook;
  tile(grid,"Company handbook",!hb||hb.restricted?empty(hb):hb.state==="unpublished"?"Not published":hb.state,hb?.version?"Version "+hb.version+(hb.acknowledgedAt?" · "+time(hb.acknowledgedAt):""):"");
  const f=data.fleet,fc=tile(grid,"Assigned fleet",Array.isArray(f)?format(f.length)+" units":empty(f));
  if(Array.isArray(f))for(const a of f)fc.append(el("p",[a.type,a.number,a.model].filter(Boolean).join(" · ")));
  const a=data.awards,ac=tile(grid,"Awards & recognition",!a||a.restricted?empty(a):format(a.count)+" issued");
  for(const award of a?.recent||[])ac.append(el("p",award.title+(award.issuedAt?" · "+new Date(award.issuedAt).toLocaleDateString():"")));
  const r=data.referrals;tile(grid,"Qualified referrals",!r||r.restricted?empty(r):format(r.qualified),"Lifetime verified referrals.");
  tile(grid,"Convoy attendance","Not tracked","A verified attendance tracking system is not connected.");
 }
 function renderSelector(){
  $("selector").replaceChildren();
  for(const m of members){const opt=el("option",m.name+(m.employeeId?" · "+m.employeeId:"")+(m.id===ownId?" (My dashboard)":""));opt.value=m.id;$("selector").append(opt);}
  $("selector").value=selected;
 }
 async function loadDetail(){
  if(!uid||!selected||uid!==auth.currentUser?.uid)return;
  const g=generation,s=++sequence,u=uid,id=selected;
  $("person").replaceChildren();$("metrics").replaceChildren();$("status").textContent="Loading performance dashboard…";$("refresh").disabled=true;
  try{const d=await call({operation:"performanceDetail",driverDocId:id});if(!current(g,s,u))return;render(d);$("status").textContent="Dashboard loaded.";}
  catch(e){if(current(g,s,u))$("status").textContent=e?.message||"Unable to load dashboard.";}
  finally{if(current(g,s,u))$("refresh").disabled=false;}
 }
 async function open(){
  if(!uid||uid!==auth.currentUser?.uid)return;
  const g=generation,s=++sequence,u=uid;
  $("person").replaceChildren();$("metrics").replaceChildren();$("scope").hidden=true;$("status").textContent="Checking access…";$("refresh").disabled=true;
  try{
   const res=await call({operation:"performanceRoster"});if(!current(g,s,u))return;
   members=res.members||[];ownId=res.ownId;selected=members.some(m=>m.id===selected)?selected:ownId;
   $("scope").hidden=res.scope==="Self";$("scope-label").textContent=res.scope==="Company"?"Company-wide member dashboards":"Your department's member dashboards";renderSelector();
   await loadDetail();
  }catch(e){if(current(g,s,u)){$("status").textContent=e?.message||"Unable to load dashboard.";$("refresh").disabled=false;}}
 }
 $("refresh").addEventListener("click",open);
 $("selector").addEventListener("change",()=>{selected=$("selector").value;void loadDetail();});
 return {reset,authorize,open};
}
