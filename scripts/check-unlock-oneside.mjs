import fs from "fs";
const html=fs.readFileSync("apps/android/www/index.html","utf8");
function extract(name){const i=html.indexOf("function "+name+"(");let d=0,j=html.indexOf("{",i);for(let k=j;k<html.length;k++){if(html[k]==="{")d++;if(html[k]==="}"){d--;if(!d)return html.slice(i,k+1);}}throw name;}
const src=["gvNum","farmCount","farmPoint","farmNormConfig","farmEmptyPlot","farmLevel","farmEffectiveLevel","farmSyncLevel","farmNormState","farmPlotGroups","farmNextPlotGroup","farmBuyPlot","farmPlotUnlocked"].map(n=>{try{return extract(n)}catch(e){return ""}}).join("\n");
eval(src+";globalThis.__={farmNormConfig,farmNormState,farmPlotGroups,farmNextPlotGroup,farmBuyPlot,farmPlotUnlocked};");
const {farmNormConfig,farmNormState,farmPlotGroups,farmNextPlotGroup,farmBuyPlot}=globalThis.__;
const live=JSON.parse(fs.readFileSync("games/farmverse/scene.json","utf8"));
live.farming.plots.forEach(p=>{delete p.group;delete p.groupPrice;}); // simulate live v2.9.1 stripped package
const cfg=farmNormConfig(live.farming,[]);
console.log("derived groups land0:",farmPlotGroups(cfg,null,0).map(g=>g.group+":"+g.count+"/"+g.unlockedCount+"@"+g.price).join(" "));
// old save both sides, unlockV28 already true (owner state)
let raw={starterGranted:true,coins:5404,unlockV28:true,unlockedPlots:["plot-1","plot-2","plot-3","plot-4","plot-5","plot-6","plot-7","plot-8","plot-9","plot-10"],plots:{}};
let st=farmNormState(raw,cfg);
console.log("after migration unlocked:",st.unlockedPlots.join(","));
// own-land ids local
cfg.plots.forEach(p=>{if(p.land===0)p.id=p.localId;});
console.log("groups after:",farmPlotGroups(cfg,st,0).slice(0,3).map(g=>g.group+":"+g.unlockedCount+"/"+g.count+" locked"+g.lockedCount).join(" "));
let next=farmNextPlotGroup(cfg,st,0); console.log("next group",next.group,next.lockedCount,next.price);
let buy=farmBuyPlot(st,cfg,"plot-1"); console.log("buy plot-1",buy,"unlocked now",st.unlockedPlots.filter(id=>/^plot-(1|2|3|4|5|11|12|13|14|15)$/.test(id)).join(","));
// planted north preserved
let raw2={starterGranted:true,coins:0,unlockV28:true,unlockedPlots:["plot-1","plot-2","plot-6"],plots:{"plot-1":{state:"planted",cropId:"mango",plantedAt:1}}};
console.log("planted preserved:",farmNormState(raw2,cfg).unlockedPlots.join(","));
// paid north preserved
let raw3={starterGranted:true,coins:0,unlockV28:true,unlockedPlots:[1,2,3,4,5,11,12,13,14,15].map(n=>"plot-"+n),plots:{}};
console.log("paid north kept:",farmNormState(raw3,cfg).unlockedPlots.length);

console.log("check-unlock-oneside OK");
