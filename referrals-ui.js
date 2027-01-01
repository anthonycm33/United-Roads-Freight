// UI for the private recruitment program. All authorization, attribution and credit are server-enforced.
export function createReferralHub({auth,manageLeadership}){
 const $=id=>document.getElementById("referral-"+id);
 const el=(tag,value,cls)=>{const e=document.createElement(tag);if(value!==undefined)e.textContent=value;if(cls)e.className=cls;return e;};
 const call=async data=>(await manageLeadership(data)).data;
 const rewardArea=el("div");$("milestones").after(rewardArea);
 const rewardQueue=el("div");$("reviews").after(rewardQueue);
 let epoch=0,seq=0,uid="",data=null,busy=false;
 const live=(e,s,u)=>e===epoch&&s===seq&&u&&auth.currentUser?.uid===u&&uid===u;
 const labels={referred:"Referred applicants",pending:"Awaiting HR approval",orientation:"Orientation pending",retention:"30-day retention",ready:"Ready for HR verification",qualified:"Qualified referrals",closed:"Closed / unavailable"};
 const link=code=>"https://unitedroadsfreight.com/driver-hub.html?apply=1"+(code?"&ref="+encodeURIComponent(code):"");
 const discord="https://discord.gg/QnFbwR48MJ";
 function reset(){
   epoch++;seq++;uid="";data=null;busy=false;$("nav").hidden=true;$("content").hidden=true;$("review").hidden=true;
   for(const id of ["metrics","leaderboard","milestones","reviews","resources"])$(id).replaceChildren();
   rewardArea.replaceChildren();rewardQueue.replaceChildren();
   $("status").textContent="";$("link").value="";$("code").textContent="";$("copy").disabled=true;$("refresh").disabled=false;
 }
 function authorize(user,allowed){uid=allowed?user.uid:"";$("nav").hidden=!uid;}
 async function copy(text){
   try{await navigator.clipboard.writeText(text);$("status").textContent="Copied to clipboard.";}
   catch{$("status").textContent="Clipboard unavailable. Select and copy the text manually.";}
 }
 function resources(code){
   const apply=link(code),join=discord;
   const common="United Roads Freight (URF) is recruiting! Join a professional, realistic virtual trucking company in American Truck Simulator. Drivers 18+, SCS Convoy and single-player, flexible activity, mandatory orientation and training. We are also looking for leadership as we grow.";
   const posts=[
      ["Facebook recruitment",common+"\n\nApply through our website: "+apply+"\nDiscord: "+join+"\n\nUnited in Strength. Driven by Reliability. Delivered with Excellence."],
      ["Discord recruitment","🚛 "+common+"\nApply: "+apply+"\nDiscord: "+join+"\nPlease post only where recruitment is permitted."],
      ["Short social caption","Ready to hit the road with URF? ATS · 18+ · realistic trucking · SCS Convoy. Apply: "+apply+"\n#UnitedRoadsFreight #ATS #VirtualTrucking"]
   ];
   $("resources").replaceChildren();
   for(const [title,body] of posts){
     const card=el("article",undefined,"dash-card"),h=el("h4",title),area=el("textarea");
     area.value=body;area.readOnly=true;area.rows=5;area.setAttribute("aria-label",title);
     const button=el("button","COPY POST","secondary");button.type="button";button.style.width="auto";button.addEventListener("click",()=>copy(area.value));card.append(h,area,button);$("resources").append(card);
   }
 }
 function rewardPanel(d){
   rewardArea.replaceChildren();
   if(!d.rewards)return; // Compatible with the previous callable during deployment.
   const earned=d.milestones.filter(m=>d.counts.qualified>=m.threshold).at(-1);
   const next=d.milestones.find(m=>m.threshold>d.counts.qualified);
   rewardArea.append(el("h4","Your recruitment rank: "+(earned?.rank||earned?.title||"Not yet ranked")),
      el("p",next?(next.threshold-d.counts.qualified)+" more qualified referrals to "+(next.rank||next.title)+".":"All recruitment milestones reached."),
      el("h4","Milestone rewards"),el("p","Rewards require separate HR or executive approval. Monetary rewards are disabled.","muted"));
   const table=el("table");table.style.width="100%";const head=el("tr");for(const label of ["Milestone","Reward","Status"])head.append(el("th",label));table.append(head);
   for(const m of d.milestones){
     const grant=d.approvedRewards.find(g=>g.threshold===m.threshold);
     const option=d.rewards[m.threshold],row=el("tr");
     row.append(el("td",String(m.threshold)),el("td",grant?.label||d.rewardOptions[option]),el("td",grant?"Approved (manual fulfillment)":option==="none"?"Not offered":d.counts.qualified>=m.threshold?"Awaiting approval":"Not yet earned"));table.append(row);
   }
   rewardArea.append(table);
   if(d.canConfigureRewards){
     const form=el("div",undefined,"training-record");form.append(el("h4","Executive reward settings"),el("p","Configure future approvals only. Previously approved rewards are unchanged.","muted"));
     const fields=new Map();
     for(const m of d.milestones){
       const label=el("label",m.title+" ("+m.threshold+")"),select=el("select");
       select.id="referral-reward-"+m.threshold;label.htmlFor=select.id;
       for(const [key,value] of Object.entries(d.rewardOptions)){const o=el("option",value);o.value=key;select.append(o);}
       select.value=d.rewards[m.threshold];fields.set(m.threshold,select);form.append(label,select);
     }
     const save=el("button","SAVE REWARD SETTINGS","secondary");save.type="button";save.style.width="auto";
     save.addEventListener("click",async()=>{
       if(!confirm("Save these non-monetary milestone rewards for future approvals?"))return;
       await rewardAction({operation:"referralRewardConfig",rewards:Object.fromEntries([...fields].map(([n,select])=>[n,select.value]))},"Reward settings saved.",save);
     });
     form.append(save);rewardArea.append(form);
   }
 }
 async function rewardAction(payload,success,button){
   if(busy||!uid||uid!==auth.currentUser?.uid)return;
   const e=epoch,s=seq,u=uid;busy=true;button.disabled=true;$("status").textContent="Saving reward…";
   try{await call(payload);if(live(e,s,u)){busy=false;await open();if(uid===u&&auth.currentUser?.uid===u)$("status").textContent=success;}}
   catch(err){if(live(e,s,u)){$("status").textContent=err?.message||"Unable to save reward.";busy=false;button.disabled=false;}}
 }
 async function loadRewards(e,s,u){
   rewardQueue.replaceChildren(el("h4","Manual reward approvals"),el("p","Loading eligible milestone rewards…","muted"));
   try{
     const d=await call({operation:"referralRewardQueue"});if(!live(e,s,u))return;
     rewardQueue.replaceChildren(el("h4","Manual reward approvals"),el("p","Approving records the reward; it does not deliver equipment or change fleet eligibility.","muted"));
     if(!d.rows.length)rewardQueue.append(el("p","No milestone rewards awaiting approval.","muted"));
     for(const r of d.rows){
       const card=el("article",undefined,"training-record");card.append(el("h4",r.name+" — "+r.rank),el("p",r.label+" · "+r.count+" qualified referrals"));
       const b=el("button","APPROVE REWARD","secondary");b.type="button";b.style.width="auto";b.disabled=!r.canApprove;
       if(!r.canApprove)card.append(el("p","Another authorized reviewer must approve your own reward.","muted"));
       b.addEventListener("click",async()=>{if(!live(e,s,u)||!confirm("Approve "+r.label+" for "+r.name+"? Fulfillment is manual."))return;await rewardAction({operation:"referralRewardApprove",driverDocId:r.driverDocId,threshold:r.threshold,option:r.option,confirmed:true},"Reward approved. Arrange fulfillment manually.",b);});
       card.append(b);rewardQueue.append(card);
     }
     if(d.total>d.rows.length)rewardQueue.append(el("p","Showing "+d.rows.length+" of "+d.total+" eligible rewards.","muted"));
   }catch(err){if(live(e,s,u))rewardQueue.replaceChildren(el("p",err?.message||"Reward approvals unavailable.","muted"));}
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
   rewardPanel(d);resources(d.code);$("review").hidden=!d.canReview;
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
           if(!confirm("Confirm this applicant completed orientation and stayed active for at least 30 days afterward. This records official referral credit and milestone recognition; equipment rewards require separate approval."))return;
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
   try{const result=await call({operation:"referralDashboard"});if(!live(e,s,u))return;data=result;render(data);$("status").textContent="Referral dashboard loaded.";if(data.canReview)await Promise.all([reviewList(e,s,u),data.rewards?loadRewards(e,s,u):Promise.resolve()]);}
   catch(err){if(live(e,s,u))$("status").textContent=err?.message||"Recruitment program unavailable.";}
   finally{if(live(e,s,u))$("refresh").disabled=false;}
 }
 $("refresh").addEventListener("click",open);
 $("copy").addEventListener("click",()=>{if(uid&&uid===auth.currentUser?.uid&&data)copy($("link").value);});
 return {reset,authorize,open};
}
