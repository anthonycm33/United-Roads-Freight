// Verification is authoritative only after the server-side Trucky member sync.
export function createTruckyVerificationHub({auth,manageLeadership}){
 const $=id=>document.getElementById(id);
 const text=(id,v)=>{$(id).textContent=v;};
 const stamp=v=>v&&Number.isFinite(+new Date(v))?new Date(v).toLocaleString():"Not available";
 const labels={verified:"Verified",not_linked:"Not linked",invalid_id:"Invalid SteamID64",waiting:"Awaiting next sync",no_match:"No matching member",ambiguous_member:"Conflicting Trucky records",member_id_missing:"Missing Trucky member ID",duplicate_driver:"Duplicate URF link",pending:"Awaiting verification"};
 let generation=0,ownSeq=0,rosterSeq=0,ownUid="",execUid="",rows=[],saved="";
 const alive=(uid,g)=>auth.currentUser?.uid===uid&&generation===g;
 const call=async data=>(await manageLeadership(data)).data;
 function clearStats(){
   for(const id of ["trucky-ats-distance","trucky-ats-jobs","trucky-ats-revenue","trucky-monthly-total"])text(id,"—");
   text("trucky-last-updated","Last statistics update: —");text("trucky-stats-period","ATS · Monthly performance");
 }
 function reset(){
   generation++;ownSeq++;rosterSeq++;ownUid=execUid=saved="";rows=[];
   $("trucky-steam-id").value="";$("trucky-link-submit").disabled=true;$("trucky-verify-refresh").disabled=true;
   $("trucky-exec-panel").hidden=true;$("trucky-exec-refresh").disabled=false;$("trucky-exec-filter").value="";
   $("trucky-exec-rows").replaceChildren();text("trucky-exec-summary","");text("trucky-exec-status","");
   text("trucky-link-status","Checking verification…");text("trucky-attempt","Last verification attempt: —");text("trucky-stats-message","Loading your Trucky statistics…");clearStats();
 }
 function authorizeExecutive(user,leadership){
   execUid=["admin","coo"].includes(leadership?.role)&&auth.currentUser?.uid===user?.uid?user.uid:"";
   $("trucky-exec-panel").hidden=!execUid;
 }
 function applyOwn(v,replaceInput){
   saved=v.steamId||"";
   if(replaceInput)$("trucky-steam-id").value=saved;
   text("trucky-link-status",(labels[v.state]||"Unknown")+" — "+v.reason);
   text("trucky-attempt","Last verification attempt: "+stamp(v.lastAttempt)+(v.lastAttempt&&!v.currentAttemptAt?" (previous link)":""));
   text("trucky-stats-message",v.reason);
   const reminder=$("trucky-account-reminder"); if(reminder)reminder.style.display=saved?"none":"";
   clearStats();
   if(v.state==="verified"&&v.stats){
     const {ats,month,year,updatedAt}=v.stats;
     const num=n=>Number(n||0).toLocaleString(undefined,{maximumFractionDigits:1});
     const money=n=>Number(n||0).toLocaleString(undefined,{style:"currency",currency:"USD",maximumFractionDigits:0});
     text("trucky-ats-distance",num(ats.drivenDistance)+" mi");text("trucky-ats-jobs",num(ats.jobs));text("trucky-ats-revenue",money(ats.revenue));
     text("trucky-monthly-total","ATS: "+num(ats.drivenDistance)+" mi / "+num(ats.jobs)+" deliveries");
     if(month&&year)text("trucky-stats-period","ATS · "+new Date(year,month-1,1).toLocaleDateString(undefined,{month:"long",year:"numeric"}));
     text("trucky-last-updated","Last statistics update: "+stamp(updatedAt));
   }
 }
 async function own(operation="truckyVerificationMine",steamId,replaceInput=true){
   const uid=ownUid,g=generation,s=++ownSeq;
   if(!uid||!alive(uid,g))return;
   $("trucky-link-submit").disabled=$("trucky-verify-refresh").disabled=true;
   text("trucky-link-status",operation==="truckyVerificationLink"?"Saving SteamID64…":"Checking latest stored verification…");
   try{
     const result=await call({operation,...(steamId?{steamId}:{})});
     if(alive(uid,g)&&s===ownSeq)applyOwn(result,replaceInput);
   }catch(e){if(alive(uid,g)&&s===ownSeq){text("trucky-link-status",e?.message||"Unable to check verification. Try again.");if(operation==="truckyVerificationMine")text("trucky-stats-message","Unable to check verification. Try again in My Profile.");}}
   finally{if(alive(uid,g)&&s===ownSeq)$("trucky-link-submit").disabled=$("trucky-verify-refresh").disabled=false;}
 }
 function loadMine(uid){if(auth.currentUser?.uid!==uid)return;ownUid=uid;return own();}
 function drawRoster(){
   const filter=$("trucky-exec-filter").value,filtered=rows.filter(r=>!filter||(filter==="unverified"?r.state!=="verified":r.state===filter));
   const tbody=$("trucky-exec-rows");tbody.replaceChildren();
   for(const r of filtered){
     const tr=document.createElement("tr");
     for(const value of [r.name,r.employeeId||"—",labels[r.state]||"Unknown",r.reason,stamp(r.lastAttempt)+(r.lastAttempt&&!r.currentAttemptAt?" (previous link)":"")]){
       const td=document.createElement("td");td.textContent=value;tr.append(td);
     }
     tbody.append(tr);
   }
   if(!filtered.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=5;td.textContent="No matching active member records.";tr.append(td);tbody.append(tr);}
 }
 async function loadRoster(){
   const uid=execUid,g=generation,s=++rosterSeq;
   if(!uid||!alive(uid,g))return;
   $("trucky-exec-refresh").disabled=true;text("trucky-exec-status","Loading verification records…");
   try{
     const result=await call({operation:"truckyVerificationRoster"});
     if(!alive(uid,g)||s!==rosterSeq)return;
     rows=result.rows||[];const verified=rows.filter(r=>r.state==="verified").length;
     text("trucky-exec-summary",verified+" verified · "+(rows.length-verified)+" need verification · "+rows.length+" active members");
     text("trucky-exec-status","Last successful company statistics update: "+stamp(result.companySyncAt)+". Refresh reads the latest saved results.");
     drawRoster();
   }catch(e){if(alive(uid,g)&&s===rosterSeq){rows=[];drawRoster();text("trucky-exec-summary","");text("trucky-exec-status",e?.message||"Unable to load verification records.");}}
   finally{if(alive(uid,g)&&s===rosterSeq)$("trucky-exec-refresh").disabled=false;}
 }
 $("trucky-verify-refresh").addEventListener("click",()=>own("truckyVerificationMine",undefined,false));
 $("trucky-link-submit").addEventListener("click",()=>{
   const steamId=$("trucky-steam-id").value.trim();
   if(!/^\d{17}$/.test(steamId)){text("trucky-link-status","Enter a valid 17-digit SteamID64.");return;}
   if(saved&&steamId!==saved&&!window.confirm("Replace your SteamID64? The previous stats will be retained but hidden until the new account is verified."))return;
   own("truckyVerificationLink",steamId);
 });
 $("trucky-exec-refresh").addEventListener("click",loadRoster);
 $("trucky-exec-filter").addEventListener("change",drawRoster);
 reset();
 return {reset,authorizeExecutive,loadMine,loadRoster};
}
