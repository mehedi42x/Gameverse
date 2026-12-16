import fs from 'node:fs'; import assert from 'node:assert';
const html=fs.readFileSync('apps/android/www/index.html','utf8');
const scene=JSON.parse(fs.readFileSync('games/farmverse/scene.json','utf8'));
const by=id=>scene.objects.find(o=>o.id===id);
for(const id of ['shop','market','decorstore']){
 const o=by(id); assert(o,id);
 assert.deepEqual([o.sx,o.sy,o.sz,o.y,o.z,o.rotY],[6.4,5.2,6.4,2.6,-54.2,0],id+' dims');
 const k=by(id==='shop'?'shopkeeper':id==='market'?'marketkeeper':'decorstorekeeper');
 assert.deepEqual([k.sx,k.sy,k.sz,k.y,k.z-o.z],[0.9,1.8,0.9,0.9,1],id+' keeper');
}
assert.equal(by('shop').logic.message,'STORE');
assert.equal(by('market').logic.message,'SELL STORE');
assert.equal(by('decorstore').logic.message,'DECOR STORE');
for(const needle of [
 'shop:{ label:"STORE", paint:"#dc2626"',
 'market:{ label:"SELL STORE", paint:"#16a34a"',
 'decorstore:{ label:"DECOR STORE", paint:"#db2777"',
 'o.sx = 6.4; o.sy = 5.2; o.sz = 6.4; o.rotY = 0;',
 'o.color = so._storeColor;',
 'case "shop":\n    case "market": {',
 '["#ec4899","#a855f7","#f59e0b","#22c55e","#38bdf8"]',
 'storeSignTexture(so._storeLabel, so._storeColor)',
 '2026-12-16 store-copy']) assert(html.includes(needle),needle);
// old per-store goods palettes must be gone
for(const old of ['"#f97316","#dc2626","#eab308"','"#ef4444","#f59e0b","#84cc16"'])
 assert(!html.includes(old),'old palette '+old);
console.log('store-copy OK: STORE/SELL exact DECOR copy, paint+sign only');
