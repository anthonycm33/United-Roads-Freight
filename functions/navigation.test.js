const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const html=fs.readFileSync(require("node:path").join(__dirname,"../driver-hub.html"),"utf8");
const nav=html.match(/<nav class="dashboard-nav"[\s\S]*?<\/nav>/)[0];
const attrs=tag=>Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
function make(node){
 const a=attrs(node),classes=new Set((a.class||"").split(" "));
 return {id:a.id,hidden:/\bhidden(?:\s|>)/.test(node),style:{display:a.style==="display:none"?"none":""},textContent:"",dataset:{view:a["data-view"],compactParent:a["data-compact-parent"],routeOnly:a["data-route-only"],hubShortcut:a["data-hub-shortcut"],hubRequires:a["data-hub-requires"]},classList:{contains:c=>classes.has(c),toggle:(c,on)=>on?classes.add(c):classes.delete(c)},setAttribute(){}};
}
function simulate(){
 const map=new Map(),groups=[],items=[],shortcuts=[];
 for(const m of nav.matchAll(/<div class="dashboard-nav-group" data-category="([^"]+)"[^>]*>([\s\S]*?)\n    <\/div>/g)){
  const buttons=[...m[2].matchAll(/<button[^>]*>/g)].map(x=>make(x[0]));
  const trigger=buttons.shift(),panel={hidden:true,setAttribute(){}};
  buttons.forEach(b=>{items.push(b);if(b.id)map.set(b.id,b);});
  groups.push({name:m[1],trigger,hidden:false,querySelectorAll:()=>buttons,querySelector:s=>s.endsWith("trigger")?trigger:panel});
 }
 for(const m of html.matchAll(/<button[^>]*data-hub-shortcut="[^"]+"[^>]*>/g))shortcuts.push(make(m[0]));
 for(const id of ["applications-pending-count","management-pending-count"])map.set(id,{hidden:true,textContent:"",setAttribute(){}});
 const source=html.slice(html.indexOf("const hubShortcuts="),html.indexOf("dashboardGroups.forEach(group => {\n  const trigger",html.indexOf("function syncDashboardMenus()")));
 const ctx={document:{getElementById:id=>map.get(id),querySelectorAll:()=>shortcuts},dashboardItems:items,dashboardGroups:groups,dashboardItemVisible:item=>!item.hidden&&item.style.display!=="none"};
 vm.createContext(ctx);vm.runInContext(source,ctx);
 const enable=id=>{map.get(id).hidden=false;map.get(id).style.display="";};
 return {map,groups,items,shortcuts,sync:ctx.syncDashboardMenus,enable,visible:id=>{const b=map.get(id);return !b.hidden&&b.style.display!=="none"&&!b.classList.contains("hub-consolidated");}};
}
test("six menu groups and original routes are present exactly once except role-specific personnel",()=>{
 const {groups,items}=simulate();
 assert.deepEqual(groups.map(g=>g.name),["driver","training","operations","hr","company","executive"]);
 assert.deepEqual(items.map(i=>i.dataset.view).sort(),["announcements","applications","award-management","convoys","department-reports","drivers","employee-ids","executive","fleet","handbook","leadership","mods","my-awards","onboarding","overview","performance","personnel","personnel","profile","recruitment-management","referrals","requests","staff-applications","staff-resources","testimonials","training","training-management"].sort());
 for(const {dataset:{view}} of items)assert.equal((html.match(new RegExp('id="view-'+view+'"','g'))||[]).length,1);
});
test("driver menu keeps profile tools accessible, only previously authorized routes shown",()=>{
 const x=simulate();x.enable("referral-nav");x.enable("personnel-self-nav");x.sync();
 assert.equal(x.visible("my-awards-nav"),false);
 assert.equal(x.visible("referral-nav"),false);
 assert.equal(x.shortcuts.find(b=>b.dataset.hubShortcut==="referral-nav").hidden,false);
 assert.equal(x.shortcuts.find(b=>b.dataset.hubShortcut==="testimonial-nav").hidden,true);
 assert.equal(x.groups.find(g=>g.name==="hr").hidden,true);
 assert.equal(x.groups.find(g=>g.name==="executive").hidden,true);
 assert.equal(x.map.get("training-management-nav").hidden,true);
});
test("manager and trainer routes retain role gates and awards fallback",()=>{
 const x=simulate();x.enable("drivers-nav");x.enable("employee-id-nav");x.enable("award-management-nav");x.enable("training-management-nav");x.sync();
 assert.equal(x.visible("employee-id-nav"),false);assert.equal(x.shortcuts.find(b=>b.dataset.hubShortcut==="employee-id-nav").hidden,false);
 assert.equal(x.visible("award-management-nav"),true);assert.equal(x.visible("training-management-nav"),true);
 assert.equal(x.visible("leadership-nav"),false);x.enable("onboarding-nav");x.sync();assert.equal(x.visible("onboarding-nav"),false);
 x.enable("leadership-nav");x.sync();assert.equal(x.visible("award-management-nav"),false);
 assert.equal(x.shortcuts.find(b=>b.dataset.hubShortcut==="award-management-nav").hidden,false);
 x.map.get("award-management-nav").style.display="none";x.sync();assert.equal(x.shortcuts.find(b=>b.dataset.hubShortcut==="award-management-nav").hidden,true);
});
