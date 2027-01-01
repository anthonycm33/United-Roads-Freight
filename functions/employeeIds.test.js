const test=require("node:test"),assert=require("node:assert/strict");
const {planIds,handleEmployeeIdOperation,format,numberOf}=require("./employeeIds");
const profile=(id,driverId,extra={})=>({id,data:{name:id,authUid:id,driverId,...extra}});
const stamp={toDate:()=>new Date("2026-12-29")};
test("audit preserves existing IDs and assigns legacy above high water, not gaps",()=>{
 const p=planIds([profile("Anthony","URF-0001"),profile("Angela","URF-0003"),profile("Ryan","URF-GZANJKKY"),profile("Travis","URF-0007"),profile("New","")],[],{},0);
 assert.equal(p.rows.find(r=>r.name==="Ryan").proposed,"URF-0008");
 assert.equal(p.rows.find(r=>r.name==="New").proposed,"");
 assert.equal(p.rows.find(r=>r.name==="Anthony").proposed,"URF-0001");
 assert.equal(p.next,"URF-0009");
 assert.equal(p.conflicts.length,0);
});
test("retired numbers, manual floor, duplicate IDs and alias conflicts",()=>{
 assert.equal(planIds([profile("Ryan","LEGACY")],[{id:"URF-0012",data:{driverDocId:"gone"}}],{highWater:15},20).next,"URF-0022");
 assert(planIds([profile("a","URF-0001"),profile("b","URF-0001")],[]).conflicts.length);
 assert(planIds([profile("a","URF-0001",{employeeId:"URF-0002"})],[]).conflicts.length);
 assert(planIds([profile("a","URF-0001")],[{id:"URF-0001",data:{driverDocId:"someone else"}}]).conflicts.length);
 assert.equal(numberOf("URF-0000"),0);assert.equal(numberOf("URF-9999"),9999);assert.equal(format(10000),"");
 assert(planIds([profile("a","legacy")],[],{highWater:9999}).conflicts.length);
});
function mock(){
 const data=new Map();
 class Snap{constructor(ref){this.ref=ref;this.id=ref.path.split("/").at(-1);this.exists=data.has(ref.path);}get(k){return this.data()?.[k]} data(){return data.get(this.ref.path)}}
 class Doc{constructor(path){this.path=path}}
 class Col{constructor(path){this.path=path}doc(id){return new Doc(this.path+"/"+id)}}
 const db={collection:p=>new Col(p),runTransaction:async fn=>{
  const writes=[];const tx={get:async r=>r instanceof Col?{docs:[...data.keys()].filter(k=>k.startsWith(r.path+"/")&&k.split("/").length===r.path.split("/").length+1).map(k=>new Snap(new Doc(k)))}:new Snap(r),
   create:(r,v)=>{if(data.has(r.path))throw Error("duplicate");writes.push(()=>data.set(r.path,v))},update:(r,v)=>writes.push(()=>data.set(r.path,{...data.get(r.path),...v})),set:(r,v,opts)=>writes.push(()=>data.set(r.path,opts?.merge?{...data.get(r.path),...v}:v)),delete:r=>writes.push(()=>data.delete(r.path))};
  const result=await fn(tx);for(const w of writes)w();return result;
 }};
 class HttpsError extends Error{constructor(code,m){super(m);this.code=code}}
 const call=(uid,operation,args={})=>handleEmployeeIdOperation({auth:uid?{uid}:null,data:{operation,...args}},{db,FieldValue:{serverTimestamp:()=>stamp},HttpsError});
 return {data,call};
}
test("server audits with HR access, migrates only as executive, issues IDs only after orientation",async()=>{
 const {data,call}=mock();
 data.set("leadership/admin",{role:"admin"});data.set("leadership/hr",{role:"chro"});
 data.set("drivers/a",{authUid:"a",name:"A",driverId:"URF-0001"});
 data.set("drivers/b",{authUid:"b",name:"B",driverId:"URF-0007"});
 data.set("drivers/ryan",{authUid:"ryan",name:"Ryan",driverId:"URF-GZANJKKY"});
 data.set("drivers/trainee",{authUid:"trainee",name:"Trainee",rank:"New Driver"});
 data.set("trainingRecords/t",{driverUid:"trainee",status:"not_started"});
 const denied=(uid,op,args,code)=>assert.rejects(call(uid,op,args),e=>e.code===code);
 await denied(null,"employeeIdAudit",{},"unauthenticated");await denied("trainee","employeeIdAudit",{},"permission-denied");
 const audit=await call("hr","employeeIdAudit");
 await denied("hr","employeeIdMigrate",{confirmed:true,digest:audit.digest},"permission-denied");
 await denied("admin","employeeIdMigrate",{confirmed:true,digest:"wrong"},"aborted");
 await call("admin","employeeIdMigrate",{confirmed:true,digest:audit.digest});
 assert.equal(data.get("drivers/ryan").driverId,"URF-0008");assert.equal(data.get("drivers/ryan").employeeId,"URF-0008");
 assert.equal(data.get("drivers/trainee").driverId,undefined);
 await denied("hr","employeeIdClearOrientation",{recordId:"t",driverUid:"trainee"},"failed-precondition");
 data.set("trainingRecords/t",{driverUid:"trainee",status:"passed",dayChecks:Array(7).fill(true),roadTest:{result:"PASSED",total:80,approvalStatus:"APPROVED"}});
 const done=await call("hr","employeeIdClearOrientation",{recordId:"t",driverUid:"trainee"});
 assert.equal(done.assignedId,"URF-0009");assert.equal(data.get("drivers/trainee").orientationStatus,"approved");assert(!data.has("trainingRecords/t"));assert.equal(data.get("trainingGraduations/trainee").fastTrack,false);
 data.delete("drivers/trainee");
 const audit2=await call("admin","employeeIdAudit");assert(audit2.reserved.includes("URF-0009"));assert.equal(audit2.next,"URF-0010");
 data.set("drivers/fast",{authUid:"fast",name:"Fast"});data.set("trainingRecords/f",{driverUid:"fast",status:"not_started"});
 await denied("hr","employeeIdClearOrientation",{recordId:"f",driverUid:"fast",fastTrack:true,reason:"Test"},"permission-denied");
 await denied("admin","employeeIdClearOrientation",{recordId:"f",driverUid:"fast",fastTrack:true,reason:"Test",expectedWaivers:[]},"aborted");
 const waivers=["Training status: Passed","Seven training days completed","Road test: Passed (80/100 or higher)","Supervisor approval: Approved"];
 const fast=await call("admin","employeeIdClearOrientation",{recordId:"f",driverUid:"fast",fastTrack:true,reason:"Test",expectedWaivers:waivers});
 assert.equal(fast.assignedId,"URF-0010");assert.equal(data.get("drivers/fast").orientationFastTrack.reason,"Test");assert.equal(data.get("trainingGraduations/fast").fastTrack,true);
});
