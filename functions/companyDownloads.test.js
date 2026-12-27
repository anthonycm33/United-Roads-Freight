"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const original = Module._load;
let mode = "missing";
let requests = [];
const fakeStorage = {getStorage:()=>({bucket: name=>({file:(path, options)=>({
  async getMetadata(){ requests.push({name,path}); if(mode==="missing") throw Object.assign(Error("missing"),{code:404}); return [{size:207477,generation:"1"}]; },
  async download(){ requests.push({path,options}); return [Buffer.alloc(207477)]; }
})})})};
Module._load = function(name,...args){return name==="firebase-admin/storage"?fakeStorage:original.call(this,name,...args);};
const {companyFileList,downloadCompanyFile} = require("./companyDownloads");
const {handleModOperation} = require("./mods");
Module._load = original;
class HttpsError extends Error {constructor(code,message){super(message);this.code=code;}}
test("five private files are listed even if the objects have not been uploaded",async()=>{
  mode="missing";requests=[];
  const list=await companyFileList();
  assert.equal(list.length,5);
  assert.ok(list.every(item=>item.status==="Awaiting upload" && !("sha256" in item) && !("downloadUrl" in item)));
  assert.ok(requests.every(r=>r.path.startsWith("private-company-downloads/")));
});
test("unapproved or unauthenticated requests cannot reach storage",async()=>{
  requests=[];
  const db={collection:name=>name==="leadership"?{doc:()=>({get:async()=>({exists:false})})}:{where:()=>({limit:()=>({get:async()=>({empty:true})})})}};
  await assert.rejects(handleModOperation({data:{operation:"modsCompanyDownload",id:"mats"}},{db,HttpsError}),{code:"unauthenticated"});
  await assert.rejects(handleModOperation({auth:{uid:"applicant"},data:{operation:"modsCompanyDownload",id:"mats"}},{db,HttpsError}),{code:"permission-denied"});
  assert.equal(requests.length,0);
});
test("arbitrary object paths are rejected and wrong bytes never leave storage",async()=>{
  requests=[]; mode="wrong";
  await assert.rejects(downloadCompanyFile("../other",HttpsError),{code:"not-found"});
  assert.equal(requests.length,0);
  await assert.rejects(downloadCompanyFile("mats",HttpsError),{code:"failed-precondition"});
  assert.equal(requests[1].options.generation,"1");
});
