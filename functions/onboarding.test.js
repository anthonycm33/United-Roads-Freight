const test=require("node:test"),assert=require("node:assert/strict");
const {handleOnboarding,buildRow,requiredMods}=require("./onboarding");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
const stamp=new Date("2027-01-01T15:30:00Z");
function mock(){
 const data=new Map();
 const ref=k=>({key:k,get:async()=>snap(k)});
 const snap=k=>({id:k.split("/").at(-1),exists:data.has(k),data:()=>data.get(k)});
 const query=(p,filters=[],cap=Infinity)=>({doc:id=>ref(p+"/"+id),where:(f,op,v)=>{assert.equal(op,"==");return query(p,[...filters,[f,v]],cap);},limit:n=>query(p,filters,n),get:async()=>{const docs=[...data.keys()].filter(k=>k.startsWith(p+"/")&&k.split("/").length===p.split("/").length+1&&filters.every(([f,v])=>data.get(k)[f]===v)).slice(0,cap).map(snap);return {docs,size:docs.length};}});
 const db={collection:query,runTransaction:async fn=>{const writes=[];const result=await fn({get:r=>r.get(),create:(r,v)=>writes.push(()=>{assert(!data.has(r.key));data.set(r.key,v);})});writes.forEach(w=>w());return result;}};
 const member=(uid,extra={})=>data.set("drivers/"+uid,{authUid:uid,name:uid,status:"Active",...extra});
 for(const uid of ["hr","ops","trainer","trainer2","recruiter","other","driver","legacy","new"])member(uid);
 for(const [uid,role,department] of [["hr","hr","Human Resources"],["ops","operations_manager","Operations"],["trainer","trainer","Training"],["trainer2","trainer","Training"]])data.set("leadership/"+uid,{role,department});
 data.set("recruitmentStaff/recruiter",{driverDocId:"recruiter",active:true});
 data.set("applications/pending",{uid:"applicant",name:"Applicant",status:"pending",email:"hidden@example.invalid",internalNotes:"Private notes"});
 data.set("recruitmentCases/pending",{assigneeUid:"recruiter",assigneeName:"Recruiter",stage:"ready_for_hr",recommendation:"recommend_approval",notes:"Confidential recruiter note"});
 data.set("applications/pending2",{uid:"unassigned",name:"Unassigned",status:"pending"});
 data.set("applications/new",{uid:"new",name:"new",status:"approved"});
 data.set("trainingRecords/new",{driverUid:"new",trainerUid:"trainer",trainerName:"Trainer",status:"in_progress",startDate:"2026-12-20",dayChecks:[true]});
 member("driver",{orientationStatus:"approved",orientationApprovedAt:stamp,employeeId:"URF-0001"});
 data.set("trainingGraduations/driver",{driverUid:"driver",trainerUid:"trainer2",approvedAt:stamp,fastTrack:false});
 member("legacy",{orientationStatus:"approved",orientationApprovedAt:stamp,employeeId:"URF-0002"});
 data.set("applications/legacy",{uid:"legacy",name:"Legacy",status:"approved"});
 data.set("fleetAssets/truck",{type:"Truck",number:"2287",status:"Assigned",assignedDriverUid:"driver",assignedDriverDocId:"driver",revision:1});
 data.set("fleetAssets/trailer",{type:"Trailer",number:"81101",status:"Assigned",assignedDriverUid:"driver",assignedDriverDocId:"driver",revision:1});
 data.set("officialMods/mod",{game:"ATS",requirement:"Required",name:"URF Fleet",version:"1.0",revision:1});
 const run=(uid,operation,args={})=>handleOnboarding({auth:uid?{uid}:null,data:{operation,...args}},{db,FieldValue:{serverTimestamp:()=>stamp},HttpsError,now:stamp});
 return {data,run,member};
}
test("company overview derives handoffs from source records, keeps historical clearance separate",async()=>{
 const {run}=mock();const list=await run("hr","onboardingList"),r=Object.fromEntries(list.rows.map(x=>[x.name,x]));
 assert.equal(r.Applicant.stage,"hr_review");assert.equal(r.Unassigned.stage,"recruitment");
 assert.equal(r.new.stage,"training");assert.equal(r.new.progress,1);assert.equal(r.new.due,true);
 assert.equal(r.driver.stage,"operations");assert.equal(r.driver.canRelease,false);assert.equal(r.legacy.stage,"historical");
 assert(!JSON.stringify(list).includes("Private notes"));assert(!JSON.stringify(list).includes("hidden@example.invalid"));assert(!JSON.stringify(list).includes("Confidential recruiter note"));
});
test("assigned recruiters and trainers see only their work; normal drivers and revoked recruiters are denied",async()=>{
 const {run,data}=mock();
 assert.equal((await run("other","onboardingAccess")).allowed,false);await assert.rejects(run("other","onboardingList"),{code:"permission-denied"});
 await assert.rejects(run(null,"onboardingList"),{code:"unauthenticated"});
 assert.deepEqual((await run("recruiter","onboardingList")).rows.map(r=>r.name),["Applicant"]);
 const trainer=(await run("trainer","onboardingList")).rows;assert.deepEqual(trainer.map(r=>r.name),["new"]);
 const graduate=(await run("trainer2","onboardingList")).rows[0];assert.equal(graduate.stage,"operations");assert.equal(graduate.canRelease,false);assert(!Object.hasOwn(graduate,"truck"));assert.deepEqual(graduate.tasks,[]);
 data.get("recruitmentStaff/recruiter").active=false;await assert.rejects(run("recruiter","onboardingList"),{code:"permission-denied"});
});
test("release requires live verified clearance, both linked units, manual confirmation, fresh catalog and authorized non-self reviewer",async()=>{
 const {run,data}=mock();const row=(await run("ops","onboardingList")).rows.find(r=>r.name==="driver");
 assert.equal(row.canRelease,true);assert.deepEqual(row.requiredMods,[{name:"URF Fleet",version:"1.0"}]);
 const req={profileId:row.key,verificationToken:row.verificationToken,modsVerified:true,releaseConfirmed:true};
 await assert.rejects(run("hr","onboardingRelease",req),{code:"permission-denied"});
 await assert.rejects(run("ops","onboardingRelease",{...req,modsVerified:false}),{code:"invalid-argument"});
 data.get("fleetAssets/trailer").assignedDriverDocId="someone-else";await assert.rejects(run("ops","onboardingRelease",req),{code:"failed-precondition"});
 data.get("fleetAssets/trailer").assignedDriverDocId="driver";
 data.get("officialMods/mod").revision=2;await assert.rejects(run("ops","onboardingRelease",req),{code:"failed-precondition"});
 data.get("officialMods/mod").revision=1;
 const before=structuredClone(data.get("drivers/driver"));
 await run("ops","onboardingRelease",req);assert.equal(data.get("onboardingReleases/driver").modsVerified,true);assert.deepEqual(data.get("drivers/driver"),before);
 assert.equal((await run("ops","onboardingList")).rows.find(r=>r.name==="driver").stage,"complete");
 await assert.rejects(run("ops","onboardingRelease",req),{code:"already-exists"});
});
test("conflicts, missing records, inactive members and pending application prevent release",async()=>{
 const {run,data,member}=mock();
 member("dupe",{authUid:"driver"});assert.equal((await run("ops","onboardingList")).rows.find(r=>r.name==="driver").stage,"attention");
 data.delete("drivers/dupe");data.get("drivers/driver").status="On Leave";assert.equal((await run("ops","onboardingList")).rows.find(r=>r.name==="driver").canRelease,false);
 data.get("drivers/driver").status="Active";const row=(await run("ops","onboardingList")).rows.find(r=>r.name==="driver");
 data.set("applications/conflict",{uid:"driver",name:"driver",status:"pending"});
 await assert.rejects(run("ops","onboardingRelease",{profileId:row.key,verificationToken:row.verificationToken,modsVerified:true,releaseConfirmed:true}),{code:"failed-precondition"});
});
test("catalog excludes archived and optional mods and graduation checks preserve 80/100 threshold",()=>{
 assert.deepEqual(requiredMods([{id:"1",game:"ATS",requirement:"Optional"},{id:"2",game:"ATS",requirement:"Required",archived:true}]),[]);
 const profile={id:"a",authUid:"a",status:"Active"};const t={status:"passed",dayChecks:Array(7).fill(true),roadTest:{result:"PASSED",total:79,approvalStatus:"APPROVED"}};
 assert.equal(buildRow({profile,training:[t],today:"2027-01-01"}).stage,"training");
 t.roadTest.total=80;assert.equal(buildRow({profile,training:[t],today:"2027-01-01"}).stage,"graduation");
});
test("tracker UI loads, filters and resets with scoped shortcut",async()=>{
 const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
 function element(tag){return {tag,children:[],hidden:false,value:"",textContent:"",style:{},listeners:{},classList:{contains:()=>false},append(...n){this.children.push(...n);},replaceChildren(...n){this.children=n;},addEventListener(k,fn){this.listeners[k]=fn;},setAttribute(){},closest(){return {id:"view-training-management"};},click(){this.listeners.click?.();}};}
 const ids=new Map(),get=id=>{if(!ids.has(id))ids.set(id,element(id));return ids.get(id);};const shortcuts=[element("shortcut")];
 get("onboarding-filter").value="open";
 const document={getElementById:get,createElement:element,createTextNode:t=>({textContent:t}),querySelectorAll:s=>s==="[data-onboarding-shortcut]"?shortcuts:[],querySelector:()=>null};
 const rows=[{key:"d",name:"Driver",stage:"training",department:"Training",responsible:"Trainer",due:true,progress:2,roadTest:"not submitted",tasks:["Complete checklist"],canRelease:false}];
 const auth={currentUser:{uid:"trainer"}};
 const ctx={document,auth,setInterval:()=>1,clearInterval(){},manageLeadership:async({operation})=>({data:operation==="onboardingAccess"?{allowed:true,trainer:true,release:false}:{scope:"assigned",rows}})};
 vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,"../onboarding-ui.js"),"utf8").replace("export function","function")+"\nthis.hub=createOnboardingHub({auth,manageLeadership});",ctx);
 await ctx.hub.authorize(auth.currentUser);await new Promise(r=>setImmediate(r));assert.equal(shortcuts[0].hidden,false);
 assert.equal(ctx.hub.open(),true);await new Promise(r=>setImmediate(r));assert.equal(get("onboarding-rows").children.length,1);assert.equal(get("onboarding-metrics").children.length,6);
 get("onboarding-filter").value="operations";get("onboarding-filter").listeners.change();assert.equal(get("onboarding-rows").children[0].textContent,"No matching onboarding records.");
 ctx.hub.reset();assert.equal(shortcuts[0].hidden,true);assert.equal(get("onboarding-rows").children.length,0);
});
