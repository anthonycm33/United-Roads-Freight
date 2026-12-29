const assert=require("node:assert/strict"), fs=require("node:fs"),vm=require("node:vm");
const data=new Map();let tick=0;
class Snap{constructor(ref,val){this.ref=ref;this.id=ref.path.split("/").at(-1);this.val=val;this.exists=val!==undefined;}get(k){return this.val?.[k]}data(){return this.val}}
class Doc{constructor(path){this.path=path}collection(name){return new Col(this.path+"/"+name)}async get(){return new Snap(this,data.get(this.path))}}
class Col{constructor(path,filter=null){this.path=path;this.filter=filter}doc(id){return new Doc(this.path+"/"+id)}where(k,op,v){return new Col(this.path,[k,v])}async get(){return {docs:[...data].filter(([p,v])=>p.startsWith(this.path+"/")&&p.split("/").length===this.path.split("/").length+1&&(!this.filter||v[this.filter[0]]===this.filter[1])).map(([p,v])=>new Snap(new Doc(p),v))}}}
const db={collection:p=>new Col(p),runTransaction:async f=>{const writes=[];const tx={get:r=>r.get(),create:(r,v)=>{if(data.has(r.path))throw Error("duplicate");writes.push([r.path,v])},set:(r,v)=>writes.push([r.path,v])};await f(tx);for(const [p,v] of writes)data.set(p,v);}};
class HttpsError extends Error {constructor(code,msg){super(msg);this.code=code}}
const {handleHandbookOperation}=require("./handbook");
const FieldValue={serverTimestamp:()=>{const stamp=1760000000000+(++tick)*1000;return {toDate:()=>new Date(stamp)}}};
const call=(uid,body)=>handleHandbookOperation({auth:uid?{uid}:null,data:{operation:"companyHandbook",handbook:body}},{db,FieldValue,HttpsError});
const denied=async (uid,body,code="permission-denied")=>assert.rejects(call(uid,body),e=>e.code===code);
(async()=>{
data.set("leadership/ceo",{role:"admin",name:"CEO"});
data.set("leadership/hr",{role:"chro",name:"HR"});
data.set("drivers/random-id",{authUid:"driver",status:"Active",name:"Driver"});
data.set("drivers/removed",{authUid:"former",status:"Removed",name:"Former"});
data.set("applications/pending",{uid:"pending",status:"pending"});
data.set("leadership/suspended",{role:"hr"});
data.set("drivers/suspended",{authUid:"suspended",status:"Suspended"});
data.set("leadership/invalid",{role:"unknown"});
await denied(null,{operation:"status"},"unauthenticated");
await denied("pending",{operation:"status"});
await denied("former",{operation:"status"});
await denied("suspended",{operation:"status"});
await denied("invalid",{operation:"status"});
await denied("driver",{operation:"report"});
const pdfBase64=Buffer.from("%PDF-1.4\nTEST").toString("base64");
const publish={operation:"publish",version:"1.2",effectiveDate:"2026-12-20",pdfBase64};
await denied("hr",publish);await denied("driver",publish);
assert.equal((await call("ceo",{operation:"status"})).current,null);
const meta=await call("ceo",publish);
await denied("ceo",publish,"already-exists");
const version={version:meta.version,digest:meta.digest};
await denied("pending",{operation:"download",...version});
assert.equal((await call("driver",{operation:"download",...version})).pdfBase64,pdfBase64);
await denied("driver",{operation:"acknowledge",...version,accepted:false},"invalid-argument");
const ack=await call("driver",{operation:"acknowledge",...version,accepted:true});
assert.equal((await call("driver",{operation:"acknowledge",...version,accepted:true})).acknowledgedAt,ack.acknowledgedAt);
assert.equal((await call("driver",{operation:"status"})).acknowledgedAt,ack.acknowledgedAt);
const report=await call("hr",{operation:"report"});
assert.equal(report.members.length,3);assert.equal(report.members.filter(r=>r.acknowledgedAt).length,1);
const newMeta=await call("ceo",{...publish,version:"1.3"});
assert.equal((await call("driver",{operation:"status"})).acknowledgedAt,null);
await denied("driver",{operation:"acknowledge",...version,accepted:true},"failed-precondition");
assert(data.has("companyHandbooks/versions/items/1.2/acknowledgments/driver"));
await denied("driver",{operation:"download",...version},"failed-precondition");
data.delete("drivers/random-id");await denied("driver",{operation:"status"});
console.log("PASS: unauthenticated, pending, former and revoked membership denied; HR-only report; executive-only publish; immutable version and timestamps; fresh acknowledgment; stale version denied; old record preserved.");
})().catch(e=>{console.error(e);process.exit(1)});