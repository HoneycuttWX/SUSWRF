'use strict';
const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const js=name=>fs.readFileSync('web/js/chase/'+name+'.js','utf8');
const r=js('render');
const g=(dx,u)=>({dx,box:[-100,-100,100,100],dims:[2,2,2],ztop:200,
  data:Uint8Array.from({length:24},(_,i)=>128+2*(i%3===0?u+2*Math.floor(i/3):i%3))});
const s={window:{},performance:{now:()=>1000},terrain:()=>50,
  WARP_MAX:240,dsim:{moves:[],pB:g(500,0),slot:[{a:g(30,10),b:g(30,30)}]},
  mixSt:{tPrev:10,tB:20,tMain:20,tIns:12.5}};
vm.createContext(s);
vm.runInContext(r.slice(r.indexOf('  function clearDust()'),r.indexOf('  function dustParent(')),s);
const out=[];
assert(s.debrisWind(0,0,100,out));
assert.deepEqual(out,[22,1,2,30]); // 8 texels, 25% through snapshot pair
assert(s.debrisWind(-50,-50,500,out,500)); // detailed terrain differs from model
assert.deepEqual(out,[15,1,2,30]);
assert(!s.debrisWind(-101,0,0,out));
s.dsim.slot[0].b=null;
assert(s.debrisWind(0,0,100,out));
assert.deepEqual(out,[7,1,2,500]); // retired nest cannot keep emitting
const track={id:3,x:80,y:80,wind:60,pts:[[10,0,0,0,40],[20,80,80,0,60]]};
const src=s.debrisSources([track])[0];
assert.deepEqual([src.x,src.y,src.wind,track.x],[20,20,45,80]);
vm.runInContext(js('damage'),s);
const D=s.window.Damage;
let speed=0;
const step=(x)=>D.step(.05,()=>{throw Error('unexpected wind fallback')},x=>100+x*.05,[0,0],
  [{id:3,x,y:0,wind:80}],()=>({score:1,bld:0,tree:0,crop:1}),
  (x,y,z,w)=>{w[0]=speed;w[1]=0;w[2]=1;w[3]=20;return true});
step(0); assert.equal(D.state.n,0);
speed=55; step(0); assert(D.state.n>0);
const p=D.state.debris[0].p,x=p[0];
assert(p[2]>100+x*.05 && p[2]<105+x*.05);
step(300); assert(p[0]>x && p[0]-x<5); // no tracker teleport
console.log('PASS debris wind, terrain, track interpolation and particle transport');
