// UI for the private recruitment program. All authorization, attribution and credit are server-enforced.
export function createReferralHub({auth,manageLeadership}){
 const $=id=>document.getElementById("referral-"+id);
 const el=(tag,value,cls)=>{const e=document.createElement(tag);if(value!==undefined)e.textContent=value;if(cls)e.className=cls;return e;};
 const call=async data=>(await manageLeadership(data)).data;
 let epoch=0,seq=0,uid="",data=null,busy=false;
 const live=(e,s,u)=>e===epoch&&s===seq&&u&&auth.currentUser?.uid===u&&uid===u;
 const labels={referred:"Referred applicants",pending:"Awaiting HR approval",orientation:"Orientation pending",retention:"30-day retention",ready:"Ready for HR verification",qualified:"Qualified referrals",closed:"Closed / unavailable"};
 const link=code=>"https://unitedroadsfreight.com/driver-hub.html?apply=1"+(code?"&ref="+encodeURIComponent(code):"");
 const discord="https://discord.gg/QnFbwR48MJ";
 function reset(){
   epoch++;seq++;uid="";data=null;busy=false;$("nav").hidden=true;$("content").hidden=true;$("review").hidden=true;
   for(const id of ["metrics","leaderboard","milestones","reviews","resources"])$(id).replaceChildren();
   $("status").textContent="";$("link").value="";$("code").textContent="";$("copy").disabled=true;$("refresh").disabled=false;
 }
 function authorize(user,allowed){uid=allowed?user.uid:"";$("nav").hidden=!uid;}
 async function copy(text){
   try{await navigator.clipboard.writeText(text);$("status").textContent="Copied to clipboard.";}
   catch{$("status").textContent="Clipboard unavailable. Select and copy the text manually.";}
 }
 function resources(code){
   const apply=link(code),join=discord;
   const common="United Roads Freight (URF) is recruiting! Join a professional, realistic virtual trucking company in American Truck Simulator and Euro Truck Simulator 2. Drivers 18+, SCS Convoy and single-player, flexible activity, mandatory orientation and training. We are also looking for leadership as we grow.";
   const posts=[
      ["Facebook recruitment",common+"\n\nApply through our website: "+apply+"\nDiscord: "+join+"\n\nUnited in Strength. Driven by Reliability. Delivered with Excellence."],
      ["Discord recruitment","🚛 "+common+"\nApply: "+apply+"\nDiscord: "+join+"\nPlease post only where recruitment is permitted."],
      ["Short social caption","Ready to hit the road with URF? ATS & ETS2 · 18+ · realistic trucking · SCS Convoy. Apply: "+apply+"\n#UnitedRoadsFreight #ATS #ETS2 #VirtualTrucking"]
   ];
   $("resources").replaceChildren();
   for(const [title,body] of posts){
     const card=el("article",undefined,"dash-card"),h=el("h4",title),area=el("textarea");
     area.value=body;area.readOnly=true;area.rows=5;area.setAttribute("aria-label",title);
     const button=el("button","COPY POST","secondary");button.type="button";button.style.width="auto";button.addEventListener("click",()=>copy(area.value));card.append(h,area,button);$("resources").append(card);
   }
 }
 function render(d){
   $("content").hidden=false;$("code").textContent=d.code||"Employee ID pending";
   $("link").value=link(d.code);$("copy").disabled=false;
   $("link-hint").textContent=d.code?"Share your personal link or code. Applicants must choose to include it when applying.":"You can share the general application link now. A personal referral code becomes available once your permanent Employee ID is registered.";
   $("metrics").replaceChildren(...Object.entries(labels).map(([key,label])=>{const card=el("div",undefined,"profile-field");card.append(el("small",label),el("strong",String(d.counts[key]||0)));return card;}));
   $("milestones").replaceChildren();
   for(const m of d.milestones){const row=el("p",(d.counts.qualified>=m.threshold?"Earned · ":"")+m.title+" — "+m.threshold+" qualified referral"+(m.threshold===1?"":"s"));$("milestones").append(row);}
   $("month").textContent="Qualification month: "+d.month+" (Eastern time). Sorted by monthly, then lifetime qualified referrals.";
   const leaders=$("leaderboard");leaders.replaceChildren();
   if(!d.leaderboard.length){const row=el("tr"),cell=el("td","No qualified referrals yet.","muted");cell.colSpan=3;row.append(cell);leaders.replaceChildren(row);}
   for(const r of d.leaderboard){const row=el("tr");row.append(el("td",r.name),el("td",String(r.monthly)),el("td",String(r.lifetime)));leaders.append(row);}
   resources(d.code);$("review").hidden=!d.canReview;
 }
 async function reviewList(e,s,u){
   $("reviews").replaceChildren(el("p","Loading referrals for review…","muted"));
   try{
     const d=await call({operation:"referralReviewList"});if(!live(e,s,u))return;
     $("reviews").replaceChildren();
     if(!d.rows.length)$("reviews").append(el("p","No unqualified referral records yet.","muted"));
     for(const r of d.rows){
       const article=el("article",undefined,"training-record"),status=el("p",r.stage,"muted");
       article.append(el("h4",r.applicant),el("p","Referred by "+r.referrer+" · "+r.code),status);
       if(r.eligibleAt)article.append(el("p","Earliest qualification: "+new Date(r.eligibleAt).toLocaleDateString(),"muted"));
       if(r.canQualify){
         const btn=el("button","VERIFY AND QUALIFY","secondary");btn.type="button";btn.style.width="auto";
         btn.addEventListener("click",async()=>{
           if(busy||!live(e,s,u))return;
           if(!confirm("Confirm this applicant completed orientation and stayed active for at least 30 days afterward. This records official referral credit and may issue milestone awards."))return;
           busy=true;btn.disabled=true;$("status").textContent="Recording verified referral…";
           try{await call({operation:"referralQualify",id:r.id,confirmed:true});if(live(e,s,u)){busy=false;await open();if(uid===u&&auth.currentUser?.uid===u)$("status").textContent="Referral qualified."}}
           catch(err){if(live(e,s,u)){$("status").textContent=err?.message||"Unable to qualify referral.";btn.disabled=false;busy=false;}}
         });article.append(btn);
       }
       $("reviews").append(article);
     }
     if(d.total>d.limit)$("reviews").append(el("p","Showing "+d.limit+" of "+d.total+" unqualified records, ready referrals first.","muted"));
   }catch(err){if(live(e,s,u))$("reviews").replaceChildren(el("p",err?.message||"Review list unavailable.","muted"));}
 }
 async function open(){
   if(!uid||uid!==auth.currentUser?.uid||busy)return;
   const e=epoch,s=++seq,u=uid;
   $("content").hidden=true;$("review").hidden=true;$("status").textContent="Loading recruitment program…";$("refresh").disabled=true;
   try{const result=await call({operation:"referralDashboard"});if(!live(e,s,u))return;data=result;render(data);$("status").textContent="Referral dashboard loaded.";if(data.canReview)await reviewList(e,s,u);}
   catch(err){if(live(e,s,u))$("status").textContent=err?.message||"Recruitment program unavailable.";}
   finally{if(live(e,s,u))$("refresh").disabled=false;}
 }
 $("refresh").addEventListener("click",open);
 $("copy").addEventListener("click",()=>{if(uid&&uid===auth.currentUser?.uid&&data)copy($("link").value);});
 return {reset,authorize,open};
}
