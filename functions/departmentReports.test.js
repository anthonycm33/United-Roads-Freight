const {test}=require("node:test"),assert=require("node:assert/strict");
const {access,activeMember,monday,validWeek,form,project,handleDepartmentReports}=require("./departmentReports");
const now=new Date("2026-12-29T20:00:00Z");
class Err extends Error{constructor(code,message){super(message);this.code=code;}}
const input={operation:"submitDepartmentReport",department:"Training",week:"2026-12-28",summary:"Good week",achievements:"",concerns:"",priorities:"Continue training",support:""};
function fake(role="department_manager",department="Training",status="Active",driver=true){
 const data=new Map(),reads=[];
 if(driver)data.set("drivers/a",{authUid:"uid",status,department});
 data.set("leadership/uid",{name:"Manager",role,department});
 data.set("drivers/b",{authUid:"second",status:"Active",department:"Training"});
 data.set("drivers/c",{status:"Active",department:"Training"});
 data.set("drivers/d",{authUid:"retired",status:"Terminated",department:"Training"});
 const snap=p=>({exists:data.has(p),data:()=>data.get(p)});
 const ref=p=>({path:p,get:async()=>{reads.push(p);return snap(p);},collection:n=>col(p+"/"+n)});
 const col=(p,filter)=>({where:(k,o,v)=>col(p,[k,v]),select:()=>col(p,filter),limit:()=>col(p,filter),doc:id=>ref(p+"/"+id),get:async()=>{reads.push(p);return {docs:[...data].filter(([key,d])=>key.startsWith(p+"/")&&key.split("/").length===p.split("/").length+1&&(!filter||d[filter[0]]===filter[1])).map(([key])=>snap(key))};}});
 const db={collection:col,runTransaction:async f=>f({get:async r=>snap(r.path),create:(r,d)=>{assert.ok(!data.has(r.path));data.set(r.path,d);},update:(r,d)=>data.set(r.path,{...data.get(r.path),...d})})};
 const deps={db,now,HttpsError:Err,FieldValue:{serverTimestamp:()=>({toDate:()=>now})}};
 const call=(payload,auth={uid:"uid"})=>handleDepartmentReports({auth,data:payload},deps);
 return {call,data,reads};
}
test("role scope explicit and rejects unknown/ordinary roles",()=>{
 assert.equal(access({role:"admin"}).departments.length,7);
 assert.deepEqual(access({role:"coo"}).departments,access({role:"admin"}).departments);
 assert.deepEqual(access({role:"department_manager",department:"Training"}).departments,["Training"]);
 assert.deepEqual(access({role:"operations_manager",department:"Human Resources"}).departments,["Operations"]);
 assert.deepEqual(access({role:"trainer",department:"Training"}).departments,[]);
 assert.deepEqual(access({role:"toString"}).departments,[]);
 assert.equal(activeMember({authUid:"uid",status:"Terminated"},"uid"),false);
});
test("weeks use Eastern time and validate actual Monday dates",()=>{
 assert.equal(monday(new Date("2026-12-28T03:00:00Z")),"2026-12-21");
 assert.equal(monday(now),"2026-12-28");
 for(const w of ["2026-02-30","2026-12-29","2027-01-04","2025-12-01",null])assert.equal(validWeek(w,"2026-12-28"),false);
 assert.equal(validWeek("2026-12-28","2026-12-28"),true);
});
test("anonymous, inactive, unlinked, and ordinary users denied",async()=>{
 await assert.rejects(fake().call({operation:"departmentReports"},null),{code:"unauthenticated"});
 await assert.rejects(fake("department_manager","Training","Terminated").call({operation:"departmentReports"}),{code:"permission-denied"});
 await assert.rejects(fake("admin","Training","Active",false).call({operation:"departmentReports"}),{code:"permission-denied"});
 await assert.rejects(fake("driver").call({operation:"departmentReports"}),{code:"permission-denied"});
});
test("scoped reports count linked staff, reject other departments, duplicate submissions, and manager acknowledgement",async()=>{
 const {call,reads}=fake();
 let result=await call({operation:"departmentReports"});
 assert.deepEqual(result.reports,[{department:"Training",report:null,staffCount:2}]);
 assert.ok(!reads.some(p=>p.includes("human-resources")));
 await assert.rejects(call({...input,department:"Human Resources"}),{code:"permission-denied"});
 await assert.rejects(call({...input,summary:" "}),{code:"invalid-argument"});
 assert.deepEqual(await call(input),{success:true});
 await assert.rejects(call(input),{code:"already-exists"});
 await assert.rejects(call({...input,operation:"ackDepartmentReport"}),{code:"permission-denied"});
 result=await call({operation:"departmentReports"});
 assert.equal(result.reports[0].report.summary,"Good week");
 assert.equal(result.reports[0].report.staffCount,2);
 assert.equal(result.reports[0].report.submittedByUid,undefined);
});
test("executive review is recorded once and does not expose UIDs",async()=>{
 const {call}=fake("admin");
 await assert.rejects(call({...input,operation:"ackDepartmentReport"}),{code:"not-found"});
 await call(input);await call({...input,operation:"ackDepartmentReport"});
 await assert.rejects(call({...input,operation:"ackDepartmentReport"}),{code:"already-exists"});
 const r=await call({operation:"departmentReports"});
 assert.equal(r.reports.length,7);
 const report=r.reports.find(x=>x.department==="Training").report;
 assert.equal(report.acknowledgedAt,now.toISOString());
 assert.equal(report.acknowledgedBy,"Manager");assert.equal(report.acknowledgedByUid,undefined);
});
