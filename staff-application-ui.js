const statuses={pending:"Pending",under_review:"Under review",interview:"Interview",approved:"Approved",denied:"Denied"};
const reviewers=["admin","ceo","coo","hr","chro","director_operations","operations_manager"];
const $=id=>document.getElementById(id);
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}
function field(parent,label,tag,value="",type="text",max=5000){
  const l=el("label",label);const n=document.createElement(tag);if(tag==="input")n.type=type;n.value=value;n.maxLength=max;l.append(n);parent.append(l);return n;
}
export function createStaffApplicationHub({auth,manageLeadership}){
  let uid=null,role="",generation=0,timer=null,previousCount=null,cursor=null,settings=null,loading=false;
  const nav=$("staff-applications-nav"),badge=$("staff-pending-count"),list=$("staff-app-list"),info=$("staff-app-message"),notice=$("staff-application-alert"),cfg=$("staff-config"),filter=$("staff-app-filter"),more=$("staff-app-more");
  const valid=g=>g===generation&&uid&&auth.currentUser?.uid===uid;
  const call=async(operation,data={})=>(await manageLeadership({operation,...data})).data;
  function reset(){generation++;clearInterval(timer);timer=null;uid=null;role="";previousCount=null;cursor=null;settings=null;loading=false;filter.disabled=false;more.disabled=false;nav.style.display="none";badge.hidden=true;notice.hidden=true;notice.querySelector("p").textContent="";list.replaceChildren();cfg.hidden=true;$("staff-config-message").textContent="";info.textContent="";more.hidden=true;}
  async function poll(){
    const g=generation;
    try{const {count}=await call("staffPending");if(!valid(g))return;
      badge.hidden=count===0;badge.textContent=String(count);
      if(count>0&&(previousCount===null||count>previousCount)){notice.hidden=false;notice.querySelector("p").textContent=count+" staff application"+(count===1?" is":"s are")+" pending review.";}
      if(count===0)notice.hidden=true;previousCount=count;
    }catch(e){if(valid(g)){badge.hidden=false;badge.textContent="!";}}
  }
  function setLeadership(user,leadership){reset();if(!reviewers.includes(leadership?.role)||auth.currentUser?.uid!==user.uid)return;uid=user.uid;role=leadership.role;nav.style.display="inline-block";void poll();timer=setInterval(poll,45000);}
  function populateConfig(result){
    settings=result.settings;cfg.hidden=!result.canConfigure;
    if(cfg.hidden)return;
    for(const key of ["trainerOpen","recruiterOpen"])$("staff-"+key).checked=settings[key];
  }
  $("staff-config-save").addEventListener("click",async()=>{
    if(!settings||!uid)return;
    const g=generation,button=$("staff-config-save"),message=$("staff-config-message");button.disabled=true;message.textContent="Saving…";
    try{const next={revision:settings.revision};for(const key of ["trainerOpen","recruiterOpen"])next[key]=$("staff-"+key).checked;
      const result=await call("staffSaveSettings",{settings:next});if(!valid(g))return;populateConfig(result);message.textContent="Openings updated.";
    }catch(e){if(valid(g))message.textContent="Unable to save openings. Refresh before retrying.";}
    finally{button.disabled=false;}
  });
  async function loadConfig(){const g=generation;try{const result=await call("staffSettings");if(valid(g))populateConfig(result);}catch(e){if(valid(g)){$("staff-config-message").textContent="Opening settings unavailable.";}}}
  function card(a){
    const wrap=el("article",null,"request-card");wrap.style.cssText="border:1px solid #40516a;border-radius:9px;padding:16px;margin:12px 0";
    const title=el("h3",a.name+" — "+a.positionTitle);wrap.append(title,el("p",statuses[a.status]+" · "+a.division+" · "+(a.createdAt?new Date(a.createdAt).toLocaleString():"Date unavailable"),"muted"));
    const details=el("details"),summary=el("summary","Contact & application answers");details.append(summary);
    function answer(label,value,parent=details){
      const p=el("p");p.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere";p.append(el("strong",label+": "),document.createTextNode(value==null||value===""?"Not entered":String(value)));parent.append(p);
    }
    if(a.applicationVersion===2&&Array.isArray(a.sections)){
      for(const section of a.sections){
        details.append(el("h4",section.title));
        for(const item of section.answers||[])answer(item.question,item.answer);
      }
      details.append(el("h4","Required acknowledgments"));
      for(const item of a.acknowledgments||[])answer(item.statement,item.confirmed===true?"Confirmed":"Not confirmed");
      answer("Privacy consent",a.consent===true?"Confirmed":"Not confirmed");
    }else{
      for(const [k,v] of [["Email",a.email],["Discord",a.discord],["Availability",a.availability],["Experience",a.experience],["Motivation",a.motivation],["Qualifications",a.qualifications],["Goals",a.goals]])answer(k,v);
    }
    wrap.append(details);
    const review=el("details");review.append(el("summary","Review & interview notes"));const status=field(review,"Status","select");
    status.replaceChildren(...Object.entries(statuses).map(([v,k])=>new Option(k,v)));status.value=a.status;
    const interviewDate=field(review,"Interview date","input",a.interviewDate||"","date");
    const interviewTime=field(review,"Interview time (coordinate time zone with applicant)","input",a.interviewTime||"","time");
    const interviewerName=field(review,"Interviewer","input",a.interviewerName||"","text",100);
    const interviewResult=field(review,"Interview result","textarea",a.interviewResult||"","text",2000);
    const internalNotes=field(review,"Private review notes","textarea",a.internalNotes||"","text",5000);
    const msg=el("p","","muted");msg.setAttribute("role","status");
    const save=el("button","SAVE REVIEW");save.type="button";
    const del=el("button","DELETE APPLICATION","secondary");del.type="button";
    save.onclick=async()=>{
      const g=generation;save.disabled=del.disabled=true;msg.textContent="Saving…";
      try{await call("staffReview",{id:a.id,revision:a.revision,review:{status:status.value,interviewDate:interviewDate.value,interviewTime:interviewTime.value,interviewerName:interviewerName.value,interviewResult:interviewResult.value,internalNotes:internalNotes.value}});
        if(valid(g)){msg.textContent="Review saved. Refreshing…";await load();void poll();}
      }catch(e){if(valid(g))msg.textContent="Unable to save. If the application changed, refresh before retrying.";}finally{save.disabled=del.disabled=false;}
    };
    del.onclick=async()=>{if(!confirm("Permanently delete this staff application? This cannot be undone."))return;const g=generation;save.disabled=del.disabled=true;
      try{await call("staffDelete",{id:a.id,revision:a.revision});if(valid(g)){await load();void poll();}}catch(e){if(valid(g))msg.textContent="Deletion failed. Refresh and try again.";}finally{save.disabled=del.disabled=false;}
    };
    review.append(save,del,msg);wrap.append(review);return wrap;
  }
  async function load(append=false){
    if(!uid||loading)return;loading=true;const g=generation;filter.disabled=true;more.disabled=true;info.textContent="Loading applications…";
    if(!append){cursor=null;list.replaceChildren();}
    try{const result=await call("staffList",{status:filter.value,cursor:append?cursor:null});if(!valid(g))return;
      for(const a of result.records)list.append(card(a));cursor=result.nextCursor;more.hidden=!cursor;info.textContent=list.children.length?"":"No applications in this category.";
    }catch(e){if(valid(g)){info.textContent="Unable to load staff applications. Refresh or check permissions.";more.hidden=true;}}
    finally{if(valid(g)){loading=false;filter.disabled=false;more.disabled=false;}}
  }
  filter.onchange=()=>load();more.onclick=()=>load(true);$("staff-app-refresh").onclick=()=>{void load();void loadConfig();void poll();};
  $("staff-alert-open").onclick=()=>{notice.hidden=true;filter.value="pending";nav.click();};
  $("staff-alert-dismiss").onclick=()=>{notice.hidden=true;};
  function open(){if(!uid||auth.currentUser?.uid!==uid)return false;void load();void loadConfig();return true;}
  return {reset,setLeadership,open};
}
