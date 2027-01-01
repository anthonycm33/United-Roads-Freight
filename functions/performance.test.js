"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {handlePerformance,projectStats,projectTraining}=require("./performance");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
const stamp={toDate:()=>new Date("2026-12-29T18:00:00Z")};
function fixture(){
 const m=new Map([
  ["drivers/a",{authUid:"a",name:"Anthony",status:"Active",department:"Operations",employeeId:"URF-0001",orientationStatus:"approved",orientationApprovedAt:stamp,email:"secret@example.test"}],
  ["drivers/b",{authUid:"b",name:"Driver B",status:"Active",department:"Training"}],
  ["drivers/c",{authUid:"c",name:"Driver C",status:"Active",department:"Operations"}],
  ["drivers/d",{authUid:"d",name:"Departed",status:"Terminated",department:"Operations"}],
  ["leadership/a",{role:"admin"}],
  ["leadership/c",{role:"department_manager",department:"Operations"}],
  ["driverTruckyStats/a",{linkStatus:"verified",year:2026,month:12,ats:{drivenDistance:6168,jobs:3,revenue:168380},ets2:{drivenDistance:500,jobs:12,revenue:5000},updatedAt:stamp,steamId:"private"}],
  ["fleetAssets/1",{assignedDriverUid:"a",assignedDriverDocId:"a",status:"Assigned",type:"Truck",number:"2287",model:"T680",note:"private"}],
  ["fleetAssets/2",{assignedDriverUid:"a",assignedDriverDocId:"b",status:"Assigned",number:"9999"}],
  ["driverAwards/1",{driverUid:"a",driverDocId:"a",status:"Issued",title:"Recruiter",issuedAt:stamp,reason:"private"}],
  ["driverAwards/2",{driverUid:"a",driverDocId:"a",status:"Revoked",title:"Revoked"}],
  ["driverReferrals/1",{referrerUid:"a",referrerDriverDocId:"a",status:"Qualified",applicantName:"private"}],
  ["driverReferrals/2",{referrerUid:"a",referrerDriverDocId:"a",status:"Pending"}],
  ["companyHandbooks/current",{version:"1.3",digest:"digest"}],
  ["companyHandbooks/versions/items/1.3/acknowledgments/a",{version:"1.3",digest:"digest",acknowledgedAt:stamp}],
 ]);
 const snap=k=>({id:k.split("/").pop(),exists:m.has(k),data:()=>m.get(k)});
 const failPaths=new Set();
 class Query{
  constructor(path,filters=[],lim=Infinity){this.path=path;this.filters=filters;this.lim=lim;}
  doc(id){const k=this.path+"/"+id;return {get:async()=>{if(failPaths.has(this.path))throw Error("unavailable");return snap(k);},collection:name=>new Query(k+"/"+name)};}
  select(){return this;}
  where(field,op,value){return new Query(this.path,[...this.filters,[field,value]],this.lim);}
  limit(n){return new Query(this.path,this.filters,n);}
  async get(){if(failPaths.has(this.path))throw Error("unavailable");return {docs:[...m.keys()].filter(k=>k.startsWith(this.path+"/")&&k.split("/").length===this.path.split("/").length+1&&this.filters.every(([f,v])=>m.get(k)[f]===v)).slice(0,this.lim).map(snap)};}
 }
 const db={collection:p=>new Query(p)};
 const call=(uid,operation,driverDocId)=>handlePerformance({auth:uid?{uid}:null,data:{operation,driverDocId}},{db,HttpsError});
 return {m,call,failPaths};
}
test("authentication and unique approved membership required",async()=>{
 const f=fixture();await assert.rejects(f.call(null,"performanceRoster"),{code:"unauthenticated"});
 await assert.rejects(f.call("outside","performanceRoster"),{code:"permission-denied"});
 await assert.rejects(f.call("d","performanceRoster"),{code:"permission-denied"});
 f.m.set("drivers/duplicate",{authUid:"a",status:"Active"});await assert.rejects(f.call("a","performanceRoster"),{code:"permission-denied"});
});
test("driver self only, global leadership authorized, department scope restricted",async()=>{
 const f=fixture();
 assert.deepEqual((await f.call("b","performanceRoster")).members.map(x=>x.id),["b"]);
 await assert.rejects(f.call("b","performanceDetail","a"),{code:"permission-denied"});
 assert.deepEqual((await f.call("a","performanceRoster")).members.map(x=>x.id),["a","b","c"]);
 const c=await f.call("c","performanceRoster");assert.deepEqual(c.members.map(x=>x.id),["a","c"]);
 await assert.rejects(f.call("c","performanceDetail","b"),{code:"permission-denied"});
 const a=await f.call("c","performanceDetail","a");assert.equal(a.handbook.restricted,true);assert.equal(a.training.restricted,true);assert.equal(a.awards.restricted,true);assert.equal(a.referrals.restricted,true);assert.equal(a.fleet.length,1);
});
test("verified source projection, stable fleet/referral linkage and no private fields",async()=>{
 const f=fixture();const a=await f.call("a","performanceDetail");
 assert.equal(a.stats.deliveries,3);assert.equal(a.stats.ats.distance,6168);assert.equal(a.stats.ets2,undefined);
 assert.equal(a.training.progress,100);assert.equal(a.handbook.state,"Acknowledged");
 assert.equal(a.fleet.length,1);assert.equal(a.awards.count,1);assert.equal(a.referrals.qualified,1);
 assert.equal(JSON.stringify(a).includes("private"),false);assert.equal(JSON.stringify(a).includes("secret"),false);
});
test("missing and unverified data is not reported as zero",async()=>{
 const f=fixture();let d=await f.call("b","performanceDetail");
 assert.equal(d.stats.state,"unverified");assert.equal(d.training.progress,null);assert.equal(d.handbook.state,"Required");
 f.failPaths.add("driverAwards");d=await f.call("a","performanceDetail");assert.equal(d.awards,null);assert.equal(d.stats.deliveries,3);
 assert.equal(projectStats({linkStatus:"verified",year:"2026",month:"12",ats:{jobs:3}}).deliveries,3);
});
test("fast-track clearance does not invent training completion",()=>{
 const p=projectTraining({orientationStatus:"approved",orientationApprovedAt:stamp,employeeId:"URF-0001",orientationFastTrack:{completedDays:3}},[]);
 assert.equal(p.orientation,"Cleared by exception");assert.equal(p.progress,43);
});
test("duplicate or departed targets never accessible to global managers",async()=>{
 const f=fixture();await assert.rejects(f.call("a","performanceDetail","d"),{code:"permission-denied"});
 f.m.set("drivers/duplicate",{authUid:"b",status:"Active",department:"Operations"});
 await assert.rejects(f.call("a","performanceDetail","b"),{code:"permission-denied"});
});
