// The swirl's uniforms: same for every page at one model time, bounded ages, no jump between frames, also after 30 days; fades where no vortex
const fs=require('fs'),s=fs.readFileSync(__dirname+'/../web/js/chase/render.js','utf8');
const cut=(a,b)=>s.slice(s.indexOf(a),s.indexOf(b,s.indexOf(a)));
const body=cut('  function vorticityOf(s)','  function rotationTravel(')+cut('  function windSlice(','  function insideWind(')+cut('  function readWind(','  function debrisWind(')+cut('  const sw = { a: [], b: []','  // The tornado\'s dust, simulated');
const make=()=>new Function('gl','box','dsim','hasWind','SWIRL',body+';return {swirlVolume,swirlUniforms,sw}');
const nx=40,box=[-1000,-1000,1000,1000],wind=(cx,V,R)=>{const d=new Uint8Array(nx*nx*20*3);for(let k=0;k<20;k++)for(let j=0;j<nx;j++)for(let i=0;i<nx;i++){const x=(i+.5)*50-1000-cx,y=(j+.5)*50-1000,q=(x*x+y*y)/R/R,o=2*V/R/(1+q),p=3*((k*nx+j)*nx+i);d[p]=128-2*o*y;d[p+1]=128+2*o*x;d[p+2]=130;}return{box,ztop:5000,dx:25,dims:[nx,nx,20],data:d};};
function page(){const U={},gl={uniform2f:(l,...v)=>U[l]=v,uniform4fv:(l,v)=>U[l]=[...v],uniform3fv:(l,v)=>U[l]=[...v],uniform2fv:(l,v)=>U[l]=[...v]},u=new Proxy({},{get:(_,k)=>k}),dsim={slot:[{b:null},{b:null},{b:null},{b:null}]};
  const m=make()(gl,[-50,-50,50,50],dsim,true,1);return{put:(w,bl,t,tp)=>{dsim.slot[0].b=w;m.swirlVolume(bl,t,tp);},at:t=>{m.swirlUniforms(u,{detail:.7},{k:1},t);return JSON.parse(JSON.stringify(U));},sw:m.sw};}
let bad=0;const ok=(c,n)=>{console.log(c?'ok  ':'FAIL',n);if(!c)bad++;};
for(const T of [1000,2592000]){
  const a=page(),b=page(); a.put(wind(0,50,200),false,T-4,null); a.at(T-3); a.put(wind(48,50,200),true,T,T-4); b.put(wind(48,50,200),false,T,null);
  const x=a.at(T),y=b.at(T); ok(JSON.stringify(x)===JSON.stringify(y),`t ${T}: a page that played on = one that seeks there`);
  const v=a.sw.b[0]; ok(a.sw.b.length===1&&Math.abs(v.c[1][0]-48)<15&&Math.abs(v.V-50)<8,`t ${T}: found at ${v.c[1].map(Math.round)}, V ${v.V.toFixed(0)}, R ${v.R.toFixed(0)}`);
  let worst=0,age=0,p=null,cj=0; for(let i=0;i<=1920;i++){const q=a.at(T-4+i/480*4); // 16 s, 1/120 s steps
    for(let l=0;l<4;l++){const w=l%2?1-q.swW[l>>1]:q.swW[l>>1],r=q.swF.slice(4*l,4*l+4);age=Math.max(age,Math.abs(r[3])/(l<2?4:16));
      if(p){const o=p.swF.slice(4*l,4*l+4);if(Math.abs(o[0]-r[0])>1e-6)worst=Math.max(worst,w);}}
    if(p)cj=Math.max(cj,Math.abs(q.swC[0]-p.swC[0])*1000); p=q;}
  ok(worst<0.01&&age<=0.5,`t ${T}: a layer is replaced at weight ${worst.toFixed(4)}, ages within ${age.toFixed(2)} periods`);
  ok(cj<0.6,`t ${T}: the axis moves ${cj.toFixed(3)} m a frame at most`);
}
const c=page();c.put(wind(0,3,300),false,10,null);ok(c.at(10).swirl[0]===0,'3 m/s: no relief');
const d=page();d.put(wind(0,50,200),false,0,null);d.put(wind(0,2,300),true,4,0);const q=[0,1,2,3,4].map(t=>d.at(t).swP[3]);ok(q[0]===1&&q[4]===0&&q[2]===.5,'a vortex that ends fades out: '+q);
process.exit(bad?1:0);
