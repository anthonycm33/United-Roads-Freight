const {test} = require("node:test");
const assert = require("node:assert/strict");
const {modScopes,handleModOperation} = require("./mods");
class HttpsError extends Error { constructor(code,message) { super(message); this.code=code; } }
function fixture() {
  const map = new Map([
    ["leadership/admin",{role:"admin",name:"CEO"}],
    ["leadership/ats",{role:"operations_manager",title:"ATS Operations Manager"}],
    ["drivers/driver-record",{authUid:"driver"}]
  ]);
  let id=0;
  const snap=k=>({id:k.split("/").at(-1),exists:map.has(k),data:()=>map.get(k)});
  const all=n=>({docs:[...map.keys()].filter(k=>k.startsWith(n+"/")).map(snap)});
  const db={collection(n){return {
    doc(i){const k=n+"/"+(i||"id"+(++id));return {k,id:k.split("/").at(-1),get:async()=>snap(k)};},
    where(field,op,v){return {limit(){return {get:async()=>({empty:![...map].some(([k,d])=>k.startsWith(n+"/")&&d[field]===v)})};}};},
    get:async()=>all(n),orderBy(){return {limit(){return {get:async()=>all(n)};}};}
  };},async runTransaction(fn){
    const writes=[];
    await fn({get:async ref=>snap(ref.k),set:(r,d)=>writes.push([r.k,d]),update:(r,d)=>writes.push([r.k,{...map.get(r.k),...d}])});
    for(const [k,v] of writes)map.set(k,v);
  }};
  const FieldValue={serverTimestamp:()=>({toDate:()=>new Date(0)})};
  return (uid,data)=>handleModOperation({auth:uid?{uid}:null,data},{db,FieldValue,HttpsError});
}
const mod={name:"Test only",game:"ATS",requirement:"Required",version:"1.0",gameVersion:"test",convoy:"Not tested",downloadUrl:"https://example.invalid/test",loadOrder:1,instructions:"Test instructions",description:"",changeNote:"Test release"};
test("scope derives from authoritative leadership role and title",()=>{
  assert.deepEqual(modScopes({role:"operations_manager",title:"ATS Operations Manager"}),["ATS"]);
  assert.deepEqual(modScopes({role:"operations_manager",title:"ETS Operations Manager"}),["ETS2"]);
  assert.deepEqual(modScopes({role:"admin"}),["ATS","ETS2"]);
  assert.deepEqual(modScopes({role:"hr"}),[]);
});
test("catalog denies anonymous and applicant access; drivers cannot write",async()=>{
  const run=fixture();
  await assert.rejects(run(null,{operation:"modsList"}),{code:"unauthenticated"});
  await assert.rejects(run("pending",{operation:"modsList"}),{code:"permission-denied"});
  await assert.rejects(run("driver",{operation:"modsSave",mod}),{code:"permission-denied"});
});
test("validated catalog changes are scoped, revisioned, and audited",async()=>{
  const run=fixture();
  await assert.rejects(run("ats",{operation:"modsSave",mod:{...mod,game:"ETS2"}}),{code:"permission-denied"});
  await assert.rejects(run("admin",{operation:"modsSave",mod:{...mod,downloadUrl:"javascript:alert(1)"}}),{code:"invalid-argument"});
  await run("admin",{operation:"modsSave",mod});
  let list=await run("driver",{operation:"modsList"});
  assert.equal(list.mods.length,1);assert.equal(list.history.length,1);
  const id=list.mods[0].id;
  await run("ats",{operation:"modsSave",id,revision:1,mod:{...mod,version:"1.1"}});
  await assert.rejects(run("ats",{operation:"modsSave",id,revision:1,mod}),{code:"aborted"});
  await assert.rejects(run("ats",{operation:"modsSave",id,revision:2,mod:{...mod,game:"ETS2"}}),{code:"permission-denied"});
  await run("ats",{operation:"modsArchive",id,revision:2,note:"Testing archive"});
  list=await run("driver",{operation:"modsList"});
  assert.equal(list.mods.length,0);assert.equal(list.history.length,3);
  await run("admin",{operation:"modsSave",id,revision:3,mod});
  list=await run("driver",{operation:"modsList"});
  assert.equal(list.mods.length,1);assert.equal(list.history.length,4);
});
