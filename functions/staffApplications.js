const { createHash } = require("node:crypto");
const QUESTION_SCHEMA = require("./staffApplicationQuestions.json");

const STAFF_OPERATIONS = new Set(["staffOpenings", "staffApply", "staffApplyV2", "staffSettings", "staffSaveSettings", "staffList", "staffPending", "staffReview", "staffDelete"]);
const REVIEW_ROLES = ["admin", "ceo", "coo", "hr", "chro", "director_operations", "operations_manager"];
const EXEC_ROLES = ["admin", "ceo", "coo"];
const STATUSES = ["pending", "under_review", "interview", "approved", "denied"];
const POSITIONS = [
  { id: "trainer", title: "Trainer", divisions: ["ATS"], description: "Help new drivers complete onboarding and training." },
  { id: "recruiter", title: "Recruiter", divisions: ["ATS"], description: "Recruit drivers and support applicant interviews and onboarding." }
];
const DEFAULT = { trainerOpen: false, recruiterOpen: false, revision: 0 };
const digest = value => createHash("sha256").update(value).digest("hex");
function settings(snap) {
  if (!snap.exists) return {...DEFAULT};
  const d = snap.data();
  return {trainerOpen:d.trainerOpen===true, recruiterOpen:d.recruiterOpen===true, revision:d.revision||0};
}
function openings(s) {
  return POSITIONS.filter(p => s[p.id+"Open"]);
}
function str(value, label, max, HttpsError, required=true) {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    throw new HttpsError("invalid-argument", label+" must be "+(required?"1–":"0–")+max+" characters.");
  return value.trim();
}
function applicant(d, HttpsError) {
  const a = d.application || {};
  if (a.adult !== true || a.consent !== true || a.website) throw new HttpsError("invalid-argument","Confirm the age requirement and consent.");
  const email = str(a.email, "Email", 254, HttpsError).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError("invalid-argument","Enter a valid email address.");
  const positionId = str(a.positionId, "Position", 30, HttpsError);
  const position = POSITIONS.find(p=>p.id===positionId);
  if (!position || !position.divisions.includes(a.division)) throw new HttpsError("invalid-argument","Choose an eligible position and division.");
  return {positionId, positionTitle: position.title, division:a.division, email,
    name:str(a.name,"Name",100,HttpsError), discord:str(a.discord,"Discord username",100,HttpsError),
    experience:str(a.experience,"Experience",2000,HttpsError), availability:str(a.availability,"Availability",500,HttpsError),
    motivation:str(a.motivation,"Motivation",2000,HttpsError), qualifications:str(a.qualifications,"Qualifications",2000,HttpsError),
    goals:str(a.goals,"Goals",2000,HttpsError), adult:true, consent:true};
}
// Store the server-approved question text with each answer so older versions remain readable.
function applicantV2(d, HttpsError) {
  const a=d.application;
  const fail=message=>{throw new HttpsError("invalid-argument",message);};
  if(!a||typeof a!=="object"||Array.isArray(a)||a.website||a.consent!==true)fail("Check the application.");
  const position=POSITIONS.find(p=>p.id===a.positionId);
  if(!position||a.division!=="ATS")fail("Choose an eligible ATS position.");
  if(!a.answers||typeof a.answers!=="object"||Array.isArray(a.answers))fail("Application answers are required.");
  if(!a.acknowledgments||typeof a.acknowledgments!=="object"||Array.isArray(a.acknowledgments)||
    QUESTION_SCHEMA.acknowledgments.some(q=>a.acknowledgments[q.id]!==true))fail("All six acknowledgments are required.");
  const answers={}, sections=[];
  for(const section of QUESTION_SCHEMA.roles[position.id]){
    const recorded=[];
    for(const q of section.questions){
      if(q.when&&answers[q.when.id]!==q.when.value)continue;
      let value=a.answers[q.id];
      if(q.type==="number"){
        if(!Number.isInteger(value)||value<q.min||value>q.max)fail("Applicants must be at least 18 years old.");
      }else if(q.type==="choice"){
        if(typeof value!=="string"||!q.options.includes(value))fail("Check: "+q.label);
      }else {
        if(q.optional&&value==null)value="";
        value=str(value,q.label,q.maxLength||2000,HttpsError,!q.optional);
        if(q.type==="email"){
          value=value.toLowerCase();
          if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))fail("Enter a valid email address.");
        }
      }
      answers[q.id]=value;
      recorded.push({id:q.id,question:q.label,answer:value});
    }
    sections.push({title:section.title,answers:recorded});
  }
  return {applicationVersion:2,positionId:position.id,positionTitle:position.title,division:"ATS",
    name:answers.name,discord:answers.discord,email:answers.email,age:answers.age,adult:true,consent:true,
    sections,acknowledgments:QUESTION_SCHEMA.acknowledgments.map(q=>({id:q.id,statement:q.label,confirmed:true}))};
}
async function handleStaffApplication(request,{db,FieldValue,HttpsError}) {
  const d=request.data||{}, op=d.operation;
  const config=db.collection("staffRecruitment").doc("settings");
  const apps=db.collection("staffApplications");
  if(op==="staffOpenings") return {positions:openings(settings(await config.get()))};
  if(op==="staffApply"||op==="staffApplyV2") {
    const a=op==="staffApplyV2"?applicantV2(d,HttpsError):applicant(d,HttpsError);
    // Duplicate responses never disclose whether an email has applied.
    const ref=apps.doc(digest(a.email+"|"+a.positionId));
    const ip=request.rawRequest?.ip;
    if(!ip) throw new HttpsError("unavailable","Unable to validate this submission. Try again.");
    const rate=db.collection("staffApplicationRate").doc(digest(ip));
    await db.runTransaction(async tx=>{
      const [cfg,previous,rateSnap]=await Promise.all([tx.get(config),tx.get(ref),tx.get(rate)]);
      if(!openings(settings(cfg)).some(p=>p.id===a.positionId)) throw new HttpsError("failed-precondition","This position is no longer open. Refresh the form.");
      const now=Date.now(), old=rateSnap.data()||{};
      const same=typeof old.windowStart==="number" && now-old.windowStart<3600000;
      if(same && old.count>=5) throw new HttpsError("resource-exhausted","Too many submissions. Please try again later.");
      tx.set(rate,{windowStart:same?old.windowStart:now,count:same?old.count+1:1,expiresAt:new Date(now+86400000)});
      if(!previous.exists) tx.create(ref,{...a,status:"pending",createdAt:FieldValue.serverTimestamp(),revision:0,internalNotes:"",interviewDate:"",interviewTime:"",interviewerName:"",interviewResult:""});
    });
    return {success:true};
  }
  if(!request.auth) throw new HttpsError("unauthenticated","Sign in to continue.");
  const uid=request.auth.uid;
  const leader=db.collection("leadership").doc(uid);
  const role=(await leader.get()).get("role");
  if(!REVIEW_ROLES.includes(role)) throw new HttpsError("permission-denied","Staff application review is restricted.");
  if(op==="staffSettings") return {settings:settings(await config.get()), canConfigure:EXEC_ROLES.includes(role)};
  if(op==="staffSaveSettings") {
    if(!EXEC_ROLES.includes(role)) throw new HttpsError("permission-denied","Only executive leadership can configure openings.");
    const v=d.settings||{};
    for(const key of ["trainerOpen","recruiterOpen"]) if(typeof v[key]!=="boolean") throw new HttpsError("invalid-argument","Invalid opening settings.");
    return db.runTransaction(async tx=>{
      const [snap,actor]=await Promise.all([tx.get(config),tx.get(leader)]);
      if(!EXEC_ROLES.includes(actor.get("role"))) throw new HttpsError("permission-denied","Executive access required.");
      const old=settings(snap);
      if(v.revision!==old.revision) throw new HttpsError("aborted","Settings changed. Refresh and try again.");
      const next={trainerOpen:v.trainerOpen,recruiterOpen:v.recruiterOpen,revision:old.revision+1};
      tx.set(config,{...next,updatedBy:uid,updatedAt:FieldValue.serverTimestamp()},{merge:true});
      return {settings:next,canConfigure:true};
    });
  }
  if(op==="staffPending") return {count:(await apps.where("status","==","pending").count().get()).data().count};
  if(op==="staffList") {
    const status=d.status;
    if(!STATUSES.includes(status)&&status!=="all") throw new HttpsError("invalid-argument","Invalid status.");
    let q=status==="all"?apps:apps.where("status","==",status);
    q=q.orderBy("__name__").limit(51);
    if(d.cursor) {
      if(!/^[a-f0-9]{64}$/.test(d.cursor)) throw new HttpsError("invalid-argument","Invalid page.");
      q=q.startAfter(d.cursor);
    }
    const result=await q.get();
    const records=result.docs.slice(0,50).map(doc=>{
      const a=doc.data();
      return {...a,id:doc.id,createdAt:a.createdAt?.toDate().toISOString()||null,reviewUpdatedAt:a.reviewUpdatedAt?.toDate().toISOString()||null};
    });
    return {records,nextCursor:result.docs.length>50?records.at(-1).id:null};
  }
  if(!["staffReview","staffDelete"].includes(op) || !/^[a-f0-9]{64}$/.test(d.id||"")) throw new HttpsError("invalid-argument","Invalid application operation.");
  const ref=apps.doc(d.id);
  return db.runTransaction(async tx=>{
    const [snap,actor]=await Promise.all([tx.get(ref),tx.get(leader)]);
    if(!REVIEW_ROLES.includes(actor.get("role"))) throw new HttpsError("permission-denied","Staff application review is restricted.");
    if(!snap.exists) throw new HttpsError("not-found","Application no longer exists.");
    if(d.revision!==snap.get("revision")) throw new HttpsError("aborted","Application changed. Refresh before editing.");
    if(op==="staffDelete"){tx.delete(ref);return {success:true};}
    const v=d.review||{};
    if(!STATUSES.includes(v.status)) throw new HttpsError("invalid-argument","Invalid status.");
    const review={status:v.status,internalNotes:str(v.internalNotes,"Internal notes",5000,HttpsError,false),
      interviewDate:str(v.interviewDate,"Interview date",10,HttpsError,false),
      interviewTime:str(v.interviewTime,"Interview time",5,HttpsError,false),
      interviewerName:str(v.interviewerName,"Interviewer",100,HttpsError,false),
      interviewResult:str(v.interviewResult,"Interview result",2000,HttpsError,false)};
    if(review.interviewDate&&!/^\d{4}-\d{2}-\d{2}$/.test(review.interviewDate))throw new HttpsError("invalid-argument","Invalid interview date.");
    if(review.interviewTime&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(review.interviewTime))throw new HttpsError("invalid-argument","Invalid interview time.");
    tx.update(ref,{...review,revision:d.revision+1,reviewUpdatedBy:uid,reviewUpdatedAt:FieldValue.serverTimestamp()});
    return {success:true};
  });
}
module.exports={STAFF_OPERATIONS,handleStaffApplication,openings,settings,applicant,applicantV2,DEFAULT};
