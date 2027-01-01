import {test} from "node:test";
import assert from "node:assert/strict";
import {fleetCategory,fleetMatches,fleetPage,visibleFleetAssets} from "./fleet-ui.js";
const truck=(number,officialFamily,model="",status="Available")=>({number:String(number),type:"Truck",officialFamily,model,status});
const assets=[
 truck(2281,"T680 NG"),truck(2316,"Cascadia"),truck(2351,"W900 Studio"),truck(2361,"W900 Flat Roof"),
 {type:"Trailer",number:"81100",officialFamily:"53-foot dry van",status:"Available"},
 {type:"Trailer",number:"99999",officialFamily:"",status:"Assigned"},
 truck(2380,"","Rental Kenworth T-680"),truck(2381,"","Rental Mack Anthem")
];
test("model categories combine W900 variants and include every trailer",()=>{
 assert.deepEqual(assets.map(fleetCategory),["t680","other","w900","w900","trailers","trailers","t680","other"]);
 assert.equal(fleetCategory({type:"Truck",number:"2282"}),"t680");
 assert.equal(fleetMatches(assets,"all","","").length,assets.length-1);
 assert.equal(fleetMatches(assets,"w900","","").length,2);
});
test("category, search and status combine",()=>{
 assert.equal(fleetMatches(assets,"trailers","Assigned","99999").length,1);
 assert.equal(fleetMatches(assets,"trailers","Available","99999").length,0);
 assert.equal(fleetMatches(assets,"t680","","Mack").length,0);
 assert.equal(fleetMatches(assets,"all","","Mack").length,1);
});
test("pagination clamps, handles empty and partitions large fleet",()=>{
 const units=Array.from({length:90},(_,i)=>i);
 const pages=Array.from({length:6},(_,i)=>fleetPage(units,i+1));
 assert.equal(pages[0].start,1);assert.equal(pages[5].end,90);
 assert.deepEqual(pages.flatMap(p=>p.items),units);
 assert.equal(fleetPage(units,99).page,6);
 assert.deepEqual(fleetPage([],99),{page:1,pages:1,start:0,end:0,items:[]});
});

test("discontinued trucks are omitted from active inventory, but outstanding links stay visible as legacy",()=>{
 const old=truck(2316,"Cascadia","Freightliner Cascadia");
 const linked={...truck(2317,"Cascadia","Freightliner Cascadia","Assigned"),operator:"Existing driver"};
 assert.deepEqual(visibleFleetAssets([old,linked]),[linked]);
 assert.equal(fleetCategory(linked),"other");
 assert.deepEqual(fleetMatches([old,linked],"all","",""),[linked]);
});
