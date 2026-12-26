const assert=require('node:assert/strict'), fs=require('fs'),vm=require('vm');
const {Car}=require('../web/js/chase/carphys.js');
const ground=()=>({h:0,n:[0,0,1],mu:1.12,crr:.012,kpk:.12,apk:.125,rough:0,C:1.32,name:'asphalt'});
let baseline;
for (const fps of [60,20,15,12,10]){
 const c=new Car('suv',ground);
 c.control(.5,0,0,false);
 for(let i=0;i<10*fps;i++) {
   c.update(1/fps);
   const pose=c.renderPose();
   assert(pose.wheelPoses().every(w=>w.c.every(Number.isFinite)));
 }
 assert(Math.abs(c.t-10)<.00001);
 if (!baseline)baseline=c.p;
 assert.deepEqual(c.p,baseline);
 console.log(fps,c.t.toFixed(3),c.p[0].toFixed(2));
}
const r=fs.readFileSync('web/js/chase/render.js','utf8');
const context={DS:{},dsim:{grid:[-50,-50,50,50]},perf:{scale:1,ms:16},gl:new Proxy({}, {get:(_,k)=>(...args)=>calls.push(k)})};
const calls=[];
vm.createContext(context);
vm.runInContext(r.slice(r.indexOf('  const dustLevels'),r.indexOf('  function dustFrame(')),context);
for(const [d,w,n,h] of [[100,160,40,20],[2200,128,32,15],[5200,96,24,10],[12000,64,16,5]]){
 context.dustLevel({eye:[d,0,0]},0);assert.equal(context.DS.NX,w);assert.equal(context.DS.NZ,n);assert.equal(context.DS.HZ,h);
}
context.texParams=()=>{};
vm.runInContext(r.slice(r.indexOf('  function alloc3D('),r.indexOf('  function mixInto(')),context);
const tex={};
for(const w of [10,10,11])context.alloc3D(tex,1,w,10,10,1,1,new Uint8Array(1100));
assert.deepEqual(calls.filter(c=>c.includes('Image3D')),['texImage3D','texSubImage3D','texImage3D']);
console.log('dust and texture checks passed');
// (3.4.3) the dust's wind: a nest under 150 m, else up to 300 m, else the run's own grid round the tornado; back on
// a fine nest when one comes; nothing without wind
{
 const dc={performance:{now:()=>5000},Math,Float32Array};
 vm.createContext(dc);
 vm.runInContext('var DS={SPAN:12000};var dsim={ok:true,parent:false,slot:[0,1,2,3].map(()=>({a:null,b:null}))};'+
  r.slice(r.indexOf('  function dustReset()'),r.indexOf('  // The night sky\'s stars'))+
  r.slice(r.indexOf('  const DUST_PAR'),r.indexOf('  // the wind on the dust\'s grid (DSIM_WIND_FS)')),dc);
 const ds=dc.dsim, nest=(dx,x=0)=>({box:[x-2000,-2000,x+2000,2000],ztop:3000,dx});
 const load=(bs,pB)=>{ds.slot.forEach((s,i)=>{s.b=bs[i]||null;});ds.pB=pB;vm.runInContext('dustVolume()',dc);};
 const run={box:[-50000,-50000,50000,50000],ztop:18000,dx:1000};
 for(const dx of [150,200,300]){load([nest(dx)],run);assert.equal(ds.parent,false);assert.deepEqual([...ds.grid],[-2000,-2000,2000,2000]);}
 load([nest(1000)],run);assert.equal(ds.parent,true);
 dc.view={eye:[0,0,0],vortices:[{x:12345,y:-8130,wind:80},{x:90000,y:0,wind:90}]};
 vm.runInContext('dustParent(view)',dc);
 assert.deepEqual([...ds.grid],[12250-3000,-8250-3000,12250+3000,-8250+3000]);
 assert.equal(ds.noneAt,0);
 ds.vort=dc.view.vortices;
 const VT=vm.runInContext('dustVortices(1000)',dc);assert.equal(ds.vtxN,1);assert.equal(VT[2],80);
 vm.runInContext('dustVortices(100)',dc);assert.equal(ds.vtxN,0);
 load([nest(100,12000)],run);assert.equal(ds.parent,false);assert.deepEqual([...ds.grid],[10000,-2000,14000,2000]);
 load([],null);assert.equal(ds.parent,false);assert.equal(ds.noneAt,5000);
 dc.view={eye:[0,0,0],vortices:[]};ds.pB=run;ds.parent=true;ds.noneAt=0;vm.runInContext('dustParent(view)',dc);assert.equal(ds.noneAt,5000);
 console.log('dust wind source checks passed');
}
const perfEnv={performance:{now:()=>clock},gl:{getExtension:()=>null}};
let clock=1;
vm.createContext(perfEnv);
vm.runInContext(r.slice(r.indexOf('  const perf = {scale:'),r.indexOf('  function frame(view, cars)')),perfEnv);
let factor;
for(let i=0;i<150;i++){clock+=40;factor=perfEnv.budget({})}
assert.equal(factor,.625);
for(let i=0;i<1100;i++){clock+=16.66;factor=perfEnv.budget({})}
assert.equal(factor,1);
console.log('scale drops and recovers');
