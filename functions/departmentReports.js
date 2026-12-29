"use strict";
const DEPARTMENTS = ["Operations","Training","Human Resources","Fleet Management","Safety & Compliance","Recruitment","Public Relations"];
const EXEC = new Set(["admin","coo"]);
const ROLE_DEPARTMENTS = {hr:["Human Resources","Recruitment"],chro:["Human Resources","Recruitment"],director_operations:["Operations"],operations_manager:["Operations"],cpro:["Public Relations"]};
const FIELDS = ["summary","achievements","concerns","priorities","support"];
const slug = department => department.toLowerCase().replace(/[^a-z]+/g,"-").replace(/-$/,"");
const text = (v,max=150) => typeof v==="string"?v.trim().slice(0,max):"";
const activeMember = (d,uid) => d.authUid===uid && ["active","approved","probation","on leave"].includes(text(d.status||d.driverStatus).toLowerCase());
function access(leader){
  if(EXEC.has(leader.role))return {departments:[...DEPARTMENTS],executive:true};
  if(leader.role==="department_manager")return {departments:DEPARTMENTS.includes(leader.department)?[leader.department]:[],executive:false};
  return {departments:Object.hasOwn(ROLE_DEPARTMENTS,leader.role)?ROLE_DEPARTMENTS[leader.role]:[],executive:false};
}
function monday(now=new Date()){
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const d=new Date(Date.UTC(+p.year,+p.month-1,+p.day));d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  return d.toISOString().slice(0,10);
}
function validWeek(week,current){
  if(typeof week!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(week))return false;
  const d=new Date(week+"T00:00:00Z"),c=new Date(current+"T00:00:00Z");
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===week&&d.getUTCDay()===1&&+d<=+c&&+c-+d<=52*7*86400000;
}
function form(input){
  const values={};for(const k of FIELDS){
    if(typeof input[k]!=="string"||input[k].length>3000)throw new Error("Each report field must be text under 3,000 characters.");
    values[k]=input[k].trim();
  }
  if(!values.summary||!values.priorities)throw new Error("Summary and next-week priorities are required.");
  return values;
}
const iso=v=>v?.toDate?.().toISOString()||"";
function project(snap){
  if(!snap.exists)return null;
  const d=snap.data();
  const result={submittedBy:text(d.submittedByName),submittedAt:iso(d.submittedAt),acknowledgedAt:iso(d.acknowledgedAt),acknowledgedBy:text(d.acknowledgedByName),staffCount:Number.isSafeInteger(d.staffCount)?d.staffCount:null};
  for(const k of FIELDS)result[k]=text(d[k],3000);
  return result;
}
async function handleDepartmentReports(request,{db,FieldValue,HttpsError,now=new Date()}){
  const fail=(code,message)=>{throw new HttpsError(code,message);};
  const uid=request.auth?.uid;if(!uid)fail("unauthenticated","Sign in to continue.");
  const input=request.data||{},op=input.operation;
  if(!["departmentReports","submitDepartmentReport","ackDepartmentReport"].includes(op))fail("invalid-argument","Unknown report operation.");
  const [leaderSnap,own]=await Promise.all([db.collection("leadership").doc(uid).get(),db.collection("drivers").where("authUid","==",uid).limit(2).get()]);
  const leader=leaderSnap.exists?leaderSnap.data():{},scope=access(leader);
  if(own.docs.length!==1||!activeMember(own.docs[0].data(),uid)||!scope.departments.length)fail("permission-denied","Active approved URF leadership membership is required.");
  const currentWeek=monday(now),week=input.week===undefined?currentWeek:input.week;
  if(!validWeek(week,currentWeek))fail("invalid-argument","Select a Monday within the last 52 weeks.");
  const ref=department=>db.collection("departmentReports").doc(slug(department)).collection("weeks").doc(week);
  const count=async department=>{
    const snapshot=await db.collection("drivers").where("department","==",department).select("authUid","status","driverStatus").get();
    return new Set(snapshot.docs.map(d=>d.data()).filter(d=>typeof d.authUid==="string"&&d.authUid&&activeMember(d,d.authUid)).map(d=>d.authUid)).size;
  };
  if(op==="departmentReports"){
    const reports=await Promise.all(scope.departments.map(async department=>({department,report:project(await ref(department).get()),staffCount:await count(department)})));
    return {week,currentWeek,executive:scope.executive,reports};
  }
  if(!scope.departments.includes(input.department))fail("permission-denied","You cannot report for this department.");
  if(op==="ackDepartmentReport"&&!scope.executive)fail("permission-denied","Only the CEO or COO can acknowledge a report.");
  const target=ref(input.department),name=text(leader.displayName||leader.name||own.docs[0].data().name)||"URF leadership";
  if(op==="submitDepartmentReport"){
    let values;try{values=form(input);}catch(e){fail("invalid-argument",e.message);}
    const staffCount=await count(input.department);
    await db.runTransaction(async tx=>{
      if((await tx.get(target)).exists)fail("already-exists","A report has already been submitted for this department and week.");
      tx.create(target,{...values,department:input.department,week,staffCount,submittedByUid:uid,submittedByName:name,submittedAt:FieldValue.serverTimestamp()});
    });
  }else{
    await db.runTransaction(async tx=>{
      const snap=await tx.get(target);
      if(!snap.exists)fail("not-found","No report exists for this department and week.");
      if(snap.data().acknowledgedAt)fail("already-exists","This report has already been acknowledged.");
      tx.update(target,{acknowledgedByUid:uid,acknowledgedByName:name,acknowledgedAt:FieldValue.serverTimestamp()});
    });
  }
  return {success:true};
}
module.exports={handleDepartmentReports,access,activeMember,monday,validWeek,form,project};
