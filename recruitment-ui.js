export function createRecruitmentHub({auth,manageLeadership,onNavChange}){
 const $=id=>document.getElementById("recruitment-"+id);
 const stages={new:"New",contacted:"Contacted",interview_scheduled:"Interview scheduled",interview_completed:"Interview completed",follow_up:"Follow-up required",ready_for_hr:"Ready for HR"};
 const recommendations={none:"No recommendation",recommend_approval:"Recommend approval",recommend_decline:"Recommend decline",follow_up:"Further follow-up"};
 let uid=null,scope=null,generation=0,cursor=null,next=null,rows=[],team=[],today="",loading=false,requestVersion=0,dueTimer=null;
 const current=g=>g===generation&&uid&&auth.currentUser?.uid===uid;
 const call=async(operation,extra={})=>(await manageLeadership({operation,...extra})).data;
 const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
 const status=text=>{$("status").textContent=text;};
 function reset(){clearInterval(dueTimer);dueTimer=null;generation++;requestVersion++;uid=null;scope=null;cursor=next=null;rows=[];team=[];today="";loading=false;
  $("nav").hidden=true;$("due-badge").hidden=true;$("team-panel").hidden=true;$("grant-panel").hidden=true;$("filter-wrap").hidden=true;
  for(const id of ["cases","team","stats","search-results"])$(id).replaceChildren();$("search").value="";$("filter").value="pending";$("due-only").checked=false;$("more").hidden=true;$("first").hidden=true;status("");}
 async function authorize(user){
  const g=generation;uid=user.uid;
  try{const result=await call("recruitmentAccess");if(!current(g))return;scope=result;$("nav").hidden=!scope.allowed;if(scope.allowed){$("team-panel").hidden=!scope.manage;$("grant-panel").hidden=!scope.configure;$("filter-wrap").hidden=!scope.manage;onNavChange?.();void pollDue();dueTimer=setInterval(pollDue,120000);}}
  catch(e){if(current(g)){$("nav").hidden=true;}}
 }
 async function pollDue(){
  const g=generation;if(!scope?.allowed)return;
  try{const result=await call("recruitmentDue");if(!current(g))return;$("due-badge").textContent=result.available?String(result.count):"!";$("due-badge").hidden=result.available&&result.count===0;$("due-badge").setAttribute("aria-label",result.available?result.count+" recruitment follow-ups due":"Recruitment reminders unavailable");onNavChange?.();}
  catch(e){if(current(g)){$("due-badge").textContent="!";$("due-badge").hidden=false;}}
 }
 function button(text,handler){const b=el("button",text,"secondary");b.type="button";b.addEventListener("click",handler);return b;}
 function field(parent,label,type,value,options){
  const wrap=el("label",label),n=el(options?"select":type==="textarea"?"textarea":"input");
  if(n.tagName==="INPUT")n.type=type;if(options)n.replaceChildren(...Object.entries(options).map(([v,label])=>new Option(label,v)));
  if(n.tagName==="TEXTAREA")n.maxLength=2000;
  n.value=value??"";wrap.append(n);parent.append(wrap);return n;
 }
 function action(b,operation,body){
  return async()=>{if(loading)return;const g=generation;b.disabled=true;status("Saving…");
   try{await call(operation,body());if(current(g)){status("Saved.");$("search-results").replaceChildren();await load(cursor);}}
   catch(e){if(current(g))status(e?.code==="functions/aborted"?"The record changed. Refresh before retrying.":e?.message||"Unable to save.");}
   finally{b.disabled=false;}
  };
 }
 function due(row){return row.status==="pending"&&row.case.followUpDate&&row.case.followUpDate<=today;}
 function renderCases(){
  const parent=$("cases");parent.replaceChildren();const visible=rows.filter(r=>!$("due-only").checked||due(r));
  if(!visible.length)parent.append(el("p","No applications on this page.","muted"));
  for(const row of visible){
   const r=row.case,card=el("details",null,"rec-case");
   const heading=row.name+" · "+row.status.charAt(0).toUpperCase()+row.status.slice(1)+" · "+(r.assigneeName||"Unassigned");
   card.append(el("summary",heading));
   if(due(row))card.append(el("p",(r.followUpDate<today?"Overdue":"Due today")+" · "+r.followUpDate,"rec-due"));
   card.append(el("p","Recruitment stage: "+(stages[r.stage]||r.stage),"muted"));
   if(row.email||row.discord)card.append(el("p","Email: "+(row.email||"Not provided")+" · Discord: "+(row.discord||"Not provided")));
   if(row.source)card.append(el("p","Recruitment source: "+row.source,"muted"));
   if(row.submittedAt)card.append(el("p","Submitted: "+new Date(row.submittedAt).toLocaleString(),"muted"));
   if(row.canAssign){
    const options={"":"Unassigned"};for(const member of team.filter(x=>x.active))options[member.uid]=member.name;
    if(r.assigneeUid&&!options[r.assigneeUid])options[r.assigneeUid]=(r.assigneeName||"Former recruiter")+" (inactive)";
    const holder=el("div",null,"rec-fields"),select=field(holder,"Assigned recruiter","select",r.assigneeUid,options);card.append(holder);
    const b=button("SAVE ASSIGNMENT",()=>{});b.onclick=()=>{if(select.value===r.assigneeUid)return;if(r.assigneeUid&& !confirm("Reassign this candidate? Previous recruitment work is retained in the audit trail; new follow-up fields start blank."))return;void action(b,"recruitmentAssign",()=>({id:row.id,revision:r.revision,assigneeUid:select.value}))();};card.append(b);
   }
   if(row.canEdit&&r.assigneeUid){
    const grid=el("div",null,"rec-fields");const stage=field(grid,"Recruitment stage","select",r.stage,stages);
    const interviewDate=field(grid,"Interview date (Eastern)","date",r.interviewDate),interviewTime=field(grid,"Interview time (Eastern)","time",r.interviewTime),followUpDate=field(grid,"Follow-up date (Eastern)","date",r.followUpDate);
    const recommendation=field(grid,"Recommendation to HR","select",r.recommendation,recommendations);card.append(grid);
    const notes=field(card,"Recruitment notes (shared with authorized HR / recruitment staff)","textarea",r.notes);
    const b=button("SAVE RECRUITMENT UPDATE",()=>{});b.onclick=action(b,"recruitmentSave",()=>({id:row.id,revision:r.revision,case:{stage:stage.value,interviewDate:interviewDate.value,interviewTime:interviewTime.value,followUpDate:followUpDate.value,recommendation:recommendation.value,notes:notes.value}}));card.append(b);
   }else if(r.assigneeUid){
    for(const [label,value] of [["Interview",r.interviewDate? r.interviewDate+" "+r.interviewTime+" ET":""],["Follow-up",r.followUpDate],["Recommendation",recommendations[r.recommendation]],["Recruitment notes",r.notes]])if(value)card.append(el("p",label+": "+value));
   }
   if(scope.manage&&r.revision){
    const history=el("details");history.append(el("summary","Recruitment audit history (latest 25)"));
    const content=el("div");history.append(content);
    history.addEventListener("toggle",async()=>{if(!history.open||content.dataset.loaded)return;const g=generation;content.textContent="Loading audit history…";
     try{const result=await call("recruitmentHistory",{id:row.id});if(!current(g))return;content.replaceChildren();content.dataset.loaded="true";
      for(const e of result.events){const line=el("div",null,"rec-line");line.append(el("strong",e.action+" · "+e.actorName),el("p",(e.at?new Date(e.at).toLocaleString():"")+" · "+(stages[e.previousStage]||e.previousStage)+" → "+(stages[e.stage]||e.stage),"muted"));if(e.previousNotes)line.append(el("p","Previous notes: "+e.previousNotes));if(e.previousInterviewDate)line.append(el("p","Previous interview: "+e.previousInterviewDate+" "+e.previousInterviewTime+" ET"));if(e.previousFollowUpDate)line.append(el("p","Previous follow-up: "+e.previousFollowUpDate));content.append(line);}
      if(!result.events.length)content.append(el("p","No audit events yet.","muted"));
     }catch(e){if(current(g))content.textContent="Unable to load audit history.";}
    });card.append(history);
   }
   parent.append(card);
  }
 }
 function renderTeam(){const p=$("team");p.replaceChildren();if(!team.length)p.append(el("p","No recruiters have been granted access yet.","muted"));
  for(const member of team){const row=el("div",null,"rec-line");row.append(el("strong",member.name),el("p",member.active?"Active recruiter":member.granted?"Access granted; membership inactive":"Access revoked","muted"));
   if(scope.configure&&member.granted){const b=button("REVOKE RECRUITER ACCESS",()=>{});b.onclick=()=>{if(confirm("Revoke recruiter access for "+member.name+"? Historical cases will be retained."))void action(b,"recruitmentStaffSave",()=>({uid:member.uid,active:false,revision:member.revision}))();};row.append(b);}
   p.append(row);
  }
 }
 function renderStats(data){
  const p=$("stats");p.replaceChildren();p.append(el("h3","Recruitment performance"));
  if(!data.available){p.append(el("p",data.reason||"Statistics unavailable.","muted"));$("due-badge").hidden=true;return;}
  const mine=data.mine||{},all=data.team||data.leaderboard||[];
  const total=key=>scope.manage?all.reduce((sum,r)=>sum+(r[key]||0),0):mine[key]||0;
  const grid=el("div",null,"rec-grid");for(const [key,label] of [["assigned","Assigned"],["contacted","Contacted"],["interviews","Interviews completed"],["approved","HR approved"],["successful","Orientation cleared"],["due","Follow-ups due"]]){const card=el("div",null,"rec-metric");card.append(el("strong",String(total(key))),el("span",label,"muted"));grid.append(card);}p.append(grid);
  $("due-badge").textContent=String(total("due"));$("due-badge").hidden=!total("due");
  p.append(el("h4","Recruiter leaderboard · "+data.month+" (Eastern)"),el("p","Ranked by verified orientation completions this month, then lifetime. No referral awards are changed; leadership may recognize Recruiter of the Month through Awards Management.","muted"));
  if(!data.leaderboard.length)p.append(el("p","No active recruiters yet.","muted"));
  for(const [i,r] of data.leaderboard.entries())p.append(el("div",(i+1)+". "+r.name+" · "+r.monthly+" this month · "+r.successful+" lifetime · "+r.interviews+" interviews","rec-line"));
 }
 async function load(page=null){
  if(!scope?.allowed||loading)return;const g=generation,v=++requestVersion;loading=true;cursor=page;status("Loading recruitment center…");
  $("refresh").disabled=true;$("more").disabled=true;$("first").disabled=true;$("filter").disabled=true;
  try{const [result,teamResult]=await Promise.all([call("recruitmentList",{cursor,filter:$("filter").value}),scope.manage?call("recruitmentTeam"):Promise.resolve({members:[]})]);
   if(!current(g)||v!==requestVersion)return;rows=result.rows;next=result.cursor;today=result.today;team=teamResult.members;renderCases();if(scope.manage)renderTeam();
   $("more").hidden=!next;$("first").hidden=!cursor;status("Recruitment cases loaded.");
   // Metrics may be unavailable independently of the operational case list.
   try{const stats=await call("recruitmentStats");if(current(g)&&v===requestVersion)renderStats(stats);}catch(e){if(current(g)&&v===requestVersion)renderStats({available:false,reason:"Statistics could not be loaded."});}
  }catch(e){if(current(g)&&v===requestVersion){rows=[];$("cases").replaceChildren();status("Recruitment cases could not be loaded. Check access or refresh.");}}
  finally{if(current(g)&&v===requestVersion){loading=false;$("refresh").disabled=false;$("more").disabled=false;$("first").disabled=false;$("filter").disabled=false;}}
 }
 $("refresh").onclick=()=>void load(cursor);$("filter").onchange=()=>void load();$("more").onclick=()=>{if(next)void load(next);};$("first").onclick=()=>void load();$("due-only").onchange=renderCases;
 $("find").onclick=async()=>{const g=generation,b=$("find");b.disabled=true;const p=$("search-results");p.replaceChildren();
  try{const result=await call("recruitmentSearch",{term:$("search").value});if(!current(g))return;
   if(!result.members.length)p.append(el("p","No eligible members found.","muted"));
   for(const m of result.members){const row=el("div",null,"rec-line");row.append(el("strong",m.name+(m.driverNumber?" · "+m.driverNumber:"")));
    if(!m.granted){const grant=button("GRANT RECRUITER ACCESS",()=>{});grant.onclick=()=>{if(confirm("Grant "+m.name+" access only to assigned driver applications?"))void action(grant,"recruitmentStaffSave",()=>({uid:m.uid,active:true,revision:m.revision}))();};row.append(grant);}else row.append(el("p","Already granted","muted"));p.append(row);}
  }catch(e){if(current(g))p.append(el("p",e?.message||"Search failed.","muted"));}finally{if(current(g))b.disabled=false;}
 };
 function open(){if(!scope?.allowed||auth.currentUser?.uid!==uid)return false;void load();return true;}
 return {authorize,reset,open};
}
