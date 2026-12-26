// The whole CPU debris system without WebGL: a translating vortex in quantized nest volumes, sloping terrain, the
// blend's clock (gaps, seeks, accelerated replay), the coarse-grid fallback, frame rates.  Run from the build's root.
// node tests/debris_particles.cjs [--web dir] [--report]   (--report: print the numbers, assert nothing)
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const arg=k=>{const i=process.argv.indexOf(k);return i<0?null:process.argv[i+1]};
const dir=path.join(arg('--web')||'web','js/chase'), report=process.argv.includes('--report');
const js=n=>fs.readFileSync(path.join(dir,n+'.js'),'utf8');
const R=js('render'), region=R.slice(R.indexOf('  function clearDust()'),R.indexOf('  function dustParent('));

const CX=t=>20*t, CY=t=>8*t, U=[20,8];
const terrain=(x,y)=>300+40*Math.sin(x/700)+0.04*y;
// the resolved circulation (world m, h over the ground): environment + Rankine-like vortex, inflow and rising ring
function air(x,y,h,t,V) {
  if(V===0) return [0,0,0]; // the wind has died
  const dx=x-CX(t), dy=y-CY(t), r=Math.max(1,Math.hypot(dx,dy)), q=r/100;
  const vt=V*2*q/(1+q*q), inf=-0.35*vt*Math.max(0,1-h/150), up=0.4*V*Math.exp(-((q-0.8)**2)/0.5)*Math.min(1,h/60)*Math.max(0,1-h/1500);
  return [U[0]*.9-dy/r*vt+dx/r*inf, U[1]*.9+dx/r*vt+dy/r*inf, up];
}
function grid(t,dx,span,n,nz,V,centred) {
  const snap=4*dx, cx=centred?Math.round(CX(t)/snap)*snap:0, cy=centred?Math.round(CY(t)/snap)*snap:0, H=span/2;
  const g={dx,box:[cx-H,cy-H,cx+H,cy+H],ztop:2400,dims:[n,n,nz],data:new Uint8Array(3*n*n*nz)};
  let m=0;
  for(let k=0;k<nz;k++) for(let j=0;j<n;j++) for(let i=0;i<n;i++) {
    const x=cx-H+(i+.5)*span/n, y=cy-H+(j+.5)*span/n, z=(k+.5)*g.ztop/nz;
    for(const v of air(x,y,Math.max(0,z-terrain(x,y)),t,V)) g.data[m++]=Math.max(0,Math.min(255,Math.round(v*2+128)));
  }
  return g;
}
function world(o={}) {
  let seed=o.seed||7;
  const window={};
  Math.random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
  const dsim={moves:[],pA:null,pB:null,parent:!!o.coarse,slot:[0,1,2,3].map(()=>({a:null,b:null}))};
  const mixSt={tPrev:null,tB:null,tMain:null,tIns:null};
  // (plain functions, not a vm context, whose global lookups would swamp the timings)
  const r=new Function('WARP_MAX','dsim','mixSt','terrain','performance',region+'\nreturn {debrisWind,debrisSources}')(240,dsim,mixSt,terrain,{now:()=>0});
  new Function('window','performance',js('damage'))(window,{now:()=>0});
  const s={window,dsim,mixSt,...r};
  const w={s,D:s.window.Damage,shown:null,last:null,V:o.V??60,o,pts:[],cost:[],spawned:0};
  return w;
}
function volume(w,t,blend) {
  const {dsim,mixSt}=w.s;
  if(!blend) for(const q of dsim.slot) q.b=null;
  dsim.slot[0].a=blend?dsim.slot[0].b:null;
  if(!w.o.coarse) dsim.slot[0].b=grid(t,30,3600,60,40,w.V,true);
  dsim.pA=blend?dsim.pB:null;
  dsim.pB=grid(t,500,30000,30,12,w.V===0?0:w.o.coarse?w.V*.25:1e-3,false);
  mixSt.tPrev=blend?mixSt.tB:null; mixSt.tB=t;
  w.pts=w.pts.filter(p=>p[0]<t); w.pts.push([t,CX(t)+(w.o.off||0),CY(t),2,w.V]);
}
const HIT={score:.4,bld:.4,tree:.4,crop:.2};
const still=()=>[0,0,0];
function frame(w,shown,real,fallback=still) {
  const {mixSt}=w.s;
  mixSt.tMain=mixSt.tIns=shown;
  const V=w.V, tr=V>0?w.s.debrisSources([{id:1,x:CX(shown),y:CY(shown),wind:V,ef:2,pts:w.pts}]):[];
  const o=[0,0], hit=()=>HIT, D=w.D;
  const t0=process.hrtime.bigint();
  if(D.advance) D.advance(shown,real,fallback,terrain,o,tr,hit,w.s.debrisWind,w.speed??0);
  else { // Codex revision C: game.js's own clock
    const dt=w.last!==null?Math.max(0,Math.min(.1,shown-w.last)):real;
    if(dt>0) D.step(dt,fallback,terrain,o,tr,hit,w.s.debrisWind);
  }
  w.cost.push(Number(process.hrtime.bigint()-t0)/1e6);
  w.last=shown;
}
// snapshots every gap model s, shown one behind, for secs of real time
function run(w,{secs=30,fps=60,gap=1.5,speed=1,t0=0}={}) {
  w.speed=speed; volume(w,t0,false); let k=1; volume(w,t0+gap,true);
  const n=Math.round(secs*fps); let t=t0;
  for(let i=0;i<n;i++) {
    t=t0+i/fps*speed;
    while(t>=t0+k*gap) { k++; volume(w,t0+k*gap,true); }
    frame(w,t,1/fps);
  }
  return t;
}
function stats(w,t) {
  const P=w.D.state.debris.filter(q=>!q.rest && !q.dead), n=P.length; let x=0,y=0,bad=0,below=0,near=0,h=0,up=0;
  for(const q of P) {
    x+=q.p[0]; y+=q.p[1];
    if(![...q.p,...q.v,...q.a].every(Number.isFinite)) bad++;
    const a=q.p[2]-terrain(q.p[0],q.p[1]); h+=a; if(a>10) up++; if(a<-0.75) below++;
    if(Math.hypot(q.p[0]-CX(t),q.p[1]-CY(t))<500) near++;
  }
  x/=n; y/=n;
  // the shape seen from above, the outermost 2% left out: a square's corners hold 21.5% of it, a disc's none
  const R=Math.sqrt(P.reduce((a,q)=>a+(q.p[0]-x)**2+(q.p[1]-y)**2,0)/n);
  const sx=P.map(q=>q.p[0]).sort((a,b)=>a-b), sy=P.map(q=>q.p[1]).sort((a,b)=>a-b), lo=Math.floor(.02*n), hi=n-1-lo;
  const mx=(sx[lo]+sx[hi])/2, my=(sy[lo]+sy[hi])/2, ax=(sx[hi]-sx[lo])/2, ay=(sy[hi]-sy[lo])/2;
  const inBox=P.filter(q=>Math.abs(q.p[0]-mx)<=ax&&Math.abs(q.p[1]-my)<=ay);
  const corner=inBox.filter(q=>((q.p[0]-mx)/ax)**2+((q.p[1]-my)/ay)**2>1).length/inBox.length;
  const c=w.cost.slice().sort((a,b)=>a-b);
  return {n,dist:+Math.hypot(x-CX(t),y-CY(t)).toFixed(1),near:+(near/n).toFixed(3),spread:+R.toFixed(1),height:+(h/n).toFixed(1),aloft:+(up/n).toFixed(3),
          corner:+corner.toFixed(3),bad,below,p50:+c[c.length>>1].toFixed(3),p95:+c[Math.floor(c.length*.95)].toFixed(3),max:+c[c.length-1].toFixed(2)};
}
const out={};
const scene=(name,o,r)=>{const w=world(o);const t=run(w,r);out[name]=stats(w,t);out[name].total=w.D.state.debris.length;return [w,t];};
const check=(f)=>{ if(!report) f(); };

{ const [w]=scene('live',{},{});
  // the wind dies: nothing raised, everything down or gone within its lifetime
  const n0=out.live.n; w.V=0; let t=w.last; volume(w,t+1,false); volume(w,t+2,true);
  let half=null;
  for(let i=0;i<2400;i++) { t+=1/60; frame(w,t,1/60); if(half===null && w.D.state.debris.filter(q=>!q.rest).length<n0/2) half=i/60; }
  out.windDies={before:n0,airborne40s:w.D.state.debris.filter(q=>!q.rest).length,halfLife:half}; }
for(const fps of [30,60,120]) scene('fps'+fps,{},{fps});
scene('gap5',{},{gap:5}); scene('gap10',{},{gap:10});
for(const speed of [4,8,16]) { scene('replay'+speed+'x',{},{speed,gap:1.5*speed,secs:Math.max(8,40/speed)}); }
scene('replay8x30fps',{},{speed:8,gap:12,fps:30,secs:8});
scene('coarse',{coarse:true},{}); scene('strong',{V:80},{}); scene('trackerOff150m',{off:150},{});
{ // the blend's clock steps back a little at every new volume (its mix is up to 125 ms old): no time gained by it
  const w=world({V:0}); volume(w,0,false); volume(w,1000,true);
  let t=0; for(let i=0;i<600;i++) { t+=1/60; if(i%60===59) t-=.1; frame(w,t,1/60); }
  const q=w.D.state; out.clock={shown:+t.toFixed(2),integrated:q.clock===undefined?null:+(q.clock/1000).toFixed(2)}; }
{ // a seek back a minute, a rollback with no notice from the replay bar, a skip forward
  const w=world(); run(w,{secs:25,t0:100}); const n=w.D.state.n;
  for(const t0 of [40,400]) { volume(w,t0,false); volume(w,t0+1.5,true); frame(w,t0,1/60); frame(w,t0+1/60,1/60);
    const P=w.D.state.debris.filter(q=>!q.rest);
    out['seek'+t0]={before:n,left:P.filter(q=>Math.hypot(q.p[0]-CX(t0),q.p[1]-CY(t0))>600).length}; run(w,{secs:10,t0}); } }
{ // the picture waits for a late volume: the debris goes on circling for 3 s, not hung in the air; paused, it stays
  const w=world(), t=run(w,{secs:20}), q=w.D.state.debris.find(q=>!q.rest && q.p[2]-terrain(q.p[0],q.p[1])>5) || w.D.state.debris[0];
  const go=n=>{const p=q.p.slice(); for(let i=0;i<n;i++) frame(w,w.last,1/60); return +Math.hypot(q.p[0]-p[0],q.p[1]-p[1]).toFixed(1);};
  w.speed=0; const paused=go(60); w.speed=1; out.held={paused,running:go(60)}; }
{ // no wind from the start; the sources retired
  const w=world({V:0}); run(w,{secs:5}); out.noWind={n:w.D.state.debris.length}; }
{ // (3.4.9) none cut out of the air to make room; one past FAR_M drawn moving every frame; the GPU told where to raise its own
  const w=world({V:95}); let cut=0, prev=new Map(), t=0;
  volume(w,0,false); volume(w,1.5,true); let k=1;
  for(let i=0;i<1500;i++) { t=i/60; while(t>=k*1.5) { k++; volume(w,k*1.5,true); } frame(w,t,1/60);
    const cur=new Map(w.D.state.debris.map(q=>[q,q.born])), I=w.D.state;
    for(const [q,b] of prev) if(!cur.has(q) && !q.rest && I.clock-q.born<35000-1) cut++;
    prev=cur; }
  out.violent={n:w.D.state.n,cut};
  const D=w.D, q=D.state.debris.find(q=>!q.rest&&Math.hypot(...q.v)>15); D.state.debris.length=0; D.state.debris.push(q);
  q.p=[4000,0,900]; q.v=[24,0,0]; q.g=NaN; q.born=D.state.clock-3000; const xs=[], none=()=>[30,0,8,30];
  for(let i=0;i<30;i++) { D.step(1/60,none,()=>300,[0,0],[],()=>HIT,none); xs.push(D.state.inst[0]+D.state.origin[0]); }
  const d=xs.slice(1).map((x,i)=>x-xs[i]); out.far={least:+Math.min(...d).toFixed(3),most:+Math.max(...d).toFixed(3)};
  w.s.window.Render={gpuDebris:()=>true,terrain:()=>290};
  D.step(1/60,none,()=>300,[0,0],[{id:1,x:0,y:0,wind:90,ef:4}],()=>HIT,none);
  out.source={n:D.state.src?.length,r:D.state.src?.[0]?.r,fix:D.state.gfix?.v[4]};
  D.step(1/60,none,()=>300,[0,0],[],()=>HIT,none); out.source.after=D.state.src?.length; }
console.log(JSON.stringify(out,null,0).replace(/},/g,'},\n '));
check(()=>{
  for(const [k,v] of Object.entries(out)) if(v.dist!==undefined) {
    assert.equal(v.bad,0,k+' NaN'); assert.equal(v.below,0,k+' below terrain'); assert(v.n>40,k+' has debris');
    assert(v.corner<0.16,k+' is not a box: '+v.corner);
  }
  for(const k of ['live','fps30','fps60','fps120','gap5','strong','replay4x','replay8x','replay8x30fps','coarse','trackerOff150m'])
    { assert(out[k].dist<130,k+' centroid '+out[k].dist); assert(out[k].near>.7,k+' near '+out[k].near); }
  for(const k of ['n','spread','height']) assert(Math.abs(out.fps30[k]/out.fps60[k]-1)<.2,'30/60 FPS '+k+': '+out.fps30[k]+' '+out.fps60[k]);
  assert(out.windDies.airborne40s===0 && out.windDies.halfLife<15);
  assert(Math.abs(out.clock.integrated-out.clock.shown)<.15,'clock '+JSON.stringify(out.clock));
  assert(out.held.paused===0 && out.held.running>3);
  assert.equal(out.seek40.left,0); assert.equal(out.seek400.left,0); assert.equal(out.noWind.n,0);
  assert.equal(out.violent.cut,0,'cut from the air: '+out.violent.cut); assert(out.violent.n>1000);
  assert(out.far.least>0 && out.far.most<4*out.far.least,'far pieces stutter '+JSON.stringify(out.far));
  assert(out.source.n===1 && out.source.r>65 && out.source.fix===10 && out.source.after===0,JSON.stringify(out.source));
  console.log('PASS debris particles');
});
