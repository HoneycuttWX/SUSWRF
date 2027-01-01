'use strict';
(async function(){
  const scene=new URLSearchParams(location.search).get('name'),webgpu=/[?&]gpu=webgpu(&|$)/.test(location.search);
  const errors=[], warnings=[], settings={...cfg};
  const result={scene,settings,errors,warnings,frame:0,threeLoaded:null};
  const check=(condition,reason)=>{if(!condition)throw Error(reason);};
  window.addEventListener('error',e=>errors.push(e.error?.stack||e.message||'script error'));
  window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
  console.error=(...a)=>errors.push(a.map(String).join(' '));
  console.warn=(...a)=>warnings.push(a.map(String).join(' '));
  const wall=performance.now.bind(performance);
  const pause=()=>new Promise(r=>setTimeout(r,10));
  async function until(test,why){
    const start=wall();
    while(!test()){check(wall()-start<30000,why());await pause();}
  }
  let seed=cfg.seed;
  Math.random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  performance.now=()=>10000+result.frame*1000/cfg.hz;
  const NativeDate=Date;
  window.Date=class extends NativeDate{
    constructor(...a){super(...(a.length?a:[Date.now()]));}
    static now(){return 1780000000000+Math.floor(performance.now());}
  };
  const load=name=>new Promise((ok,no)=>{
    const el=document.createElement('script');
    el.src='/static/js/'+name+'.js';el.onload=ok;el.onerror=()=>no(Error('missing '+el.src));
    document.head.append(el);
  });
  window.unpack=buf=>{
    const n=new DataView(buf).getUint32(0,true);
    return {header:JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,n))),data:new Uint8Array(buf,4+n)};
  };
  const box=[-50,-50,50,50];
  async function context(cv){
    cv.style.cssText='display:block;width:'+cfg.width+'px;height:'+cfg.height+'px';
    // (WebGPU: parity.cjs serves the page a gl2.js that hands out this same context)
    const attrs={antialias:false,preserveDrawingBuffer:true,powerPreference:'high-performance'};
    const gl=webgpu?await (await import('/static/js/gpu/gl2.js')).create(cv,attrs):cv.getContext('webgl2',attrs);
    check(gl,'WebGL2 unavailable');
    check(!!gl.isWebGPU===webgpu,'not the renderer asked for');
    result.renderer=webgpu?'webgpu':'webgl2';
    const extension=gl.getExtension.bind(gl),dbg=extension('WEBGL_debug_renderer_info');
    result.gpu=dbg?gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
    // Synchronous link checks, no timing-dependent budgets or asynchronous shader fallbacks.
    gl.getExtension=name=>/parallel_shader_compile|disjoint_timer_query/i.test(name)?null:extension(name);
    return gl;
  }
  const cvGl=cv=>cv.id==='volCanvas'?Vol.gl():Render.gl();
  function finish(gl){
    gl.finish();
    check(!gl.isContextLost(),'context lost');
    const error=gl.getError();
    check(!error,'GL error '+error+' on frame '+result.frame);
  }
  function packed(header,data){
    const h=new TextEncoder().encode(JSON.stringify(header)),a=new Uint8Array(4+h.length+data.length);
    new DataView(a.buffer).setUint32(0,h.length,true);a.set(h,4);a.set(data,4+h.length);
    return new Response(a);
  }
  async function mainView(packet){
    const land=scene==='landscape';
    // Use the page's actual controls and renderer, without starting its live pollers.
    const doc=new DOMParser().parseFromString(await (await fetch('/static/index.html')).text(),'text/html');
    document.body.append(doc.getElementById('volWin'));
    window.$=id=>document.getElementById(id);
    window.S={frames:[],live:false,product:'fixture'};
    window.map={redraw(){}};
    window.api=async url=>{
      if(url.startsWith('/api/volume/landcover')){
        const a=new Uint8Array(256*256).map((_,i)=>[30,40,10,40][((i>>4)+(i>>12))%4]);
        return packed({W:256,H:256},a);
      }
      if(url.startsWith('/api/volume/roads'))return Response.json({roads:[],pending:false});
      if(!url.startsWith('/api/volume?'))return fetch(url);
      if(land)return new Response(packet);
      // Synthetic scalar field for the main page's single-channel volume shader.
      const {header:h,data}=unpack(packet);
      const a=new Uint8Array(h.nx*h.ny*h.nz).map((_,i)=>Math.max(data[i*2],data[i*2+1]));
      return packed({...h,channels:1,field:'dbz',units:'dBZ',scale:2,offset:66,insets:[],wind:undefined},a);
    };
    const queue=[];
    window.requestAnimationFrame=fn=>queue.push(fn);
    // Canvas dimensions never change. Suppress the initial resize notification.
    window.ResizeObserver=class {observe(){}};
    const cv=$('volCanvas'),gl=await context(cv);
    Vol.init();
    settings.mode=land?'cloud':'vol';
    $('volMode').value=settings.mode;$('volMode').onchange();
    Vol.open(box);
    await until(()=>$('volStatus').textContent.includes('points'),()=>'Vol.open: '+$('volStatus').textContent);
    if(land){
      Land.want(box,'plain',null,()=>0);
      await until(()=>Land.ready(box,null),()=>'land cover unavailable');
    }
    // Skip the moving-camera half-resolution period before the first tick.
    for(result.frame=12;result.frame<=27;result.frame++){
      for(const fn of queue.splice(0))fn(performance.now());
      finish(gl);
      if(!queue.length)break;
    }
    result.frame=Math.min(result.frame,27);
    check($('volLegend').textContent.length>0,'volume draw did not finish');
    return cv;
  }
  function town(){
    const mesh=[],lamps=[];
    function face(a,b,c,d,n,col){
      for(const p of [a,b,c,a,c,d])mesh.push(...p,...n,...col);
    }
    for(const side of [-1,1])for(let i=0;i<4;i++){
      const x=side*14,y=12+22*i,h=6+2*(i%3);
      const corners=[[x-6,y-6,0],[x+6,y-6,0],[x+6,y+6,0],[x-6,y+6,0]];
      const top=corners.map(([x,y])=>[x,y,h]);
      const normals=[[0,-1,0],[1,0,0],[0,1,0],[-1,0,0]];
      for(let j=0;j<4;j++){
        const k=(j+1)%4;
        face(corners[j],corners[k],top[k],top[j],normals[j],[.62,.42,.29]);
      }
      face(...top,[0,0,1],[.25,.24,.23]);
      lamps.push(side*5,y,0.15,5,1,.67,.32,2);
    }
    Render.setBuildings(new Float32Array(mesh),[0,0]);
    Render.setLamps(new Float32Array(lamps),[0,0]);
    return [-1,1].map(side=>{
      const car=new CarPhys.Car('suv',()=>({h:0,n:[0,0,1],mu:1,crr:.01,rough:0,C:0,kpk:0,apk:0,name:'flat'}));
      car.p=[side*2,side>0?9:2,.8];
      return {kind:car.kind,color:side>0?[24,70,180]:[180,40,30],p:car.p,M:car.matrix,wheels:car.wheelPoses()};
    });
  }
  function fire(v){
    const q=new Uint8Array(64*64*24),glow=new Uint8Array(64*64);
    for(let k=0;k<24;k++)for(let y=0;y<64;y++)for(let x=0;x<64;x++){
      const r=((x-32-k*.5)/18)**2+((y-32)/5)**2;
      q[(k*64+y)*64+x]=220*Math.exp(-r-k/15);
      if(!k)glow[y*64+x]=255*Math.exp(-r);
    }
    window.Wild={burnMap:()=>({key:'fixture',cell:4,x0:0,y0:0,fk:5,t:100+result.frame/60,
      at(x,y,a,o){a[o]=Math.abs(x)<60 && Math.abs(y)<14?94+y/2:-1;a[o+1]=6;}})};
    v.wildGz=0;
    v.wild={wind:[4,1],L:1,snow:0,rate:1,seg:[[-60,0,60,0,6]],
      smoke:[{id:1,nx:64,ny:64,nz:24,x0:-128,y0:-128,dx:4,dz0:2,r:1.1,lo:.001,ext:1,k:25,t:100,got:10000,q,glow}]};
  }
  async function world(gl,v){
    result.threeLoaded=false;
    const T=await import('three');
    result.threeLoaded=true;
    // Supply the terrain worker's reply format locally. No terrain, imagery,
    // texture or OSM requests leave the frame. The module import stays live.
    window.Worker=class{
      postMessage({id,tx,ty,lod,tileSize:s}){
        const terrain={positions:new Float32Array([0,0,0,s,0,0,0,0,s,s,0,s]),
          normals:new Float32Array([0,1,0,0,1,0,0,1,0,0,1,0]),
          colors:new Float32Array([.12,.28,.08,.3,.34,.13,.24,.32,.1,.18,.29,.07]),
          uvs:new Float32Array([0,0,1,0,0,1,1,1]),indices:new Uint16Array([0,2,1,1,2,3])};
        this.onmessage({data:{id,tx,ty,lod,ok:true,H:new Float32Array(289*289),terrain,segs:new Float32Array()}});
      }
    };
    // Already-decoded stand-ins avoid racing the browser's image decoder.
    function tile(color){
      const cv=new OffscreenCanvas(4,4),ctx=cv.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,4,4);
      return cv;
    }
    const color=tile('#819155'),normal=tile('#8080ff');
    window.fetch=async url=>String(url).includes('polyhaven')?
      {blob:async()=>String(url).includes('nor_gl')?normal:color}:
      Response.json({tiles:['local'],searchid:'fixture',elements:[]});
    const bitmap=window.createImageBitmap.bind(window);
    window.createImageBitmap=async input=>input instanceof OffscreenCanvas?input:bitmap(input);
    window.CHASE_WORLD={gl,lat:35.33,lon:-97.62,workerUrl:'fixture'};
    await import('/static/js/chase/world/world.js');
    await pause(); // drain the module's texture and tile metadata microtasks
    const w=ChaseWorld;
    w.focus({x:0,y:2,z:0,heading:0,vx:0,vz:0});
    w.update();
    check(w.readyAt(0,0),'world terrain not ready');
    for(const x of [-12,12]){
      const b=new T.Mesh(new T.BoxGeometry(10,7,12),new T.MeshStandardMaterial({color:0xa05635}));
      b.position.set(x,3.5,-18);b.castShadow=true;w.scene.add(b);
    }
    const axis=([x,y,z])=>[x,z,-y];
    v.world=(width,height)=>{
      const textures=w.draw({w:width,h:height,eye:axis(v.eye),look:axis(v.target),up:axis(v.up),fov:v.fov,gfx:true});
      result.worldDrawn=!!(textures.color && textures.depth);
      return textures;
    };
  }
  // ---- the detailed world, through the game's own loading code (worldlink.js, world.js, tileworker.js) on the
  // invented map of standin.js.  Loading is stepped: the next frame only when every request of the last one is in,
  // and the tile worker's replies handed over in request order, so the world is built in the same order every time.
  function gate(){
    const g={busy:0,requests:0,failed:[]};
    const real=window.fetch.bind(window),bitmap=window.createImageBitmap.bind(window),Real=window.Worker;
    const counted=async p=>{g.busy++;try{return await p;}finally{g.busy--;}};
    window.fetch=(url,o)=>counted((async()=>{
      const u=String(url),outside=/^https?:/.test(u) && !u.startsWith(location.origin);
      const r=await real(outside?'/standin?u='+encodeURIComponent(u):url,o);
      if(outside){g.requests++;if(!r.ok)g.failed.push(r.status+' '+u);}
      return new Response(await r.arrayBuffer(),{status:r.status,headers:r.headers});
    })());
    window.createImageBitmap=(...a)=>counted(bitmap(...a));
    Object.defineProperty(window,'indexedDB',{value:undefined});          // no cache carried from scene to scene
    window.Worker=class{
      constructor(url){
        this.open=new Set();this.held=[];this.worker=new Real(url);
        this.worker.onerror=e=>errors.push('tile worker: '+e.message);
        this.worker.onmessage=({data:d})=>{
          if(d.type==='log'){warnings.push(d.msg);return;}
          this.held.push(d);
          if(d.type==='imagery'||d.type==='terrain' && !d.ok)this.open.delete(d.id);
          if(this.open.size)return;
          const order={terrain:0,buildings:1,imagery:2};
          for(const m of this.held.splice(0).sort((a,b)=>a.id-b.id||order[a.type]-order[b.type])){
            if(m.ok===false)g.failed.push(m.type+' '+m.tx+','+m.ty+' '+(m.error||''));
            this.onmessage({data:m});
          }
          g.busy--;
        };
      }
      postMessage(m){if(!this.open.size)g.busy++;this.open.add(m.id);this.worker.postMessage(m);}
    };
    g.quiet=async()=>{
      const start=wall();
      for(let calm=0;calm<3;){
        check(wall()-start<120000,'world requests never finished');
        await pause();calm=g.busy?0:calm+1;
      }
    };
    return g;
  }
  const places={   // eye and target: the world's x (east), z (south), height above its ground
    'world-town':{eye:[-118,7,11],target:[-20,-6,2]},
    'world-night':{eye:[-118,7,11],target:[-20,-6,2]},
    'world-country':{eye:[1432,235,38],target:[1330,-120,0]},
    'world-damage':{eye:[-62,-96,17],target:[-150,-160,0]}
  };
  async function detailed(packet){
    const cv=document.body.appendChild(document.createElement('canvas')),gl=await context(cv),g=gate(),place=places[scene];
    for(const name of ['carphys','carmesh','stars','cloudmotion','cloudtemporal','damage','render','priority','worldlink'])
      await load('chase/'+name);
    if(webgpu)await Render.prepare(cv,{temporal:'off'});
    check(Render.init(cv,{temporal:'off'}) && Render.mainReady(),'chase shaders unavailable');
    Render.setVolume(box,packet,0);
    // the test drive's map plane (a Lambert conformal about 35.33 N, 97.62 W), where the stand-in map lies
    const lat=35.33*Math.PI/180,n=Math.sin(lat),R=6371000,rho0=R*Math.cos(lat)/n;
    const proj={n,R,F:rho0/R*Math.tan(Math.PI/4+lat/2)**n,rho0,lon0:-97.62};
    await WorldLink.start(gl,proj,0,0);
    check(WorldLink.st.W && !WorldLink.st.err,'world did not load: '+WorldLink.st.err);
    result.threeLoaded=true;
    await g.quiet();                                                          // textures, tile list, mosaic ids
    const w=WorldLink.st.W;
    const at=(x,z)=>WorldLink.fromW(x,z);
    const focus=at(place.target[0],place.target[1]);
    const car={p:[focus[0],focus[1],Render.terrain(...focus)],yaw:0};
    const night=scene==='world-night';
    const v={up:[0,0,1],fov:1.1,scale:1,dynRes:false,frameBudget:1000/cfg.hz,gfx:true,
      sun:night?[.55,.82,-.08]:[-.45,-.55,.7],density:1,rain:0,detail:.7,relief:.6,haze:180,base:'plain',
      wet:0,contrast:1.3,stormTint:1,bounce:1,quality:1,blend:.3,trees:false,loadLevel:0,nestStep:2,
      tdust:0,debrisDt:0,vortices:[],camCut:{n:1,reason:'scene'},temporal:'off'};
    if(night)v.night={dayK:.25,expo:4.9,moonDir:[.5,.3,.81],moonK:.3,lampK:1};
    const aim=()=>{
      for(const key of ['eye','target']){
        const [x,z,h]=place[key],p=at(x,z),ground=WorldLink.ground(...p);
        v[key]=[p[0],p[1],(ground?ground.h:car.p[2])+h];
      }
    };
    let aimed=false,calm=0,steps=0;
    const done=t=>!t.loading && t.lod===t.want && t.groundMat && (t.ring>1 || t.img && t.propsGen && t.osmState==='done');
    while(calm<40){
      result.frame=++steps;
      check(steps<1500,'world still loading: '+[...w.tiles.values()].filter(t=>!done(t)).length+' tiles');
      WorldLink.update(car,Render.terrain);
      if(WorldLink.ready()){
        aim();aimed=true;
        const drawn=WorldLink.drawer(v,v.sun)(cfg.width,cfg.height);          // (culling goes by the camera)
        check(drawn.color && drawn.depth,'missing world textures');
      }
      await g.quiet();
      check(!g.failed.length,'stand-in request failed: '+g.failed.slice(0,3));
      calm=aimed && w.tiles.size>=289 && [...w.tiles.values()].every(done)?calm+1:0;
    }
    const tiles=[...w.tiles.values()];
    result.loadSteps=steps;
    result.loaded={requests:g.requests,tiles:tiles.length,
      buildings:tiles.reduce((a,t)=>a+(t.buildingInfo?.count||0),0),
      roads:tiles.filter(t=>t.roadMesh).length,water:tiles.filter(t=>t.waterMesh).length,
      structures:tiles.filter(t=>t.structMesh).length,trees:tiles.reduce((a,t)=>a+(t.trees?t.trees.length/8:0),0)};
    check(result.loaded.buildings && result.loaded.roads && result.loaded.water && result.loaded.trees,
      'world incomplete: '+JSON.stringify(result.loaded));
    result.frame=2000;                                                        // one clock for the pictures
    if(night){
      const data=[];
      for(const [x,z] of await (await real('/standin-lamps')).json()){
        const p=at(x,z),ground=WorldLink.ground(...p);
        data.push(p[0],p[1],(ground?ground.h:car.p[2])+.35,13,1,.68,.32,.32);
      }
      Render.setLamps(new Float32Array(data),[0,0]);
      v.heads=[[-62,3,1],[34,-3,-1],[-6,45,0]].map(([x,z,east])=>{
        const p=at(x,z),ground=WorldLink.ground(...p);
        return {p:[p[0],p[1],(ground?ground.h:car.p[2])+.8],d:east?[east,0,-.05]:[0,1,-.05],on:1};
      });
    }
    if(scene==='world-damage'){
      // the test drive answers /api/c/damage itself with "no run"; damage.js polls the harness's reply instead
      const drive=window.fetch;window.fetch=real;
      await Damage.poll(0,0);
      window.fetch=drive;
      check(Damage.state.fine.size && WorldLink.damage(0,0),'no damage: '+Damage.state.err);
      result.damageCells=Damage.state.fine.size;
    }
    const {camCut,...view}=v;
    Object.assign(settings,{view,world:true});
    WorldLink.wind({u:4,v:2,gust:1});
    for(let k=1;k<=8;k++){
      result.frame=2000+k;v.seed=k;
      WorldLink.update(car,Render.terrain);
      v.world=WorldLink.drawer(v,v.sun);
      const fr=Render.frame(v,[]);
      finish(gl);
      check(fr && fr.renderScale===1,'renderer unavailable or scaled');
    }
    await g.quiet();
    check(!warnings.some(s=>/chase bloom|detailed map|detail (textures|normals)|road (textures|normals)|tile failed|buildings failed|shader error/i.test(s)),
      'renderer fallback: '+warnings.join(', '));
    return cv;
  }
  const real=window.fetch.bind(window);
  async function chase(packet){
    const cv=document.body.appendChild(document.createElement('canvas')),gl=await context(cv);
    for(const name of ['carphys','carmesh','stars','cloudmotion','cloudtemporal','damage','render','priority'])
      await load('chase/'+name);
    const temporal=scene==='temporal-on'?'balanced':'off';
    if(webgpu)await Render.prepare(cv,{temporal});
    check(Render.init(cv,{temporal}) && Render.mainReady(),'chase shaders unavailable');
    Render.setVolume(box,packet,0);
    check(Render.head()?.testdrive,'no test drive volume');
    const tor=TDStorm.tornado(cfg.stormTime),x=tor.x*1000,y=tor.y*1000;
    const v={eye:[x+5000,y-8000,200],target:[x,y,2200],up:[0,0,1],fov:1.1,scale:1,dynRes:false,
      frameBudget:1000/cfg.hz,gfx:true,sun:[.5,.3,.81],density:1,rain:1,detail:.7,relief:.6,haze:180,base:'plain',
      wet:0,contrast:1.3,stormTint:1,bounce:1,quality:1,blend:.3,trees:false,loadLevel:0,nestStep:2,
      tdust:0,debrisDt:0,vortices:[],camCut:{n:1,reason:'scene'},temporal};
    const twister=scene==='tornado'||scene==='funnel';          // beside it in the rain, and from where the whole funnel shows
    const street=['town','night','bloom','world'].includes(scene);
    if(street){v.eye=[0,-10,3];v.target=[0,25,4];}
    const cars=street && scene!=='world'?town():[];
    if(scene==='night'||scene==='bloom'){
      v.sun=[.6,.8,.035];
      v.night={dayK:0,expo:8,moonDir:[.5,.3,.81],moonK:.3,lampK:1};
      if(scene==='night'){
        v.flash={I:2,p:[20,1600,600],amb:[.09,.1,.12]};
        v.bolts=[{pts:Array.from({length:17},(_,i)=>[70*Math.sin(2.7*i),1600,900*(1-i/16)]),I:1,w:2}];
      }else Render.setPowerFlashes([{x:3,y:8,z:4,I:1,col:[.5,.8,1],r:20}]);
    }
    if(scene==='rain'){
      v.wet=1;
      v.precip={n:15000,snow:0,hail:0,cube:24,minD:.4,wind:[12,6],camV:[0,0,0],col:[.55,.6,.66]};
    }
    if(twister){
      [v.eye,v.target]=scene==='funnel'?[[x+2600,y-3600,60],[x,y,800]]:[[x+420,y-420,12],[x,y,130]];v.tdust=1;v.debrisDt=1/60;
      v.vortices=[{id:tor.id,x,y,wind:tor.wind}];
    }
    if(scene==='fire'){
      await load('chase/flames');await load('chase/wildfx');
      v.eye=[0,-36,3];v.target=[0,0,6];fire(v);
    }
    if(scene==='world')await world(gl,v);
    const {wild,world:drawWorld,...view}=v;
    Object.assign(settings,{view,cars:cars.length,fire:!!wild,world:!!drawWorld});
    const frames=twister?36:scene==='fire'?18:8;
    for(let n=1;n<=frames;n++){
      result.frame=n;v.seed=n%64;
      if(twister){
        Damage.step(v.debrisDt,()=>[0,0,0],Render.terrain,[Math.round(v.eye[0]),Math.round(v.eye[1])],
          Render.debrisSources(v.vortices)||v.vortices,()=>({score:1.2,bld:.4,tree:.5,crop:.3}),Render.debrisWind);
        Render.setDebris(Damage.state.inst,Damage.state.n,Damage.state.origin);
      }
      if(wild)wild.t=100+n/60;
      const fr=Render.frame(v,cars);
      finish(gl);
      check(fr && fr.renderScale===1,'renderer unavailable or scaled');
      check(!!fr.temporal?.active===(temporal!=='off'),'unexpected temporal mode: '+fr.temporal?.reason);
    }
    if(scene==='world')check(result.worldDrawn,'missing world textures');
    if(twister){
      result.debris=Damage.state.n;result.dust=(await Render._dust()).max;
      check(result.debris && result.dust>0,'no visible dust field or debris instances');
    }
    if(wild)check(!WildFx.failed() && WildFx._smoke.cur && Flames.S.boxes.length,'flames or smoke unavailable');
    check(!warnings.some(w=>/chase bloom|detailed map|shader error/i.test(w)),'renderer fallback: '+warnings.join(', '));
    return cv;
  }
  try{
    check(devicePixelRatio===cfg.dpr,'unexpected DPR '+devicePixelRatio);
    result.browser=navigator.userAgent;
    await load('gpu/choice').catch(() => {});     // (builds from before WebGPU have none)
    for(const n of ['colors','volume','landscape','chase/testdrive-storm','chase/testdrive'])await load(n);
    const state=await (await fetch('/api/state')).json();
    check(state.testdrive,'test drive inactive');
    TestDrive.setSpeed(0);
    const response=await fetch('/api/volume?field=cloud&x0=-50&y0=-50&x1=50&y1=50');
    check(response.ok,'storm worker error '+response.status);
    const packet=await response.arrayBuffer();
    settings.packetHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',packet)),x=>x.toString(16).padStart(2,'0')).join('');
    const cv=await (['volume','landscape'].includes(scene)?mainView(packet):places[scene]?detailed(packet):chase(packet));
    check(cv.width===cfg.width && cv.height===cfg.height,'unexpected drawing buffer size');
    if(webgpu){cvGl(cv).flush();result.recipes=cvGl(cv).recipes;}
    result.image=cv.toDataURL('image/png').split(',')[1];
    await pause();
  }catch(e){result.reason=String(e.stack||e);}
  if(window.harvest)result.harvest=window.harvest;
  parent.postMessage(result,location.origin);
})();
