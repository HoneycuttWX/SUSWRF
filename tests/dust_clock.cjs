// The dust simulation's clock (render.js dustFrame), its GPU passes stubbed: the model time stepped keeps up with the
// picture shown at every replay speed and frame rate, in no more steps a frame.  [--web dir] [--report]
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const i=process.argv.indexOf('--web'), dir=path.join(i<0?'web':process.argv[i+1],'js/chase');
const R=fs.readFileSync(path.join(dir,'render.js'),'utf8');
const src=R.slice(R.indexOf('  function dustFrame(view) {'),R.indexOf('  // (testing) the field now: its box'));
const out={};
for(const [speed,fps] of [[.25,60],[1,30],[1,60],[1,144],[4,60],[8,60],[8,30],[16,60]]) {
  let now=0,stepped=0,most=0,inFrame=0,longest=0,winds=0;
  const DS={HZ:20,CATCH:3,IDLE:1e4,NX:160}, dsim={ok:true,parent:false,grid:[0,0,1,1],noneAt:0,last:0,acc:0,windF:-1,windAt:0,windT:0,windDirty:true,vtxN:0,width:160,alive:true};
  const mixSt={tIns:0,tMain:0};
  const f=new Function('dsim','DS','mixSt','performance','dustParent','dustLevel','dustReset','dustWind','dustStep','debrisFraction','alloc3D','gl',src+'\nreturn dustFrame')
    (dsim,DS,mixSt,{now:()=>now},()=>{},()=>{},()=>{},()=>{winds++},dt=>{stepped+=dt;inFrame++;longest=Math.max(longest,dt)},t=>t%10/10,()=>{},{});
  const n=10*fps;
  for(let k=0;k<n;k++) { now+=1000/fps; mixSt.tIns+=speed/fps; inFrame=0; f({debrisDt:speed/fps,tdust:1}); most=Math.max(most,inFrame); }
  out[speed+'x'+fps]={shown:+(10*speed).toFixed(2),stepped:+stepped.toFixed(2),most,longest:+longest.toFixed(3),winds};
}
console.log(JSON.stringify(out).replace(/},/g,'},\n '));
if(!process.argv.includes('--report')) {
  for(const [k,v] of Object.entries(out)) { assert(Math.abs(v.shown-v.stepped)<=.25,k+' '+JSON.stringify(v)); assert(v.most<=3 && v.longest<=.2+1e-9,k); }
  console.log('PASS dust clock');
}
