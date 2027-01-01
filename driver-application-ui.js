// ATS driver application V2. Authentication and submission stay in driver-hub.html.
const FIELD_IDS = Object.freeze({
  name:"reg-name", discord:"reg-discord", timeZone:"reg-time-zone",
  atsExperience:"reg-ats-time", previousVtc:"reg-vtc-history", previousVtcNames:"reg-vtc-names", previousVtcReason:"reg-vtc-leave",
  availableDays:"reg-days", scheduledConvoys:"reg-convoy", microphone:"reg-microphone", inactivityCommunication:"reg-inactivity",
  fleetUnderstanding:"reg-fleet", equipmentAgreement:"reg-equipment", modAgreement:"reg-mods", trainingAgreement:"reg-training",
  roadTestAgreement:"reg-road-test", realisticDriving:"reg-realism", handbookAgreement:"reg-handbook",
  reasonForJoining:"reg-why", professionalism:"reg-professional", goals:"reg-goals", leadershipInterest:"reg-leadership",
  heardAboutUs:"reg-source", referralCode:"reg-referral"
});
const ACK_IDS = Object.freeze({
  age:"reg-ack-age", accurate:"reg-ack-accurate", atsOnly:"reg-ack-ats",
  noGuarantee:"reg-ack-acceptance", recruitmentProcess:"reg-ack-process", companyPolicies:"reg-ack-policy"
});
const STEP_NAMES=["Applicant Information","ATS Experience","Availability and Communications","Company Policies and Training","Professionalism and Final Review"];
const ACK_LABELS={age:"18+ eligibility",accurate:"Information accuracy",atsOnly:"ATS-exclusive operations",noGuarantee:"No guarantee of acceptance",recruitmentProcess:"Recruitment, interview & training",companyPolicies:"Company policies"};
const confirmed=value=>value===true?"Confirmed":"Not recorded";

// Only V2 records use these groups. Legacy applications retain their original fields.
export function applicationV2Groups(data){
  return [
    ["Applicant information", [["Email",data.email],["Discord",data.discord],["Age",data.age],["Time zone",data.timeZone]]],
    ["ATS experience", [["ATS experience",data.atsExperience],["Previous VTC",data.previousVtc],
      ...(data.previousVtc==="Yes"?[["Previous VTC names",data.previousVtcNames],["Reason for leaving",data.previousVtcReason]]:[])]],
    ["Availability and communications", [["Available days",data.availableDays],["Convoys & events",data.scheduledConvoys],["Working microphone",data.microphone],["Inactivity communication",data.inactivityCommunication]]],
    ["Company policies and training", [["Fleet policy",data.fleetUnderstanding],["Assigned equipment",data.equipmentAgreement],["Required mods",data.modAgreement],["One-week training",data.trainingAgreement],["Road test (80/100)",data.roadTestAgreement],["Realistic driving",data.realisticDriving],["Handbook & chain of command",data.handbookAgreement]]],
    ["Professionalism and final questions", [["Reason for joining",data.reasonForJoining],["Professionalism",data.professionalism],["Goals",data.goals],["Leadership interest",data.leadershipInterest],["Recruitment source",data.heardAboutUs],["Referral code",data.referralCode]]],
    ["Applicant acknowledgments",Object.entries(ACK_LABELS).map(([key,label])=>[label,confirmed(data.acknowledgments?.[key])])]
  ];
}

export function createDriverApplicationWizard(form){
  const byId=id=>form.ownerDocument.getElementById(id);
  const steps=[...form.querySelectorAll("[data-ap-step]")];
  const indicators=[...byId("register-view").querySelectorAll(".ap-step-list li")];
  const previous=byId("ap-prev"),next=byId("ap-next"),submit=byId("register-submit");
  const followup=byId("reg-vtc-followup"),history=byId("reg-vtc-history");
  const followupInputs=[byId("reg-vtc-names"),byId("reg-vtc-leave")];
  const message=byId("register-status");
  let current=0,busy=false;
  const value=id=>byId(id).value.trim();

  function syncConditional(){
    const relevant=history.value==="Yes";
    followup.hidden=!relevant;
    for(const input of followupInputs){
      input.required=relevant;
      input.disabled=busy||!relevant;
      if(!relevant)input.setCustomValidity("");
    }
  }
  function payload(){
    const answers=Object.fromEntries(Object.entries(FIELD_IDS).map(([field,id])=>[field,value(id)]));
    if(answers.previousVtc!=="Yes"){
      answers.previousVtcNames="";
      answers.previousVtcReason="";
    }
    return {...answers,age:Number(value("reg-age")),referralCode:answers.referralCode.toUpperCase(),
      game:"American Truck Simulator",acknowledgments:Object.fromEntries(Object.entries(ACK_IDS).map(([key,id])=>[key,byId(id).checked]))};
  }
  function buildReview(){
    const root=byId("ap-review-body");
    root.replaceChildren();
    const data={...payload(),email:value("reg-email")};
    const doc=form.ownerDocument;
    const name=doc.createElement("p");name.textContent="Applicant: "+data.name;root.append(name);
    for(const [heading,fields] of applicationV2Groups(data).slice(0,4)){
      const label=doc.createElement("h4");label.textContent=heading;root.append(label);
      const list=doc.createElement("dl");
      for(const [key,answer] of fields){
        const dt=doc.createElement("dt");dt.textContent=key;
        const dd=doc.createElement("dd");dd.textContent=answer==null||answer===""?"Not entered":String(answer);
        list.append(dt,dd);
      }
      root.append(list);
    }
  }
  function render(focus=false){
    steps.forEach((step,index)=>step.hidden=index!==current);
    indicators.forEach((li,index)=>{
      if(index===current)li.setAttribute("aria-current","step");
      else li.removeAttribute("aria-current");
      li.classList.toggle("completed",index<current);
    });
    byId("ap-step-label").textContent="Step "+(current+1)+" of "+steps.length;
    byId("ap-step-name").textContent=STEP_NAMES[current];
    byId("ap-progress").value=current+1;
    previous.hidden=current===0;next.hidden=current===steps.length-1;submit.hidden=current!==steps.length-1;
    syncConditional();
    if(current===steps.length-1)buildReview();
    if(focus)steps[current].querySelector("legend").focus();
  }
  function firstInvalid(index){
    for(const input of steps[index].querySelectorAll("input,select,textarea")){
      if(input.disabled)continue;
      input.setCustomValidity("");
      if(input.required&&["text","textarea"].includes(input.type)&&!input.value.trim())input.setCustomValidity("Please enter an answer.");
      if(input.id==="reg-password"&&input.value.length<8)input.setCustomValidity("Create a password with at least 8 characters.");
      if(!input.checkValidity())return input;
    }
    return null;
  }
  function showInvalid(input,index){
    current=index;render();input.focus();input.reportValidity();message.textContent="Please complete or correct the highlighted answer.";
  }
  function advance(){
    if(busy)return;
    syncConditional();
    const invalid=firstInvalid(current);
    if(invalid){showInvalid(invalid,current);return;}
    if(current<steps.length-1){message.textContent="";current++;render(true);}
  }
  function validateForSubmit(){
    if(busy)return false;
    if(current!==steps.length-1){advance();return false;}
    syncConditional();
    for(let i=0;i<steps.length;i++){
      const invalid=firstInvalid(i);
      if(invalid){showInvalid(invalid,i);return false;}
    }
    return true;
  }
  function setBusy(value){
    busy=value;
    for(const control of form.querySelectorAll("input,select,textarea,button"))control.disabled=busy;
    syncConditional();
    byId("back-login").disabled=busy;
  }
  function reset(){
    form.reset();current=0;message.textContent="";
    for(const input of form.querySelectorAll("input,select,textarea"))input.setCustomValidity("");
    byId("ap-review").open=false;render();
  }
  previous.addEventListener("click",()=>{if(!busy&&current>0){message.textContent="";current--;render(true);}});
  next.addEventListener("click",advance);
  history.addEventListener("change",syncConditional);
  form.addEventListener("input",event=>event.target.setCustomValidity?.(""));
  render();
  return {payload,validateForSubmit,setBusy,reset};
}
