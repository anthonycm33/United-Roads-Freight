// Public role-specific questionnaire; the server validates the same versioned schema.
export function createStaffApplicationForm({form,schema,message}){
  const doc=form.ownerDocument, $=id=>doc.getElementById(id);
  const container=$("question-sections"), position=$("positionId"), previous=$("prev"), next=$("next"), submit=$("submit");
  let role=null, current=0, steps=[], indicators=[], fields=new Map(), acknowledgmentFields=new Map(), consent=null, busy=false;
  function node(tag,text){const el=doc.createElement(tag);if(text!=null)el.textContent=text;return el;}
  function selectRole(value){
    if(role===value&&steps.length)return;
    if(!Object.hasOwn(schema.roles,value))return;
    // Keep only common applicant information when changing positions; role answers are distinct.
    const prior=Object.fromEntries([...fields].filter(([key])=>schema.roles[value][0].questions.some(q=>q.id===key)).map(([key,data])=>[key,data.input.value]));
    role=value;current=0;fields=new Map();acknowledgmentFields=new Map();container.replaceChildren();$("step-list").replaceChildren();
    steps=schema.roles[role].map((section,index)=>{
      const step=node("fieldset");step.dataset.staffStep=String(index);
      const legend=node("legend",section.title);legend.tabIndex=-1;step.append(legend);
      const li=node("li",["Information","Experience","Responsibilities","Commitment"][index]);$("step-list").append(li);
      for(const q of section.questions){
        const wrapper=node("div");wrapper.className="question";
        const label=node("label",q.label);label.htmlFor="staff-q-"+q.id;
        const input=node(q.type==="choice"?"select":q.type==="textarea"?"textarea":"input");
        input.id=label.htmlFor;input.name=q.id;
        if(q.type==="choice"){
          const placeholder=new Option("Select an answer","");placeholder.disabled=true;input.append(placeholder,...q.options.map(option=>new Option(option,option)));
          input.value="";
        }else if(q.type!=="textarea"){input.type=q.type; if(q.type==="number"){input.min=q.min;input.max=q.max;input.step="1";}}
        if(q.type!=="number"&&q.type!=="choice")input.maxLength=q.maxLength||2000;
        if(q.autocomplete)input.autocomplete=q.autocomplete;
        input.required=!q.optional;
        if(Object.hasOwn(prior,q.id))input.value=prior[q.id];
        fields.set(q.id,{q,input,wrapper});
        wrapper.append(label,input);step.append(wrapper);
      }
      container.append(step);return step;
    });
    indicators=[...$("step-list").children];
    const ack=node("section");ack.className="acknowledgments";ack.append(node("h3","Required acknowledgments"));
    for(const item of schema.acknowledgments){
      const label=node("label"),input=node("input");input.type="checkbox";input.required=true;input.name="ack-"+item.id;label.append(input,node("span",item.label));ack.append(label);acknowledgmentFields.set(item.id,input);
    }
    // Retain the original, explicit privacy permission (separate from the six policy statements).
    const label=node("label");consent=node("input");consent.type="checkbox";consent.required=true;consent.name="consent";label.append(consent,node("span","I consent to authorized URF leadership reviewing my information and contacting me about this application."));ack.append(label);
    const privacy=node("p","Applications are private. Approval does not automatically create a Driver Hub account or grant staff access.");privacy.className="muted";ack.append(privacy);steps.at(-1).append(ack);
    message.textContent="";render();
  }
  function syncConditional(){
    for(const {q,input,wrapper} of fields.values()){
      const relevant=!q.when||fields.get(q.when.id)?.input.value===q.when.value;
      wrapper.hidden=!relevant;input.disabled=busy||!relevant;input.required=relevant&&!q.optional;
      if(!relevant)input.setCustomValidity("");
    }
  }
  function render(focus=false){
    steps.forEach((step,index)=>step.hidden=index!==current);
    indicators.forEach((li,index)=>{li.classList.toggle("complete",index<current);if(index===current)li.setAttribute("aria-current","step");else li.removeAttribute("aria-current");});
    $("step-label").textContent="Step "+(current+1)+" of "+steps.length;
    $("step-name").textContent=schema.roles[role][current].title;$("step-progress").value=current+1;
    previous.hidden=current===0;next.hidden=current===steps.length-1;submit.hidden=current!==steps.length-1;
    syncConditional();if(focus)steps[current].querySelector("legend").focus();
  }
  function invalid(index){
    for(const input of steps[index].querySelectorAll("input,select,textarea")){
      if(input.disabled)continue;
      input.setCustomValidity("");
      if(input.required&&["text","textarea","email"].includes(input.type)&&!input.value.trim())input.setCustomValidity("Please enter an answer.");
      if(!input.checkValidity())return input;
    }return null;
  }
  function showInvalid(input,index){current=index;render();input.focus();input.reportValidity();message.textContent="Please complete or correct the highlighted answer.";}
  function advance(){if(busy||!steps.length)return;syncConditional();const problem=invalid(current);if(problem){showInvalid(problem,current);return;}if(current<steps.length-1){current++;message.textContent="";render(true);}}
  function validateForSubmit(){
    if(busy||!steps.length)return false;
    if(current!==steps.length-1){advance();return false;}
    syncConditional();
    for(let i=0;i<steps.length;i++){const problem=invalid(i);if(problem){showInvalid(problem,i);return false;}}
    return position.value===role;
  }
  function payload(){
    const answers={};for(const [key,{q,input}] of fields){if(input.disabled)continue;answers[key]=q.type==="number"?Number(input.value):input.value.trim();}
    return {positionId:role,division:"ATS",answers,acknowledgments:Object.fromEntries([...acknowledgmentFields].map(([key,input])=>[key,input.checked])),consent:consent.checked,website:form.elements.website.value};
  }
  function setBusy(value){busy=value;for(const control of form.querySelectorAll("input,select,textarea,button"))control.disabled=busy;syncConditional();}
  previous.addEventListener("click",()=>{if(!busy&&current>0){current--;message.textContent="";render(true);}});
  next.addEventListener("click",advance);
  form.addEventListener("input",event=>{event.target.setCustomValidity?.("");syncConditional();});
  form.addEventListener("change",syncConditional);
  return {selectRole,validateForSubmit,payload,setBusy};
}
