// Notification center: existing scoped Firestore queries and callable; read
// receipts are browser-local and keyed to the signed-in UID.
export function createNotificationHub({auth,db,collection,query,where,onSnapshot,manageLeadership,navigate}){
  const $=id=>document.getElementById(id);
  const roles=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
  const trainerRoles=new Set(["admin","coo","director_operations","operations_manager"]);
  const sources=new Map(),errors=new Set(),pending=new Set();
  let uid="",generation=0,role="",subscriptions=[],seen=new Set(),modLoading=false,lastModLoad=0;
  const current=token=>token===generation&&!!uid&&auth.currentUser?.uid===uid;
  const storageKey=()=> "urf-notifications-v1:"+uid;
  const ms=v=>{
    if(v==null)return 0;
    const value=typeof v?.toMillis==="function"?v.toMillis():typeof v==="number"?v:(typeof v==="string"?Date.parse(v):Number(v.seconds)*1000);
    return Number.isFinite(value)&&value>0?value:0;
  };
  const day=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-")};
  const norm=s=>String(s||"").trim().toLowerCase().replace(/[_-]+/g," ");
  const text=(value,fallback)=>String(value||fallback).slice(0,180);
  const statusText=s=>String(s||"not started").replace(/[_-]+/g," ").replace(/\b\w/g,x=>x.toUpperCase());
  function item(source,id,revision,date,section,title,detail,target){
    return {key:source+":"+id+":"+String(revision||date||"initial").slice(0,100),date,section,title,detail,target};
  }
  function readSeen(){
    try{const stored=JSON.parse(localStorage.getItem(storageKey())||"[]");return new Set(Array.isArray(stored)?stored.filter(x=>typeof x==="string").slice(-300):[]);}catch(_){return new Set();}
  }
  function remember(keys){
    for(const key of keys){seen.delete(key);seen.add(key);}
    seen=new Set([...seen].slice(-300));
    try{localStorage.setItem(storageKey(),JSON.stringify([...seen]));}catch(_){}
  }
  function rows(){
    const unique=new Map();
    for(const list of sources.values())for(const row of list)unique.set(row.key,row);
    return [...unique.values()].sort((a,b)=>b.date-a.date||a.key.localeCompare(b.key)).slice(0,60);
  }
  function node(tag,content,cls){
    const n=document.createElement(tag);if(content)n.textContent=content;if(cls)n.className=cls;return n;
  }
  function close(focus=false){
    $("hub-notify-panel").hidden=true;$("hub-notify-button").setAttribute("aria-expanded","false");
    if(focus)$("hub-notify-button").focus();
  }
  function render(){
    if(!uid)return;
    const list=rows(), unread=list.filter(row=>!seen.has(row.key)).length;
    const count=$("hub-notify-count");count.hidden=unread===0;count.textContent=unread?String(unread):"";
    $("hub-notify-button").setAttribute("aria-label","Notifications"+(unread?", "+unread+" unread":""));
    $("hub-notify-read").disabled=unread===0;
    $("hub-notify-refresh").disabled=modLoading;
    let status=[];
    if(pending.size)status.push("Loading updates…");
    if(errors.size)status.push("Some sources are unavailable: "+[...errors].join(", ")+".");
    if(!list.length&&!pending.size&&!errors.size)status.push("You're all caught up.");
    if(list.length)status.push(unread?unread+" unread":"All caught up");
    $("hub-notify-status").textContent=status.join(" ");
    const cards=list.map(row=>{
      const card=node("button",null,"notification-row");card.type="button";card.dataset.unread=String(!seen.has(row.key));
      card.append(node("small",row.section,"notify-section"),node("strong",row.title),node("small",row.detail));
      if(row.date)card.append(node("small",new Date(row.date).toLocaleString()));
      card.addEventListener("click",()=>{
        if(!current(generation))return;
        remember([row.key]);render();close();navigate(row.target);
      });
      return card;
    });
    $("hub-notify-list").replaceChildren(...cards);
  }
  function reset(){
    generation++;
    for(const unsubscribe of subscriptions){try{unsubscribe();}catch(_){}}
    subscriptions=[];uid="";role="";sources.clear();errors.clear();pending.clear();seen=new Set();lastModLoad=0;modLoading=false;
    close();$("hub-notify-wrap").hidden=true;$("hub-notify-count").hidden=true;$("hub-notify-count").textContent="";
    $("hub-notify-list").replaceChildren();$("hub-notify-status").textContent="";$("hub-notify-button").setAttribute("aria-label","Notifications");
  }
  function listen(label,ref,project){
    const token=generation;
    pending.add(label);
    try{
      const stop=onSnapshot(ref,{includeMetadataChanges:true},snapshot=>{
        if(!current(token)||snapshot.metadata?.fromCache)return;
        try{
          sources.set(label,snapshot.docs.map(project).filter(Boolean));errors.delete(label);
        }catch(_){sources.delete(label);errors.add(label);}
        pending.delete(label);render();
      },()=>{
        if(!current(token))return;
        sources.delete(label);pending.delete(label);errors.add(label);render();
      });
      subscriptions.push(stop);
    }catch(_){pending.delete(label);errors.add(label);}
  }
  function trainingRow(d,assigned=false){
    const v=d.data(),status=norm(v.status||"not started"),date=ms(v.lastUpdated)||ms(v.startDate);
    const trainer=!!v.trainerUid,progress=Number(v.progress)||0;
    const revision=[date,status,progress,trainer].join("-");
    return item(assigned?"trainer":"training",d.id,revision,date,"Training",
      assigned?"Training assigned to you":(status==="completed"||status==="passed"?"Your training is complete":"Your training record"),
      statusText(status)+" · "+Math.max(0,Math.min(100,progress))+"% complete"+(trainer?"":" · Trainer not yet assigned"),"training");
  }
  function requestRow(d,kind){
    const v=d.data(),state=norm(v.status);
    if(!state||state==="pending")return null;
    const date=ms(v.reviewedAt)||ms(v.updatedAt)||ms(v.submittedAt);
    return item(kind,d.id,date+"-"+state,date,"Human Resources",kind==="leave"?"Leave request: "+statusText(state):"Promotion request: "+statusText(state),"View your request for details.","requests");
  }
  function setApplications(userId,docs){
    if(uid!==userId||!current(generation)||!roles.has(role))return;
    const list=docs.map(d=>{
      const date=ms(d.data().createdAt)||ms(d.data().submittedAt);
      return item("application",d.id,"pending",date,"Applications","Driver application awaiting review","Open Applications to review.","applications");
    });
    sources.set("Applications",list);pending.delete("Applications");errors.delete("Applications");render();
  }
  function applicationUnavailable(userId){
    if(uid!==userId||!current(generation)||!roles.has(role))return;
    sources.delete("Applications");pending.delete("Applications");errors.add("Applications");render();
  }
  async function refreshMods(force=false){
    if(!uid||!current(generation)||modLoading||(!force&&Date.now()-lastModLoad<60000))return;
    const token=generation;modLoading=true;pending.add("Downloads");render();
    try{
      const {data}=await manageLeadership({operation:"modsList"});
      if(!current(token))return;
      const records=(data.history||[]).filter(v=>v.name!=="URF Official ATS Convoy (Connection Settings)").slice(0,20);
      sources.set("Downloads",records.map(v=>{
        const date=ms(v.createdAt);
        return item("download",v.id,date||v.action,date,"Company Downloads",text(v.name,"Company mod")+" · "+text(v.action,"Updated"),"Check the current approved downloads and versions.","mods");
      }));
      errors.delete("Downloads");lastModLoad=Date.now();
    }catch(_){if(current(token)){sources.delete("Downloads");errors.add("Downloads");}}
    finally{if(current(token)){modLoading=false;pending.delete("Downloads");render();}}
  }
  function authorize(user,leadership){
    if(!user?.uid||auth.currentUser?.uid!==user.uid)return;
    reset();uid=user.uid;role=leadership?.role||"";seen=readSeen();$("hub-notify-wrap").hidden=false;
    // Only published announcements and scheduled, upcoming events are displayed.
    listen("Announcements",query(collection(db,"companyAnnouncements"),where("status","==","Published")),d=>{
      const v=d.data(),date=ms(v.updatedAt)||ms(v.createdAt);
      return item("announcement",d.id,date,date,"Announcements",text(v.title,"Company announcement"),"Read the company announcement.","announcements");
    });
    listen("Events",query(collection(db,"companyEvents"),where("date",">=",day())),d=>{
      const v=d.data();if(v.status!=="Scheduled")return null;
      const date=ms(v.updatedAt)||ms(v.createdAt)||ms(v.date);
      return item("event",d.id,date+"-"+v.date+"-"+v.time,date,"Convoys & Events",text(v.title,"Company event"),text(v.date,"Date to be announced")+(v.time?" · "+v.time:"")+(v.timezone?" "+text(v.timezone,""):""),"convoys");
    });
    listen("Training",query(collection(db,"trainingRecords"),where("driverUid","==",uid)),d=>trainingRow(d));
    if(trainerRoles.has(role)||(role==="trainer"&&leadership?.department==="Training")){
      listen("Trainer assignments",query(collection(db,"trainingRecords"),where("trainerUid","==",uid)),d=>trainingRow(d,true));
    }
    listen("Leave requests",query(collection(db,"leaveRequests"),where("uid","==",uid)),d=>requestRow(d,"leave"));
    listen("Promotion requests",query(collection(db,"promotionRequests"),where("uid","==",uid)),d=>requestRow(d,"promotion"));
    if(roles.has(role))pending.add("Applications");
    render();refreshMods(true);
  }
  $("hub-notify-button").addEventListener("click",()=>{
    if(!current(generation))return;
    if(!$("hub-notify-panel").hidden){close();return;}
    $("hub-notify-panel").hidden=false;$("hub-notify-button").setAttribute("aria-expanded","true");render();refreshMods();
  });
  $("hub-notify-close").addEventListener("click",()=>close(true));
  $("hub-notify-read").addEventListener("click",()=>{if(current(generation)){remember(rows().map(r=>r.key));render();}});
  $("hub-notify-refresh").addEventListener("click",()=>refreshMods(true));
  document.addEventListener("click",event=>{if(!$("hub-notify-wrap").contains(event.target))close();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!$("hub-notify-panel").hidden)close(true);});
  return {reset,authorize,setApplications,applicationUnavailable};
}
