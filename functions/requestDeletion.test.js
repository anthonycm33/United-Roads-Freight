const {test}=require("node:test"),assert=require("node:assert/strict");
const {handleRequestDeletion}=require("./requestDeletion");
class Err extends Error{constructor(code,message){super(message);this.code=code}}
function fake(role="admin",status="Active",linked=true){
 const data=new Map([["leadership/actor",{role}],["promotionRequests/test",{uid:"member",status:"Rejected",reason:"test"}],["leaveRequests/loa",{uid:"member",status:"Pending"}]]);
 if(linked)data.set("drivers/actor",{authUid:"actor",status});
 const ref=path=>({path});
 const db={
  collection:name=>({doc:id=>ref(name+"/"+(id||"archive-id")),where:(k,op,v)=>({limit:()=>({path:name,uid:v})})}),
  runTransaction:async fn=>{const changes=[];await fn({get:async r=>r.uid?{docs:[...data].filter(([k,v])=>k.startsWith(r.path+"/")&&v.authUid===r.uid).map(([k,v])=>({data:()=>v}))}:{exists:data.has(r.path),data:()=>data.get(r.path)},create:(r,d)=>changes.push(()=>data.set(r.path,d)),delete:r=>changes.push(()=>data.delete(r.path))});changes.forEach(fn=>fn());}
 };
 return {data,call:(input,auth={uid:"actor"})=>handleRequestDeletion({auth,data:input},{db,HttpsError:Err,FieldValue:{serverTimestamp:()=>"timestamp"}})};
}
const request={type:"promotion",id:"test",expectedStatus:"Rejected"};
test("only active linked HR and executives can delete",async()=>{
 for(const role of ["driver","operations_manager","department_manager","trainer"])await assert.rejects(fake(role).call(request),{code:"permission-denied"});
 await assert.rejects(fake("admin","Inactive").call(request),{code:"permission-denied"});
 await assert.rejects(fake("admin","Active",false).call(request),{code:"permission-denied"});
 await assert.rejects(fake().call(request,null),{code:"unauthenticated"});
});
test("deletion atomically archives original and only removes selected request",async()=>{
 const {data,call}=fake("chro");
 assert.deepEqual(await call(request),{success:true});assert.equal(data.has("promotionRequests/test"),false);assert.equal(data.has("leaveRequests/loa"),true);
 const archive=data.get("requestDeletionArchive/archive-id");assert.equal(archive.sourceCollection,"promotionRequests");assert.equal(archive.record.reason,"test");assert.equal(archive.deletedByRole,"chro");
 await assert.rejects(call(request),{code:"not-found"});
});
test("leave requests supported; status race and arbitrary collections rejected",async()=>{
 const {data,call}=fake("hr");
 await assert.rejects(call({...request,expectedStatus:"Pending"}),{code:"failed-precondition"});
 assert.ok(data.has("promotionRequests/test"));
 await assert.rejects(call({...request,type:"drivers"}),{code:"invalid-argument"});
 await assert.rejects(call({...request,id:"foo/bar"}),{code:"invalid-argument"});
 await call({type:"leave",id:"loa",expectedStatus:"Pending"});
 assert.equal(data.has("leaveRequests/loa"),false);assert.equal(data.get("requestDeletionArchive/archive-id").record.status,"Pending");
});
