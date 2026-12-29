export function createTestimonialsHub({auth,manageLeadership}){
 const $=id=>document.getElementById("testimonial-"+id);
 const el=(tag,txt,cls)=>{const e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e;};
 const call=async data=>(await manageLeadership(data)).data;
 const reasons=["Spam or duplicate","Harassment or abuse","Private information","Not based on URF experience","Other policy violation"];
 let uid="",epoch=0,seq=0,busy=false,review=null,profileName="";
 const active=(e,s,u)=>!!u&&u===auth.currentUser?.uid&&u===uid&&e===epoch&&s===seq;
 function reset(){
   uid="";epoch++;seq++;busy=false;review=null;profileName="";
   $("nav").hidden=true;$("form").hidden=true;$("moderation").hidden=true;$("moderation-list").replaceChildren();
   $("form").reset();$("review-state").textContent="";$("status").textContent="";$("withdraw").hidden=true;$("refresh").disabled=false;$("submit").disabled=false;$("withdraw").disabled=false;
 }
 function authorize(user,allowed){uid=allowed?user.uid:"";$("nav").hidden=!uid;}
 function displayPreview(){
   $("name-preview").textContent=$("anonymous").checked?"Public name: URF Driver":"Public name: "+profileName;
   const rating=Number($("rating").value);
   $("stars").textContent=rating>=1&&rating<=5?"★".repeat(rating)+"☆".repeat(5-rating):"☆☆☆☆☆";
 }
 function render(data){
   review=data.review;profileName=data.profileName;
   $("review-state").textContent=review?"Status: "+review.status+(review.moderationReason?" · "+review.moderationReason:""):"No testimonial submitted yet.";
   $("form").hidden=false;$("rating").value=review?String(review.rating):"";
   $("body").value=review?.body||"";$("anonymous").checked=review?review.anonymous:true;
   $("consent").checked=false;
   $("submit").textContent=review?"SUBMIT UPDATED REVIEW":"SUBMIT REVIEW";
   $("withdraw").hidden=!review||review.status==="Withdrawn";
   displayPreview();$("moderation").hidden=!data.canModerate;
 }
 async function loadModeration(e,s,u){
   $("moderation-list").replaceChildren(el("p","Loading moderation queue…","muted"));
   try{
     const d=await call({operation:"testimonialList"});if(!active(e,s,u))return;
     $("moderation-list").replaceChildren();
     if(!d.reviews.length)$("moderation-list").append(el("p","No submitted or published testimonials yet.","muted"));
     for(const r of d.reviews){
       const card=el("article",undefined,"training-record");
       const body=el("p",r.body);body.style.whiteSpace="pre-wrap";body.style.overflowWrap="anywhere";
       card.append(el("h4",r.memberName||"URF member"),el("p",r.rating+" / 5 stars · "+r.status),el("p","Public display: "+r.displayName,"muted"),body);
       if(r.canModerate){
         const actions=el("div");actions.style.display="flex";actions.style.flexWrap="wrap";actions.style.gap="8px";
         const reason=el("select");reason.setAttribute("aria-label","Moderation reason for "+(r.memberName||"member"));
         const placeholder=el("option","Select policy reason");placeholder.value="";reason.append(placeholder);
         for(const v of reasons){const option=el("option",v);option.value=v;reason.append(option);}
         if(r.status==="Pending")actions.append(actionButton("APPROVE AND PUBLISH","approve",r,reason));
         reason.style.width="auto";reason.style.maxWidth="100%";actions.append(reason,actionButton(r.status==="Approved"?"UNPUBLISH":"REJECT",""+(r.status==="Approved"?"unpublish":"reject"),r,reason));card.append(actions);
       }else card.append(el("p","Another moderator must review your own testimonial.","muted"));
       $("moderation-list").append(card);
     }
   }catch(error){if(active(e,s,u))$("moderation-list").replaceChildren(el("p",error?.message||"Moderation queue unavailable.","muted"));}
 }
 function actionButton(label,action,r,reason){
   const button=el("button",label,action==="approve"?"":"secondary");button.type="button";button.style.width="auto";
   button.addEventListener("click",()=>{
     if(action!=="approve"&&!reason.value){$("status").textContent="Choose a policy reason before removing a testimonial.";reason.focus();return;}
     if(!confirm(action==="approve"?"Publish this rating and testimonial to the public URF homepage?": "Remove this testimonial from public display or reject it for the selected policy reason?"))return;
     save({operation:"testimonialModerate",id:r.id,revision:r.revision,action,reason:reason.value},button);
   });return button;
 }
 async function open(){
   if(!uid||uid!==auth.currentUser?.uid||busy)return;
   const e=epoch,s=++seq,u=uid;
   $("form").hidden=true;$("moderation").hidden=true;$("refresh").disabled=true;$("status").textContent="Loading testimonials…";
   try{
     const data=await call({operation:"testimonialMine"});if(!active(e,s,u))return;
     render(data);$("status").textContent="";
     if(data.canModerate)await loadModeration(e,s,u);
   }catch(error){if(active(e,s,u))$("status").textContent=error?.message||"Testimonials unavailable.";}
   finally{if(active(e,s,u))$("refresh").disabled=false;}
 }
 async function save(payload,button){
   if(busy||!uid||uid!==auth.currentUser?.uid)return;
   const e=epoch,s=seq,u=uid;busy=true;button.disabled=true;$("refresh").disabled=true;$("status").textContent="Saving testimonial…";
   try{
     await call(payload);if(!active(e,s,u))return;
     busy=false;button.disabled=false;await open();if(uid===u&&auth.currentUser?.uid===u)$("status").textContent=payload.operation==="testimonialSubmit"?"Submitted for leadership moderation.":payload.operation==="testimonialWithdraw"?"Testimonial withdrawn.":"Moderation action saved.";
   }catch(error){if(active(e,s,u)){$("status").textContent=error?.message||"Unable to save testimonial.";busy=false;button.disabled=false;$("refresh").disabled=false;}}
 }
 $("rating").addEventListener("change",displayPreview);$("anonymous").addEventListener("change",displayPreview);
 $("refresh").addEventListener("click",open);
 $("form").addEventListener("submit",event=>{
   event.preventDefault();
   if(review?.status==="Approved"&&!confirm("Submitting an edit removes your existing review from the public website until leadership approves the updated version. Continue?"))return;
   save({operation:"testimonialSubmit",rating:Number($("rating").value),body:$("body").value,anonymous:$("anonymous").checked,consent:$("consent").checked,revision:review?.revision||0},$("submit"));
 });
 $("withdraw").addEventListener("click",()=>{
   if(review&&confirm("Withdraw this testimonial and remove it from the public website?"))save({operation:"testimonialWithdraw",revision:review.revision},$("withdraw"));
 });
 return {reset,authorize,open};
}
