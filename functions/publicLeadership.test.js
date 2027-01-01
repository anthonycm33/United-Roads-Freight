"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchPublicLeadership, projectMember, publicText } = require("./publicLeadership");

function mockDb(leaders, drivers = {}) {
  return { collection(collection) {
    let values = [], fields, id;
    return {
      where(field, op, value) {
        if(collection === "leadership") {
          assert.equal(field,"role"); assert.equal(op,"in");
          values = Object.entries(leaders).filter(([,d])=>value.includes(d.role));
        } else {
          assert.equal(collection, "drivers"); assert.equal(field,"authUid");
          assert.equal(op,"=="); id=value;
          values = drivers[id] ? [[id,drivers[id]]] : [];
        }
        return this;
      },
      select(...names) { fields=names; return this; },
      limit(count) { assert.equal(count,1); return this; },
      async get() {
        assert.ok(fields.every(name=>["role","title","department","publicDisplayName","displayName","name"].includes(name)));
        const docs=values.map(([id,d])=>({id,data:()=>Object.fromEntries(fields.filter(k=>k in d).map(k=>[k,d[k]]))}));
        return { docs, empty:docs.length===0 };
      }
    };
  }};
}

test("public leadership contains only public display fields, custom title and correct order",async()=>{
  const leaders={
    ops:{role:"operations_manager",name:"AngryPatriot",title:"ATS Operations Manager",email:"private@example.com",updatedBy:"secret-uid"},
    chief:{role:"admin",name:"Anthonycm33",email:"private2@example.com"},
    coo:{role:"coo",displayName:"McCali"},
    hr:{role:"chro",name:"Ginger478"},
    trainer:{role:"trainer",name:"Private Trainer"},
    driver:{role:"driver",name:"Private Driver"}
  };
  const cards=await fetchPublicLeadership(mockDb(leaders));
  assert.deepEqual(cards.map(c=>c.name),["Anthonycm33","McCali","Ginger478","AngryPatriot"]);
  assert.equal(cards[3].title,"ATS Operations Manager");
  for(const card of cards) assert.deepEqual(Object.keys(card),["name","title","description"]);
  assert.doesNotMatch(JSON.stringify(cards),/private@example|secret-uid|Private Trainer|Private Driver/);
  leaders.ops.title="ETS Operations Manager";
  assert.equal((await fetchPublicLeadership(mockDb(leaders))).length,3);
  leaders.ops.title="ATS and ETS2 Operations Manager";
  assert.equal((await fetchPublicLeadership(mockDb(leaders)))[3].title,"Operations Manager");
  delete leaders.ops;
  assert.equal((await fetchPublicLeadership(mockDb(leaders))).length,3);
});
test("legacy missing name uses linked display name, never email or UID",async()=>{
  const leaders={legacy:{role:"department_manager",department:"Training",email:"private@example.com"},empty:{role:"hr",name:"person@example.com"},other:{role:"director_operations",name:"https://example.com"}};
  const cards=await fetchPublicLeadership(mockDb(leaders,{legacy:{name:"Training Lead",email:"private@example.com"},empty:{email:"private@example.com"},other:{name:"1234567890"}}));
  assert.deepEqual(cards,[{name:"Training Lead",title:"Training Manager",description:"Training Department"}]);
});
test("invalid public text is rejected and untrusted roles are skipped",()=>{
  assert.equal(publicText("user@example.com",80),"");
  assert.equal(publicText("+1 555 555 5555",80),"");
  assert.equal(publicText("<script>",80),"");
  assert.equal(projectMember({role:"constructor",name:"Unknown"}),null);
  assert.equal(projectMember({role:"trainer",name:"Ordinary Trainer"}),null);
  assert.equal(projectMember({role:"operations_manager",name:"AngryPatriot",title:"contact@example.com"}).title,"Operations Manager");
  assert.equal(projectMember({role:"ops",name:"Unknown"}),null);
});
