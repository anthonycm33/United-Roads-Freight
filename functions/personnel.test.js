const {test}=require("node:test"),assert=require("node:assert/strict");
const {scope,approved,projectTraining,projectRequest,handlePersonnel}=require("./personnel");
const target={authUid:"member",status:"Active",department:"Operations"};
const actor=(role,department,uid="other")=>({role,department,uid});
test("role matrix denies unrelated members and separates confidential HR from operations",()=>{
  assert.equal(scope(actor(""),target,false),null);
  for(const r of ["admin","coo","hr","chro"])assert.equal(scope(actor(r),target,false).hr,true);
  for(const r of ["operations_manager","director_operations"]){const p=scope(actor(r),target,false);assert.equal(p.hr,false);assert.equal(p.history,false);assert.equal(p.requests,false);assert.equal(p.fleet,true);}
  assert.equal(scope(actor("department_manager","Training"),target,false),null);
  assert.equal(scope(actor("department_manager","Operations"),target,false).fleet,true);
  assert.equal(scope(actor("trainer","Training"),target,false),null);
  assert.equal(scope(actor("trainer","Training"),target,true).training,true);
  assert.equal(scope(actor("trainer","Training"),target,true).fleet,false);
  const own=scope(actor("","","member"),target,false);assert.equal(own.hr,false);assert.equal(own.requests,true);assert.equal(own.handbook,true);
  assert.equal(approved({...target,status:"Terminated"}),false);
  assert.equal(scope(actor("admin"),{...target,status:"Pending"},true),null);
});
test("allowlisted projections exclude notes, IDs and scores not required",()=>{
  const t=projectTraining({notes:"private",trainerUid:"secret",roadTest:{total:90,approvalNotes:"secret",scores:{a:10}}});
  assert.equal(t.roadScore,90);assert.equal(t.notes,undefined);assert.equal(t.trainerUid,undefined);assert.equal(t.roadTest,undefined);
  const r=projectRequest({reason:"private",reviewNotes:"private",email:"private",status:"Pending"},false,"Leave");
  assert.equal(r.reason,undefined);assert.equal(r.notes,undefined);assert.equal(r.email,undefined);
});
class Err extends Error{constructor(code,message){super(message);this.code=code;}}
function fakeDb(){
 const data={drivers:{a:{...target,name:"Member",employeeId:"URF-0001",activityHistory:[{type:"Warning",notes:"PRIVATE"}]},b:{authUid:"other",status:"Active",department:"Training"}},leadership:{other:{role:"operations_manager"}},disciplinaryRecords:{x:{driverUid:"member",driverDocId:"a",notes:"PRIVATE"}},driverAwards:{a:{driverUid:"member",driverDocId:"a",status:"Issued",title:"Award"},wrong:{driverUid:"other",driverDocId:"a",status:"Issued",title:"Other"}},fleetAssets:{a:{assignedDriverUid:"member",assignedDriverDocId:"a",status:"Assigned",number:"2287"},b:{assignedDriverUid:"member",assignedDriverDocId:"b",status:"Assigned",number:"WRONG"}}};
 const reads=[];
 const col=(name,filter)=>({get:async()=>{reads.push(name);return {docs:Object.entries(data[name]||{}).filter(([id,d])=>!filter||d[filter[0]]===filter[1]).map(([id,d])=>snap(name,id,d))}},where:(key,op,val)=>{assert.equal(op,"==");return col(name,[key,val]);},doc:id=>snap(name,id,data[name]?.[id]),select:()=>col(name)});
 const snap=(name,id,d)=>({id,exists:!!d,data:()=>d,get:k=>d?.[k], ref:{collection:n=>col(name+"/"+id+"/"+n)},collection:n=>col(name+"/"+id+"/"+n)});
 // Firestore doc ref get() returns a snapshot while snapshot get(field) returns value.
 const db={collection:name=>{const c=col(name);return {...c,doc:id=>{const s=snap(name,id,data[name]?.[id]);return {...s,get:async()=>s}}}}};
 return {db,reads};
}
test("unauthenticated requests are rejected before reads",async()=>{await assert.rejects(handlePersonnel({data:{}},{db:null,HttpsError:Err}),{code:"unauthenticated"});});
test("operations callable omits private collections and mismatched record linkage",async()=>{
 const {db,reads}=fakeDb();
 const r=await handlePersonnel({auth:{uid:"other"},data:{operation:"personnelDetail",driverDocId:"a"}},{db,HttpsError:Err});
 assert.equal(r.sections.discipline,undefined);assert.equal(r.sections.history,undefined);assert.equal(r.sections.requests,undefined);
 assert.ok(!reads.includes("disciplinaryRecords"));assert.equal(r.sections.fleet.units.length,1);assert.equal(r.sections.awards.length,1);
 assert.ok(!JSON.stringify(r).includes("PRIVATE"));
});
