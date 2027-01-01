"use strict";
const {createHash}=require("node:crypto");
const {activeMember}=require("./departmentReports");
const OPERATIONS=new Set(["onboardingAccess","onboardingList","onboardingRelease"]);
const MANAGERS=new Set(["admin","coo","hr","chro","director_operations","operations_manager"]);
const RELEASE=new Set(["admin","coo","director_operations","operations_manager"]);
const LIMIT=1000;
const str=(v,max=120)=>typeof v==="string"?v.trim().slice(0,max):"";
const dateValue=v=>typeof v?.toMillis==="function"?v.toMillis():v instanceof Date?+v:typeof v==="string"?Date.parse(v):0;
const iso=v=>Number.isFinite(dateValue(v))&&dateValue(v)>0?new Date(dateValue(v)).toISOString():"";
const norm=v=>str(v).toLowerCase();
const status=d=>norm(d?.status||d?.driverStatus);
const orientation=d=>norm(d?.orientationStatus)==="approved"&&!!iso(d.orientationApprovedAt)&&!!str(d.driverId||d.employeeId);
const name=d=>str(d?.name||d?.displayName)||"URF member";
const validId=v=>typeof v==="string"&&v.length>0&&v.length<=1500&&!v.includes("/")&&v!=="."&&v!=="..";
const docRows=s=>s.docs.map(d=>({...d.data(),id:d.id}));
const etDate=now=>{const p=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day;};
function deadline(start){if(typeof start!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(start))return "";const d=new Date(start+"T00:00:00Z");if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==start)return "";d.setUTCDate(d.getUTCDate()+6);return d.toISOString().slice(0,10);}
function roleScope(leader,grant,profiles,uid){
 const member=profiles.length===1&&activeMember(profiles[0],uid);
 const manager=MANAGERS.has(leader.role),recruitManager=member&&leader.role==="department_manager"&&leader.department==="Recruitment";
 const trainer=leader.role==="trainer"&&leader.department==="Training";
 const recruiter=member&&grant.active===true&&grant.driverDocId===profiles[0].id;
 return {manager,recruitManager,trainer,recruiter,release:RELEASE.has(leader.role),allowed:manager||recruitManager||trainer||recruiter};
}
function requiredMods(rows){return rows.filter(m=>m.game==="ATS"&&m.requirement==="Required"&&!m.archived).map(m=>({id:m.id,name:str(m.name),version:str(m.version,80),revision:Number.isInteger(m.revision)?m.revision:0})).sort((a,b)=>a.id.localeCompare(b.id));}
function linkedAssets(rows,profile){return rows.filter(a=>a.status==="Assigned"&&a.assignedDriverUid===profile.authUid&&a.assignedDriverDocId===profile.id&&["Truck","Trailer"].includes(a.type)).map(a=>({id:a.id,type:a.type,number:str(a.number,40),revision:Number.isInteger(a.revision)?a.revision:0})).sort((a,b)=>a.id.localeCompare(b.id));}
function verifyToken(profile,grad,assets,mods){return createHash("sha256").update(JSON.stringify({profile:profile.id,uid:profile.authUid,clear:iso(profile.orientationApprovedAt),graduation:iso(grad.approvedAt),fast:!!grad.fastTrack,assets,mods})).digest("hex");}
function buildRow({app,rec,profile,training=[],graduation,release,assets=[],mods=[],conflict=false,today}){
 const uid=profile?.authUid||app?.uid||"";
 const row={key:profile?.id||app?.id||training[0]?.id||"",name:profile?name(profile):app?name(app):str(training[0]?.driverName)||"URF member",employeeId:str(profile?.employeeId||profile?.driverId,40),stage:"",department:"",responsible:"",tasks:[],due:false,canRelease:false};
 // Only the recruitment stage is projected before hiring. No contact details or private notes.
 if(conflict){return {...row,stage:"attention",department:"Human Resources",responsible:"HR",tasks:["Resolve duplicate or conflicting applicant/member records."]};}
 if(app&&status(app)==="pending"){
  if(profile){return {...row,stage:"attention",department:"Human Resources",responsible:"HR",tasks:["Pending application already has a linked driver profile. Reconcile before proceeding."]};}
  const ready=rec?.stage==="ready_for_hr"&&["recommend_approval","recommend_decline"].includes(rec.recommendation);
  const assigned=!!rec?.assigneeUid;
  return {...row,stage:ready?"hr_review":"recruitment",department:ready?"Human Resources":"Recruitment",responsible:ready?"HR":str(rec?.assigneeName)||"Unassigned recruiter",tasks:ready?["Review recruiter recommendation and decide application."]:!assigned?["Assign a recruiter."]:["Complete interview and submit recommendation."],due:!!(!ready&&rec?.followUpDate&&rec.followUpDate<=today)};
 }
 if(!profile)return {...row,stage:"attention",department:"Human Resources",responsible:"HR",tasks:["Application or training record is missing its linked driver profile."]};
 if(!activeMember(profile,uid))return {...row,stage:"inactive",department:"Human Resources",responsible:"HR",tasks:["Member is not active or approved."]};
 if(release&&release.driverUid===uid&&release.releasedAt)return {...row,stage:"complete",department:"Operations",responsible:str(release.releasedByName)||"Operations",releasedAt:iso(release.releasedAt),tasks:[],fastTrack:!!release.fastTrack};
 if(orientation(profile)){
  if(!graduation||graduation.driverUid!==uid||!iso(graduation.approvedAt)||iso(graduation.approvedAt)!==iso(profile.orientationApprovedAt))return {...row,stage:"historical",department:"Training",responsible:"Previously cleared",tasks:["Historical clearance; no new release is required by this tracker."]};
  const equipment=linkedAssets(assets,profile),hasTruck=equipment.some(a=>a.type==="Truck"),hasTrailer=equipment.some(a=>a.type==="Trailer");
  const tasks=[!hasTruck?"Assign a company truck.":"",!hasTrailer?"Assign a company trailer.":"","Verify required ATS mods and confirm active-duty release."].filter(Boolean);
  return {...row,stage:"operations",department:"Operations",responsible:"Operations",tasks,fastTrack:!!graduation.fastTrack,truck:equipment.filter(a=>a.type==="Truck").map(a=>a.number),trailer:equipment.filter(a=>a.type==="Trailer").map(a=>a.number),canRelease:hasTruck&&hasTrailer&&status(profile)!=="on leave",verificationToken:verifyToken(profile,graduation,equipment,mods),requiredMods:mods.map(({name,version})=>({name,version}))};
 }
 if(training.length!==1)return {...row,stage:"attention",department:"Human Resources",responsible:"HR / Training",tasks:[training.length?"Multiple active training records. Reconcile before proceeding.":"No current training record. HR must create or restore one."]};
 const t=training[0],checks=Array.isArray(t.dayChecks)?t.dayChecks.slice(0,7).filter(Boolean).length:0,road=t.roadTest||{};
 const passed=["completed","passed"].includes(norm(t.status))&&checks===7&&norm(road.result)==="passed"&&Number(road.total)>=80&&norm(road.approvalStatus)==="approved";
 const due=deadline(t.startDate);
 return {...row,stage:passed?"graduation":"training",department:"Training",responsible:passed?"HR / authorized supervisor":str(t.trainerName)||"Unassigned trainer",progress:checks,roadTest:road.submittedAt?norm(road.result)||"submitted":"not submitted",due:!!(due&&due<=today),tasks:passed?["Approve orientation clearance and issue permanent driver ID."]:[!t.trainerUid?"Assign a trainer.":"",checks<7?"Complete the seven-day checklist ("+checks+"/7).":"",norm(road.result)!=="passed"||Number(road.total)<80?"Complete passing ATS road test (80/100).":"",norm(road.approvalStatus)!=="approved"?"Obtain supervisor road-test approval.":"",!["completed","passed"].includes(norm(t.status))?"Mark training passed when requirements are met.":""].filter(Boolean)};
}
async function handleOnboarding(request,{db,FieldValue,HttpsError,now=new Date()}){
 const fail=(code,message)=>{throw new HttpsError(code,message);};
 const uid=request.auth?.uid,input=request.data||{};if(!uid)fail("unauthenticated","Sign in to continue.");
 if(!OPERATIONS.has(input.operation))fail("invalid-argument","Unknown onboarding operation.");
 const col=n=>db.collection(n),direct=r=>r.get();
 const read=async(reader,ref)=>{const s=await reader(ref.limit(LIMIT+1));if(s.docs.length>LIMIT)fail("resource-exhausted","Onboarding reporting limit reached; no partial records or actions are shown. Contact administration.");return docRows(s);};
 async function actor(reader){
  const [lead,grant,profiles]=await Promise.all([reader(col("leadership").doc(uid)),reader(col("recruitmentStaff").doc(uid)),read(reader,col("drivers").where("authUid","==",uid))]);
  return {scope:roleScope(lead.data()||{},grant.data()||{},profiles,uid),name:name(profiles[0]||lead.data()||{})};
 }
 const access=await actor(direct);if(input.operation==="onboardingAccess")return access.scope;
 if(!access.scope.allowed)fail("permission-denied","Onboarding staff access required.");
 if(input.operation==="onboardingRelease"){
  if(!access.scope.release)fail("permission-denied","Only Operations or executive leadership may release a driver.");
  if(!validId(input.profileId)||input.modsVerified!==true||input.releaseConfirmed!==true||typeof input.verificationToken!=="string")fail("invalid-argument","Review the requirements and confirm the release.");
  return db.runTransaction(async tx=>{
   const get=r=>tx.get(r),fresh=await actor(get);if(!fresh.scope.release)fail("permission-denied","Operations or executive access was revoked.");
   const profileRef=col("drivers").doc(input.profileId),gradRef=col("trainingGraduations").doc(input.profileId),releaseRef=col("onboardingReleases").doc(input.profileId);
   const [p,g,existing]=await Promise.all([get(profileRef),get(gradRef),get(releaseRef)]);
   if(!p.exists||!g.exists)fail("failed-precondition","A linked driver and recorded orientation clearance are required.");
   if(existing.exists)fail("already-exists","This onboarding has already been released.");
   const profile={...p.data(),id:p.id},grad=g.data();if(!validId(profile.authUid)||profile.authUid===uid)fail("failed-precondition","Another authorized leader must review this driver.");
   const [matches,assets,catalog,apps]=await Promise.all([read(get,col("drivers").where("authUid","==",profile.authUid)),read(get,col("fleetAssets").where("assignedDriverUid","==",profile.authUid)),read(get,col("officialMods")),read(get,col("applications").where("uid","==",profile.authUid))]);
   const approved=apps.filter(a=>status(a)==="approved"),pending=apps.filter(a=>status(a)==="pending");
   if(matches.length!==1||matches[0].id!==p.id||approved.length>1||pending.length)fail("failed-precondition","Resolve conflicting membership/application records before release.");
   const mods=requiredMods(catalog),row=buildRow({profile,graduation:grad,assets,mods,today:etDate(now)});
   if(!row.canRelease||row.verificationToken!==input.verificationToken)fail("failed-precondition","Requirements, equipment, or mod catalog changed. Refresh and verify before release.");
   tx.create(releaseRef,{driverUid:profile.authUid,driverDocId:profile.id,employeeId:str(profile.employeeId||profile.driverId,40),releasedBy:uid,releasedByName:fresh.name,releasedAt:FieldValue.serverTimestamp(),fastTrack:!!grad.fastTrack,modsVerified:true,requiredMods:mods,assets:linkedAssets(assets,profile),verificationToken:row.verificationToken});
   return {success:true};
  });
 }
 // Bounded joins are server-side; no raw application data, private notes or contact information leaves this function.
 const [apps,records,drivers,grad,releases,assets,catalog,rec]=await Promise.all(["applications","trainingRecords","drivers","trainingGraduations","onboardingReleases","fleetAssets","officialMods","recruitmentCases"].map(n=>read(direct,col(n))));
 const mods=requiredMods(catalog),scope=access.scope,today=etDate(now);
 const byUid=new Map(),cases=new Map(rec.map(x=>[x.id,x]));
 for(const a of apps.filter(a=>["pending","approved"].includes(status(a)))){const k=validId(a.uid)?a.uid:"missing:"+a.id;const group=byUid.get(k)||{apps:[],profiles:[],training:[]};group.apps.push(a);byUid.set(k,group);}
 for(const p of drivers){if(!validId(p.authUid))continue;const group=byUid.get(p.authUid)||{apps:[],profiles:[],training:[]};group.profiles.push(p);byUid.set(p.authUid,group);}
 for(const t of records){if(!validId(t.driverUid))continue;const group=byUid.get(t.driverUid)||{apps:[],profiles:[],training:[]};group.training.push(t);byUid.set(t.driverUid,group);}
 const gs=new Map(grad.map(x=>[x.id,x])),rs=new Map(releases.map(x=>[x.id,x])),rows=[];
 for(const [key,group] of byUid){
  const a=group.apps[0],p=group.profiles[0],g=p&&gs.get(p.id),r=p&&rs.get(p.id),c=a&&cases.get(a.id);
  if(!a&&!group.training.length&&!g&&!r)continue;
  const recruiterVisible=scope.recruitManager&&group.apps.length>0||scope.recruiter&&group.apps.some(app=>cases.get(app.id)?.assigneeUid===uid);
  const trainerVisible=scope.trainer&&(group.training.some(t=>t.trainerUid===uid)||g?.trainerUid===uid);
  if(!scope.manager&&!recruiterVisible&&!trainerVisible)continue;
  const row=buildRow({app:a,rec:c,profile:p,training:group.training,graduation:g,release:r,assets,mods,conflict:key.startsWith("missing:")||group.apps.length>1||group.profiles.length>1,today});
  if(!scope.manager){
   // Scoped staff only receive stage, responsible department and their own work items.
   delete row.employeeId;delete row.truck;delete row.trailer;delete row.requiredMods;delete row.verificationToken;row.canRelease=false;
   if(row.department!=="Recruitment"||!recruiterVisible){if(row.department!=="Training"||!trainerVisible){row.tasks=[];row.responsible=row.department;row.due=false;}}
  }
  if(!scope.release||p?.authUid===uid){row.canRelease=false;delete row.verificationToken;delete row.requiredMods;}
  rows.push(row);
 }
 return {rows:rows.sort((a,b)=>Number(b.due)-Number(a.due)||a.name.localeCompare(b.name)),today,scope:scope.manager?"company":"assigned"};
}
module.exports={ONBOARDING_OPERATIONS:OPERATIONS,handleOnboarding,roleScope,buildRow,requiredMods,linkedAssets};
