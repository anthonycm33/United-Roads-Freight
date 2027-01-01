export function createOnboardingHub({auth,manageLeadership,onNavChange}){
 const $=id=>document.getElementById("onboarding-"+id);
 const node=(tag,value,cls)=>{const n=document.createElement(tag);if(value!=null)n.textContent=value;if(cls)n.className=cls;return n;};
 const labels={recruitment:"Recruitment",hr_review:"HR review",training:"Training",graduation:"Final clearance",operations:"Operations handoff",complete:"Released",attention:"Needs attention",historical:"Historical clearance",inactive:"Inactive"};
 const call=async(operation,args={})=>(await manageLeadership({operation,...args})).data;
 let uid="",gen=0,scope=null,rows=[],busy=false,seq=0,timer=null,origin="overview";
 const valid=g=>g===gen&&!!uid&&auth.currentUser?.uid===uid;
 const shortcuts=()=>[...document.querySelectorAll("[data-onboarding-shortcut]")];
 function reset(){gen++;seq++;uid="";scope=null;rows=[];busy=false;origin="overview";clearInterval(timer);timer=null;$("nav").hidden=true;for(const x of shortcuts())x.hidden=true;$("badge").hidden=true;for(const id of ["rows","metrics"])$(id).replaceChildren();$("status").textContent="";$("search").value="";$("filter").value="open";$("refresh").disabled=false;}
 async function authorize(user){
  const g=gen;uid=user.uid;try{const data=await call("onboardingAccess");if(!valid(g))return;scope=data;$("nav").hidden=!scope.allowed;
   for(const b of shortcuts())b.hidden=!scope.allowed;
   onNavChange?.();if(scope.allowed){void load(false);timer=setInterval(()=>{if(document.visibilityState!=="hidden")void load(false);},600000);}
  }catch(e){if(valid(g)){$("nav").hidden=true;for(const b of shortcuts())b.hidden=true;}}
 }
 function open(){if(!scope?.allowed||!uid||auth.currentUser?.uid!==uid)return false;void load(true);return true;}
 const openStage=r=>!["complete","historical","inactive"].includes(r.stage);
 function render(){
  const metrics=$("metrics"),out=$("rows");metrics.replaceChildren();out.replaceChildren();
  for(const [key,label,count] of [["open","Open onboarding",rows.filter(openStage).length],["recruitment","Recruitment / HR",rows.filter(r=>["recruitment","hr_review"].includes(r.stage)).length],["training","Training / clearance",rows.filter(r=>["training","graduation"].includes(r.stage)).length],["operations","Operations handoff",rows.filter(r=>r.stage==="operations").length],["complete","Released",rows.filter(r=>r.stage==="complete").length],["attention","Needs attention",rows.filter(r=>r.stage==="attention"||r.due).length]]){
   const card=node("article",null,"dash-card");card.append(node("h3",label),node("strong",count));metrics.append(card);
  }
  const term=$("search").value.trim().toLowerCase(),filter=$("filter").value;
  const data=rows.filter(r=>filter==="all"||filter==="open"&&openStage(r)||filter===r.stage||(filter==="due"&&(r.due||r.stage==="attention"))).filter(r=>!term||[r.name,r.employeeId,r.responsible,r.department].some(x=>String(x||"").toLowerCase().includes(term)));
  if(!data.length)out.append(node("p","No matching onboarding records.","empty-state"));
  for(const r of data){
   const card=node("details",null,"training-disclosure"),summary=node("summary"),body=node("div",null,"training-disclosure-body");
   summary.append(node("span",r.name+(r.employeeId?" · "+r.employeeId:""),"training-disclosure-title"),node("span",(labels[r.stage]||r.stage)+(r.due?" · Due":"") ,"training-disclosure-note"));card.append(summary,body);
   body.append(node("p","Responsible: "+r.department+" · "+r.responsible));
   if(r.due)body.append(node("p","Follow-up or training deadline due / overdue.","rec-due"));
   if(r.progress!=null)body.append(node("p","Seven-day progress: "+r.progress+"/7 · Road test: "+r.roadTest));
   if(r.fastTrack)body.append(node("p","Executive fast-track clearance recorded; requirements were waived under the existing policy.","muted"));
   if(r.releasedAt)body.append(node("p","Released "+new Date(r.releasedAt).toLocaleString("en-US",{timeZone:"America/New_York"})+" ET"));
   if(r.truck||r.trailer)body.append(node("p","Assigned truck: "+(r.truck?.join(", ")||"Not assigned")+" · Trailer: "+(r.trailer?.join(", ")||"Not assigned")));
   if(r.tasks.length){const list=node("ul");r.tasks.forEach(t=>list.append(node("li",t)));body.append(list);}
   if(r.canRelease&&scope.release){
    const form=node("form",null,"dash-card");form.append(node("h3","Operations release checklist"),node("p","Verify actual ATS installation and convoy compatibility against the current required mod catalog. This is a human verification, not automatic detection.","muted"));
    const mods=node("ul");for(const m of r.requiredMods||[])mods.append(node("li",m.name+" · "+m.version));form.append(mods);if(!r.requiredMods?.length)form.append(node("p","No required mods are currently listed; verify against company instructions.","muted"));
    const verify=node("label"),check=node("input");check.type="checkbox";check.required=true;check.style.width="auto";verify.append(check,document.createTextNode(" I verified required mods and fleet readiness."));
    const affirm=node("label"),confirmCheck=node("input");confirmCheck.type="checkbox";confirmCheck.required=true;confirmCheck.style.width="auto";affirm.append(confirmCheck,document.createTextNode(" I approve this driver's release for active duty."));
    const submit=node("button","CONFIRM ACTIVE-DUTY RELEASE"),msg=node("p","","status");submit.type="submit";msg.setAttribute("role","status");form.append(verify,affirm,submit,msg);
    form.addEventListener("submit",async e=>{e.preventDefault();if(!check.checked||!confirmCheck.checked||busy||!valid(gen))return;if(!confirm("Record the final release for "+r.name+"? This records onboarding completion; it does not change rank, access or fleet assignments."))return;const g=gen;submit.disabled=true;busy=true;msg.textContent="Recording release…";try{await call("onboardingRelease",{profileId:r.key,verificationToken:r.verificationToken,modsVerified:true,releaseConfirmed:true});if(valid(g)){$("status").textContent="Release recorded.";busy=false;await load(true);}}catch(err){if(valid(g))msg.textContent=err.message||"Release failed. Refresh and try again.";}finally{if(valid(g))busy=false;submit.disabled=false;}});
    body.append(form);
   }
   out.append(card);
  }
 }
 async function load(show){
  if(!scope?.allowed||busy||!valid(gen))return;
  const visible=document.getElementById("view-onboarding").classList.contains("active");if(!show&&visible)return; // do not overwrite an open form on timer
  const g=gen,v=++seq;
  if(show){$("status").textContent="Loading onboarding tracker…";$("refresh").disabled=true;}
  try{const result=await call("onboardingList");if(!valid(g)||seq!==v)return;rows=result.rows||[];
   const due=rows.filter(r=>r.due||r.stage==="attention").length;$("badge").hidden=!due;$("badge").textContent=due?String(due):"";
   for(const b of shortcuts())b.textContent=due?"Onboarding Tracker ("+due+" due / attention)":"Onboarding Tracker";
   if(show){render();$("status").textContent=(result.scope==="company"?"Company onboarding":"Assigned onboarding")+" · Updated "+new Date().toLocaleTimeString();}
  }catch(e){if(valid(g)&&seq===v){rows=[];$("badge").hidden=true;for(const b of shortcuts())b.textContent="Onboarding Tracker";if(show){$("rows").replaceChildren();$("metrics").replaceChildren();$("status").textContent=e.message||"Unable to load onboarding.";}}}
  finally{if(valid(g)&&seq===v)$("refresh").disabled=false;}
 }
 $("refresh").addEventListener("click",()=>void load(true));$("search").addEventListener("input",render);$("filter").addEventListener("change",render);
 for(const b of shortcuts())b.addEventListener("click",()=>{if(!b.hidden&&scope?.allowed){origin=b.closest(".dash-section")?.id.replace("view-","")||"overview";$("nav").click();}});
 $("back").addEventListener("click",()=>{const route=[...document.querySelectorAll(".dashboard-nav [data-view]")].find(b=>b.dataset.view===origin&&!b.hidden&&b.style.display!=="none");(route||document.querySelector('.dashboard-nav [data-view="overview"]'))?.click();});
 return {reset,authorize,open};
}
