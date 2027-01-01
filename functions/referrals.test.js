const {test}=require("node:test"),assert=require("node:assert/strict");
const {prepareReferral,handleReferral,referralStage,safeLeaderboard,monthET}=require("./referrals");
const {handleApplication}=require("./applicationSubmission");
const t=ms=>({toMillis:()=>ms}),day=86400000,now=new Date("2026-12-29T20:00:00Z"),approved=+now-40*day,reviewed=approved-day;
const member={authUid:"referrer",name:"Referrer",status:"Active",employeeId:"URF-0001",driverId:"URF-0001"};
const recruit={authUid:"applicant",name:"Applicant",status:"Active",orientationStatus:"approved",orientationApprovedAt:t(approved)};
const application={uid:"applicant",name:"Private applicant",status:"approved",referralCode:"URF-0001",reviewedAt:t(reviewed)};
const referral={applicantUid:"applicant",applicationId:"applicant",referrerUid:"referrer",referrerDriverDocId:"ref",referralCode:"URF-0001",status:"Pending",submittedAt:t(reviewed)};
class Err extends Error{constructor(code,message){super(message);this.code=code;}}
function fake({withReferral=true,withApplication=true,withRecruit=true,role="hr"}={}){
 const data=new Map([["drivers/ref",member],["employeeIdRegistry/URF-0001",{driverDocId:"ref"}],["drivers/reviewer",{authUid:"reviewer",name:"Reviewer",status:"Active"}],["leadership/reviewer",{role,name:"HR"}]]);
 if(withReferral)data.set("driverReferrals/applicant",referral);
 if(withApplication)data.set("applications/applicant",application);
 if(withRecruit)data.set("drivers/recruit",recruit);
 const snap=(path,value)=>({id:path.split("/").at(-1),exists:value!==undefined,data:()=>value});
 const doc=path=>({path,get:async()=>snap(path,data.get(path))});
 const col=(path,filter=null,limit=Infinity,fields=null)=>({doc:id=>doc(path+"/"+id),where:(k,o,v)=>col(path,[k,v],limit,fields),limit:n=>col(path,filter,n,fields),select:(...f)=>col(path,filter,limit,f),get:async()=>{const docs=[...data].filter(([k,v])=>k.startsWith(path+"/")&&k.split("/").length===path.split("/").length+1&&(!filter||v[filter[0]]===filter[1])).slice(0,limit).map(([k,v])=>snap(k,fields?Object.fromEntries(fields.filter(f=>Object.hasOwn(v,f)).map(f=>[f,v[f]])):v));return {docs,empty:!docs.length};}});
 const db={collection:col,runTransaction:async fn=>{let changes=[];const result=await fn({get:r=>r.get(),create:(r,d)=>{assert.ok(!data.has(r.path));changes.push(()=>data.set(r.path,d))},update:(r,d)=>changes.push(()=>data.set(r.path,{...data.get(r.path),...d}))});changes.forEach(f=>f());return result}};
 const deps={db,now,HttpsError:Err,FieldValue:{serverTimestamp:()=>t(+now)}};
 const call=(op,uid="reviewer",extra={})=>handleReferral({auth:{uid},data:{operation:op,...extra}},deps);
 return {data,db,deps,call};
}
test("requires approved application, verified orientation and 30 days after clearance",()=>{
 assert.equal(referralStage(referral,application,[recruit],+now).stage,"Ready for HR verification");
 assert.equal(referralStage(referral,application,[recruit],approved+29*day).stage,"Retention period");
 assert.equal(referralStage(referral,{...application,status:"pending"},[recruit],+now).stage,"Application pending");
 assert.equal(referralStage(referral,{...application,status:"rejected"},[recruit],+now).stage,"Rejected");
 assert.equal(referralStage(referral,application,[{...recruit,status:"On Leave"}],+now).stage,"Not active");
 assert.equal(referralStage(referral,{...application,reviewedAt:t(approved+1)},[recruit],+now).stage,"Orientation pending");
 assert.equal(referralStage(referral,application,[recruit,recruit],+now).stage,"Membership unavailable");
});
test("qualification writes once, issues milestone award and projects only aggregate counts",async()=>{
 const {data,call}=fake();
 let result=await call("referralDashboard","referrer");assert.equal(result.code,"URF-0001");assert.equal(result.counts.ready,1);assert.equal(result.canReview,false);
 assert.ok(!JSON.stringify(result).includes("Private applicant"));
 await assert.rejects(call("referralQualify","referrer",{id:"applicant",confirmed:true}),{code:"permission-denied"});
 await call("referralQualify","reviewer",{id:"applicant",confirmed:true});
 assert.equal(data.get("driverReferrals/applicant").status,"Qualified");
 const awards=[...data].filter(([key])=>key.startsWith("driverAwards/"));assert.equal(awards.length,1);assert.equal(awards[0][1].awardCode,"referral-first");
 await assert.rejects(call("referralQualify","reviewer",{id:"applicant",confirmed:true}),{code:"failed-precondition"});
 result=await call("referralDashboard","referrer");assert.equal(result.counts.qualified,1);assert.deepEqual(result.leaderboard,[{name:"Referrer",monthly:1,lifetime:1}]);
 await assert.rejects(call("referralReviewList","referrer"),{code:"permission-denied"});
});
test("unlinked account denied; self-review denied even for HR",async()=>{
 const {call,data}=fake();
 await assert.rejects(call("referralDashboard","unknown"),{code:"permission-denied"});
 data.set("leadership/referrer",{role:"admin"});
 await assert.rejects(call("referralQualify","referrer",{id:"applicant",confirmed:true}),{code:"failed-precondition"});
});
test("referral prepared only from the registered ID and never self attribution",async()=>{
 const {data,db}=fake({withReferral:false,withRecruit:false,withApplication:false});
 const fail=(c,m)=>{throw new Err(c,m);};
 const get=ref=>ref.get(),args={uid:"applicant",email:"a@example.test",code:"URF-0001"};
 const r=await prepareReferral({get},db,args,fail);assert.equal(r.record.referrerUid,"referrer");
 await assert.rejects(prepareReferral({get},db,{...args,uid:"referrer"},fail),{code:"invalid-argument"});
 await assert.rejects(prepareReferral({get},db,{...args,code:"URF-0000"},fail),{code:"invalid-argument"});
 data.set(r.identity.path,{});await assert.rejects(prepareReferral({get},db,args,fail),{code:"failed-precondition"});
});
test("application approval workflow unchanged; referral creation atomic with application",async()=>{
 const {deps,data}=fake({withReferral:false,withRecruit:false,withApplication:false});
 const fields="name discord atsExperience etsExperience game previousVtc previousVtcNames drivingExperience drivingPlatform scheduledConvoys convoyRules singlePlayerInterest realisticDriving availableDays availableTimes companyEvents mileagePolicy reasonForJoining professionalism conflictHandling handbookAgreement respectAgreement heardAboutUs additionalInfo".split(" ");
 const payload={...Object.fromEntries(fields.map(f=>[f,"Yes"])),game:"American Truck Simulator"};
 const req={auth:{uid:"applicant",token:{email:"a@example.test"}},data:{operation:"referralApplication",application:{...payload,age:25,referralCode:"URF-0001"}}};
 await assert.rejects(handleApplication({...req,data:{...req.data,application:{...req.data.application,game:"ETS2"}}},deps),{code:"invalid-argument"});
 assert.deepEqual(await handleApplication(req,deps),{status:"pending",existing:false});
 assert.equal(data.get("applications/applicant").referralCode,"URF-0001");assert.equal(data.get("driverReferrals/applicant").status,"Pending");
 assert.equal((await handleApplication(req,deps)).existing,true);
 const bad={...req,auth:{uid:"other",token:{email:"other@example.test"}},data:{...req.data,application:{...req.data.application,referralCode:"URF-0002"}}};
 await assert.rejects(handleApplication(bad,deps),{code:"invalid-argument"});assert.ok(!data.has("applications/other"));
 const normal={...bad,data:{operation:"submit",application:{...payload,age:25}}};assert.equal((await handleApplication(normal,deps)).status,"pending");assert.equal(data.has("driverReferrals/other"),false);
});
test("leaderboard excludes inactive/unlinked ownership and uses Eastern calendar",()=>{
 assert.equal(monthET(new Date("2027-01-01T02:00:00Z")),"2026-12");
 assert.deepEqual(safeLeaderboard([{...referral,status:"Qualified",qualifiedAt:t(+now)}],new Map([["ref",{...member,status:"Terminated"}]]),now),[]);
});
test("milestone perks require a separate approval; ordinary drivers cannot approve or configure",async()=>{
 const {data,call}=fake();
 await call("referralQualify","reviewer",{id:"applicant",confirmed:true});
 assert.equal([...data.keys()].filter(k=>k.startsWith("referralRewardGrants/")).length,0);
 const queue=await call("referralRewardQueue");
 assert.equal(queue.rows.length,1);
 const req={driverDocId:"ref",threshold:1,option:"recognition",confirmed:true};
 await assert.rejects(call("referralRewardApprove","referrer",req),{code:"permission-denied"});
 await assert.rejects(call("referralRewardQueue","referrer"),{code:"permission-denied"});
 data.set("leadership/referrer",{role:"admin"});
 await assert.rejects(call("referralRewardApprove","referrer",req),{code:"failed-precondition"});
 await assert.rejects(call("referralRewardApprove","reviewer",{...req,threshold:3,option:"accessories"}),{code:"failed-precondition"});
 await assert.rejects(call("referralRewardApprove","reviewer",{...req,option:"giftcard"}),{code:"invalid-argument"});
 await call("referralRewardApprove","reviewer",req);
 await assert.rejects(call("referralRewardApprove","reviewer",req),{code:"already-exists"});
 assert.equal((await call("referralRewardQueue")).rows.length,0);
 const dash=await call("referralDashboard","referrer");
 assert.equal(dash.approvedRewards.length,1);assert.equal(dash.monetaryRewardsEnabled,false);
});
test("only executives configure supported nonmonetary perks, and saved reward changes invalidate stale approvals",async()=>{
 const {data,call}=fake();
 await call("referralQualify","reviewer",{id:"applicant",confirmed:true});
 const rewards={1:"cosmetic",3:"none",5:"selection",10:"livery",15:"special",25:"recognition"};
 await assert.rejects(call("referralRewardConfig","reviewer",{rewards}),{code:"permission-denied"});
 data.set("leadership/reviewer",{role:"coo"});
 await assert.rejects(call("referralRewardConfig","reviewer",{rewards,monetaryRewardsEnabled:true}),{code:"invalid-argument"});
 await assert.rejects(call("referralRewardConfig","reviewer",{rewards:{...rewards,1:"giftcard"}}),{code:"invalid-argument"});
 await call("referralRewardConfig","reviewer",{rewards});
 assert.equal(data.get("referralRewardSettings/program").monetaryRewardsEnabled,false);
 await assert.rejects(call("referralRewardApprove","reviewer",{driverDocId:"ref",threshold:1,option:"recognition",confirmed:true}),{code:"failed-precondition"});
 await call("referralRewardApprove","reviewer",{driverDocId:"ref",threshold:1,option:"cosmetic",confirmed:true});
 await call("referralRewardConfig","reviewer",{rewards:{...rewards,1:"none"}});
 assert.equal((await call("referralDashboard","referrer")).approvedRewards[0].option,"cosmetic");
});
