"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {handleTestimonials,invalidate,canModerate}=require("./testimonials");
class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
function fixture(){
 invalidate();
 const data=new Map([["drivers/a",{authUid:"member",status:"Active",name:"Member Name"}],["drivers/b",{authUid:"mod",status:"Approved",name:"Moderator"}],["leadership/mod",{role:"admin"}],["drivers/c",{authUid:"inactive",status:"Rejected"}]]);
 const snap=key=>({id:key.split("/").pop(),exists:data.has(key),data:()=>data.get(key)});
 class Query{
  constructor(path,filters=[],limit=Infinity){this.path=path;this.filters=filters;this.cap=limit;}
  doc(id){const k=this.path+"/"+id;return {key:k,get:async()=>snap(k)};}
  where(field,op,value){return new Query(this.path,[...this.filters,[field,value]],this.cap);}
  limit(n){return new Query(this.path,this.filters,n);}
  select(){return this;}
  async get(){return {docs:[...data.keys()].filter(k=>k.startsWith(this.path+"/")&&this.filters.every(([f,v])=>data.get(k)[f]===v)).slice(0,this.cap).map(snap)};}
 }
 const db={collection:p=>new Query(p),runTransaction:async fn=>fn({get:r=>r.get(),set:(r,v)=>data.set(r.key,v),update:(r,v)=>data.set(r.key,{...data.get(r.key),...v})})};
 const FieldValue={serverTimestamp:()=>({toMillis:()=>Date.now()})};
 const call=(uid,operation,extra={})=>handleTestimonials({auth:uid?{uid}:null,data:{operation,...extra}},{db,FieldValue,HttpsError});
 const submit=(uid="member",extra={})=>call(uid,"testimonialSubmit",{rating:4,body:"A fair and friendly community.",anonymous:true,consent:true,revision:0,...extra});
 const moderate=(uid="mod",extra={})=>call(uid,"testimonialModerate",{id:"member",revision:1,action:"approve",...extra});
 const publicRead=async()=>(await call(null,"publicTestimonials")).reviews;
 return {data,call,submit,moderate,publicRead};
}
test("only uniquely linked approved members can submit; validate input and consent",async()=>{
 const f=fixture();
 for(const [uid,code] of [[null,"unauthenticated"],["stranger","permission-denied"],["inactive","permission-denied"]])await assert.rejects(f.submit(uid),{code});
 await assert.rejects(f.submit("member",{rating:6}),{code:"invalid-argument"});
 await assert.rejects(f.submit("member",{consent:false}),{code:"invalid-argument"});
 f.data.set("drivers/duplicate",{authUid:"member",status:"Active"});await assert.rejects(f.submit(),{code:"permission-denied"});
});
test("pending is private; moderator approval returns only public fields",async()=>{
 const f=fixture(); await f.submit();assert.deepEqual(await f.publicRead(),[]);
 assert.equal((await f.call("member","testimonialMine")).review.status,"Pending");
 await assert.rejects(f.call("member","testimonialList"),{code:"permission-denied"});
 await f.moderate();const [r]=await f.publicRead();assert.equal(r.rating,4);assert.equal(r.displayName,"URF Driver");
 assert.deepEqual(Object.keys(r).sort(),["body","displayName","publishedAt","rating"]);
});
test("no self approval or unprivileged moderation",async()=>{
 const f=fixture();await f.submit();f.data.set("leadership/member",{role:"admin"});
 await assert.rejects(f.moderate("member"),{code:"permission-denied"});
 f.data.delete("leadership/member");await f.submit("mod");
 await assert.rejects(f.moderate("member",{id:"mod"}),{code:"permission-denied"});
});
test("edits require fresh moderation and withdrawals remove public display",async()=>{
 const f=fixture();await f.submit();await f.moderate();assert.equal((await f.publicRead()).length,1);
 await assert.rejects(f.submit("member",{revision:1}),{code:"aborted"});
 await f.submit("member",{revision:2,anonymous:false,rating:2,body:"My honest updated experience."});assert.deepEqual(await f.publicRead(),[]);
 await f.moderate("mod",{revision:3});assert.equal((await f.publicRead())[0].displayName,"Member Name");
 await f.call("member","testimonialWithdraw",{revision:4});assert.deepEqual(await f.publicRead(),[]);
});
test("unpublish requires policy reason; inactive profiles disappear",async()=>{
 const f=fixture();await f.submit();await f.moderate();
 await assert.rejects(f.moderate("mod",{action:"unpublish",revision:2,reason:"Low rating"}),{code:"invalid-argument"});
 f.data.set("drivers/a",{authUid:"member",status:"Terminated"});invalidate();assert.deepEqual(await f.publicRead(),[]);
 await f.moderate("mod",{action:"unpublish",revision:2,reason:"Private information"});assert.equal(f.data.get("driverTestimonials/member").status,"Rejected");
});
test("moderator role matrix",()=>{
 for(const role of ["admin","coo","hr","chro","cpro"])assert.equal(canModerate({role}),true);
 assert.equal(canModerate({role:"department_manager",department:"Public Relations"}),true);
 assert.equal(canModerate({role:"department_manager",department:"Operations"}),false);
 assert.equal(canModerate({role:"driver"}),false);
});
