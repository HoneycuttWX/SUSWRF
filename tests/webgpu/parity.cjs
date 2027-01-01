'use strict';
// Node 22.2+ (built-in CRC32). Capture exits 2 for incomplete coverage.
// Compare exits 1 for any difference, 2 for inconclusive input, 0 for exact equality.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const z = require('node:zlib');
const {spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const standin = require('./standin.js');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const three = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
const scenes = ['clear','storm','tornado','funnel','night','rain','fire','town','temporal-on','temporal-off','bloom','world','volume','landscape',
  'world-town','world-night','world-country','world-damage'];
const settings = {width:640,height:360,dpr:1,hz:60,seed:1,dynRes:false,stormTime:700};
const write = (dir,name,obj) => fs.writeFileSync(path.join(dir,name),JSON.stringify(obj,null,2)+'\n');
const read = (dir,name) => JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
const mkdir = dir => fs.mkdirSync(dir,{recursive:true});
const u32 = n => {const b=Buffer.alloc(4); b.writeUInt32BE(n); return b;};
const signature = Buffer.from('89504e470d0a1a0a','hex');
function chunk(name,data=Buffer.alloc(0)){
  const body=Buffer.concat([Buffer.from(name),data]);
  return Buffer.concat([u32(data.length),body,u32(z.crc32(body))]);
}
function png({width,height,pixels}){
  const stride=width*4, rows=Buffer.alloc((stride+1)*height);
  for(let y=0;y<height;y++) pixels.copy(rows,y*(stride+1)+1,y*stride,(y+1)*stride);
  return Buffer.concat([signature,chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',z.deflateSync(rows)),chunk('IEND')]);
}
// 8-bit non-interlaced RGB/RGBA. Accept re-filtered PNGs too.
function decode(buf){
  assert(buf.subarray(0,8).equals(signature),'invalid PNG');
  let width,height,c,end=false;
  const data=[];
  for(let i=8;i<buf.length;){
    const j=i+8+buf.readUInt32BE(i), type=buf.toString('ascii',i+4,i+8), b=buf.subarray(i+8,j);
    assert.equal(z.crc32(buf.subarray(i+4,j)),buf.readUInt32BE(j),'PNG checksum');
    if(type==='IHDR'){
      width=b.readUInt32BE(); height=b.readUInt32BE(4); c=b[9]===6?4:3;
      assert(width && height && width*height<=16777216 && b[8]===8 && [2,6].includes(b[9]) && !b[10] && !b[11] && !b[12],'unsupported PNG');
    }else if(type==='IDAT') data.push(b);
    else if(type==='IEND'){end=true;break;}
    i=j+4;
  }
  assert(end && c,'incomplete PNG');
  const stride=width*c, size=(stride+1)*height, raw=z.inflateSync(Buffer.concat(data),{maxOutputLength:size});
  assert.equal(raw.length,size);
  const pixels=Buffer.alloc(width*height*4,255);
  let pos=0;
  for(let y=0;y<height;y++){
    const filter=raw[pos++];
    assert(filter<=4,'PNG filter');
    for(let x=0;x<stride;x++){
      const i=(y*width+Math.floor(x/c))*4+x%c;
      const a=x>=c?pixels[i-4]:0,b=y?pixels[i-4*width]:0,d=y&&x>=c?pixels[i-4*width-4]:0;
      const pa=Math.abs(b-d),pb=Math.abs(a-d),pc=Math.abs(a+b-2*d);
      const pred=pa<=pb&&pa<=pc?a:pb<=pc?b:d;
      pixels[i]=raw[pos++]+(filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:pred);
    }
  }
  return {width,height,pixels};
}
function validate({pixels,width,height},s){
  assert(width===s.width && height===s.height && pixels.length===width*height*4,'wrong size');
  let first,distinct=false;
  for(let i=0;i<pixels.length;i+=4) if(pixels[i+3]){
    const v=pixels.readUInt32BE(i);
    first??=v;
    if(v!==first){distinct=true;break;}
  }
  assert(distinct,'blank capture');
}
function diff(a,b,out,name){
  const {width,height,pixels:p}=a,q=b.pixels,pixels=Buffer.alloc(p.length);
  let max=0,sum=0,count=0;
  for(let i=0;i<p.length;i+=4){
    let peak=0;
    for(let j=i;j<i+4;j++){
      const e=Math.abs(p[j]-q[j]);
      sum+=e; peak=Math.max(peak,e);
    }
    if(peak) count++;
    max=Math.max(max,peak);
    // Opaque heat map. Make even an alpha-only or one-code change visible.
    pixels[i]=peak?Math.min(255,64+peak*4):0;
    pixels[i+1]=peak; pixels[i+3]=255;
  }
  const file=name+'.diff.png';
  fs.writeFileSync(path.join(out,file),png({width,height,pixels}));
  return {maxChannelError:max,meanError:sum/p.length,differingPixels:count,share:count/(width*height),diff:file};
}
function compare(a,b,out,quiet=false){
  const inputs=[a,b].map(dir=>{
    try{return {...read(dir,'capture.json'),dir};}
    catch(e){return {dir,requested:[],scenes:[],uncovered:[],error:e.message};}
  });
  const names=new Set(inputs.flatMap(m=>[...m.requested,...m.scenes.map(s=>s.scene),...m.uncovered.map(s=>s.scene)]));
  mkdir(out);
  const report={hashes:inputs.map(m=>m.webHash),channels:'RGBA8',scenes:[]};
  if(!names.size){
    report.status='INCONCLUSIVE';
    report.reason=inputs.map(m=>m.error||'empty manifest').join('\n');
    write(out,'report.json',report);
    if(!quiet)console.error(report.status,report.reason);
    return 2;
  }
  let code=0;
  for(const scene of names){
    const row={scene};
    try{
      assert(/^[a-z0-9-]+$/.test(scene),'invalid scene name');
      const problems=[];
      const pair=inputs.map((m,i)=>{
        const s=m.scenes.find(x=>x.scene===scene),skip=m.uncovered.find(x=>x.scene===scene);
        const reason=m.error||skip?.reason||s?.reason||s?.errors?.join(', ');
        if(!s || (reason && !fs.existsSync(path.join(m.dir,scene+'.png'))))
          throw Error('AB'[i]+': '+(reason||'missing scene'));
        if(reason)problems.push('AB'[i]+': '+reason);
        const image=decode(fs.readFileSync(path.join(m.dir,scene+'.png')));
        try{validate(image,s.settings);}catch(e){problems.push('AB'[i]+': '+e.message);}
        return {s,image};
      });
      const [x,y]=pair;
      assert(x.image.width===y.image.width && x.image.height===y.image.height,'image size mismatch');
      Object.assign(row,diff(x.image,y.image,out,scene));
      if(problems.length)throw Error(problems.join(', '));
      assert.equal(x.s.frame,y.s.frame,'frame mismatch');
      assert.deepEqual(x.s.settings,y.s.settings,'settings mismatch');
      row.status=row.maxChannelError?'DIFFERENT':'IDENTICAL';
      if(row.maxChannelError) code=Math.max(code,1);
    }catch(e){row.status='INCONCLUSIVE';row.reason=e.message;code=2;}
    report.scenes.push(row);
    if(!quiet) console.log(JSON.stringify(row));
  }
  write(out,'report.json',report);
  return code;
}
function selftest(){
  const root=fs.mkdtempSync(path.join(__dirname,'selftest-'));
  try{
    const [a,b,out]=['a','b','out'].map(d=>path.join(root,d));
    const m={requested:['test'],scenes:[{scene:'test',frame:1,settings:{width:2,height:2},errors:[]}],uncovered:[]};
    const pixels=Buffer.from('112233ff445566ff778899ffaabbccff','hex');
    const put=dir=>fs.writeFileSync(path.join(dir,'test.png'),png({width:2,height:2,pixels}));
    for(const dir of [a,b]){mkdir(dir);put(dir);write(dir,'capture.json',m);}
    const run=code=>{assert.equal(compare(a,b,out,true),code);return read(out,'report.json').scenes[0];};
    assert.equal(run(0).share,0);
    pixels[4]++;put(b);
    const fault=run(1);
    assert.deepEqual([fault.maxChannelError,fault.meanError,fault.share],[1,1/16,1/4]);
    assert(decode(fs.readFileSync(path.join(out,fault.diff))).pixels[4]);
    write(b,'capture.json',{...m,requested:[],scenes:[]});
    assert.match(run(2).reason,/missing scene/);
    write(b,'capture.json',m);pixels.fill(255);put(b);
    assert.match(run(2).reason,/blank/);
    m.scenes[0].errors.push('shader failed');write(a,'capture.json',m);
    assert.match(run(2).reason,/shader failed/);
    console.log('PASS: exact control, planted pixel, missing scene, blank capture, console error');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}

function snapshot(root){
  const hash=crypto.createHash('sha256'),files=new Map();
  function walk(rel){
    for(const name of fs.readdirSync(path.join(root,rel)).sort()){
      const key=rel+name,file=path.join(root,key),st=fs.lstatSync(file);
      if(st.isDirectory()){walk(key+'/');continue;}
      assert(st.isFile(),'not a regular file: '+key);
      const data=fs.readFileSync(file);
      hash.update(JSON.stringify([key,data.length])).update(data);
      files.set('/static/'+key,data);
    }
  }
  walk('');
  assert(files.has('/static/js/chase/render.js'),'expected --web to point to the web directory');
  return {files,webHash:'sha256:'+hash.digest('hex')};
}
// The page and the scene script ask for a context each: one layer context for both.
const ONE="import {create as make} from '/static/js/gpu/gl2.real.js';let one;export const create=(...a)=>one??=make(...a);";
// Fresh JS realm and GL state per scene. Wall time only limits stalls.
async function driver(names,settings,gpu){
  for(const scene of names){
    const iframe=document.createElement('iframe');
    iframe.width=settings.width;iframe.height=settings.height;
    const result=await new Promise(resolve=>{
      const timer=setTimeout(()=>resolve({settings,errors:[],frame:null,reason:'scene timed out'}),scene.startsWith('world-')?480000:180000);
      window.onmessage=e=>{
        if(e.source!==iframe.contentWindow)return;
        clearTimeout(timer);resolve(e.data);
      };
      iframe.src='/scene?name='+scene+'&td='+settings.stormTime+(['clear','fire'].includes(scene)?'&scene=fire':'')+(gpu?'&gpu='+gpu:'');
      document.body.append(iframe);
    });
    iframe.remove();
    await fetch('/result/'+scene,{method:'POST',body:JSON.stringify(result)});
  }
}
// inject: a script to run in each scene's page before the game's.
async function capture(web,out,requested,inject,gpu=""){
  assert(requested.every(x=>scenes.includes(x)) && new Set(requested).size===requested.length,'choose unique scenes from '+scenes);
  const {files,webHash}=snapshot(web);
  const script=fs.readFileSync(path.join(__dirname,'scene.js'));
  const manifest={webHash,requested,three:{url:three,loaded:null},scenes:[],uncovered:[]};
  const profile=fs.mkdtempSync(path.join(__dirname,'edge-'));
  let child,timeout,done,fail,received=0;
  const made=new Map();     // stand-in replies, by address and body
  const completion=new Promise((ok,no)=>{done=ok;fail=no;});
  const server=http.createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1'),p=decodeURIComponent(url.pathname);
      res.setHeader('Cache-Control','no-store');
      function send(type,body){res.setHeader('Content-Type',type);res.end(body);}
      const html=body=>send('text/html; charset=utf-8','<!doctype html><meta charset=utf-8><body style="margin:0">'+body);
      if(p==='/') return html('<script>('+driver+')('+JSON.stringify(requested)+','+JSON.stringify(settings)+','+JSON.stringify(gpu)+')</script>');
      if(p==='/scene') return html((inject?'<script>'+inject+'</script>':'')+'<script type="importmap">'+JSON.stringify({imports:{three}})+'</script><script>window.cfg='+JSON.stringify(settings)+'</script><script src="/scene.js"></script>');
      if(p==='/scene.js')return send('text/javascript',script);
      if(p==='/api/state'||p==='/api/c/testdrive')return send('application/json',p==='/api/state'?'{"status":"none"}':'null');
      if(p==='/favicon.ico'){res.writeHead(204);return res.end();}
      // the detailed world's scenes: invented map data in place of the outside services (standin.js)
      if(p==='/standin'){
        const chunks=[];
        for await(const part of req) chunks.push(part);
        const body=Buffer.concat(chunks).toString(),key=url.searchParams.get('u')+' '+body;
        let reply=made.get(key);
        if(!reply){
          const a=standin.answer(url.searchParams.get('u'),body);
          if(!a){console.log('no stand-in for',url.searchParams.get('u'));res.writeHead(404);return res.end();}
          reply=a.json?['application/json',JSON.stringify(a.json)]:a.bytes?['application/x-protobuf',a.bytes]:['image/png',png(a.image)];
          made.set(key,reply);
        }
        return send(...reply);
      }
      if(p==='/standin-lamps')return send('application/json',JSON.stringify(standin.lamps));
      if(p==='/api/c/damage')return send('application/json',JSON.stringify(standin.damage()));
      if(p==='/static/js/chase/world/tileworker.js' && files.has(p))
        return send('text/javascript',Buffer.concat([Buffer.from(standin.workerPrelude),files.get(p)]));
      if(gpu && p==='/static/js/gpu/gl2.js')return send('text/javascript',ONE);
      if(p==='/static/js/gpu/gl2.real.js')return send('text/javascript',files.get('/static/js/gpu/gl2.js'));
      if(files.has(p))return send(p.endsWith('.wasm')?'application/wasm':p.endsWith('.js')?'text/javascript':p.endsWith('.html')?'text/html':'application/octet-stream',files.get(p));
      if(req.method==='POST' && p==='/result/'+requested[received] && req.headers.origin==='http://127.0.0.1:'+server.address().port){
        const chunks=[];
        for await(const part of req) chunks.push(part);
        const {image,...s}=JSON.parse(Buffer.concat(chunks));
        s.scene=requested[received++];
        if(s.scene==='world')manifest.three.loaded=s.threeLoaded??null;
        try{
          if(s.reason)throw Error(s.reason);
          const buffer=Buffer.from(image,'base64');
          validate(decode(buffer),settings);
          fs.writeFileSync(path.join(out,s.scene+'.png'),buffer);
          if(s.errors.length)throw Error(s.errors.join(', '));
        }catch(e){s.reason=e.message;manifest.uncovered.push({scene:s.scene,reason:s.reason});}
        manifest.scenes.push(s);
        write(out,'capture.json',manifest);
        console.log(s.scene,s.reason||'captured');
        res.end();
        if(received===requested.length) done();
        else arm();
        return;
      }
      res.writeHead(404);res.end();
    }catch(e){res.destroy();fail(e);}
  });
  function arm(){clearTimeout(timeout);timeout=setTimeout(()=>fail(Error('Edge stalled at '+requested[received])),requested[received]?.startsWith('world-')?540000:210000);}
  try{
    await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok);});
    child=spawn(edge,['--headless','--edge-skip-compat-layer-relaunch','--no-first-run','--no-default-browser-check',
      '--disable-extensions','--disable-sync','--disable-component-update','--disable-background-networking',
      '--force-device-scale-factor=1',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE cdn.jsdelivr.net',   // three.js only'--window-size=800,600','--user-data-dir='+profile,
      'http://127.0.0.1:'+server.address().port+'/'],{windowsHide:true,stdio:['ignore','ignore','inherit']});
    child.on('error',fail);
    child.on('exit',(code,signal)=>fail(Error('Edge exited before completion: '+(code??signal))));
    arm();await completion;
    return manifest.uncovered.length?2:0;
  }finally{
    clearTimeout(timeout);server.close();server.closeAllConnections();
    if(child?.pid && child.exitCode===null && !child.signalCode){
      await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
    }
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
async function main([cmd,...args]){
  if(cmd==='selftest' && !args.length){selftest();return 0;}
  const options={};
  for(let i=0;i<args.length;i+=2){
    const key=args[i];
    assert((cmd==='capture'?['--web','--out','--scenes','--gpu']:['--a','--b','--out']).includes(key) && args[i+1] && !options[key],'invalid option '+key);
    options[key]=args[i+1];
  }
  const dir=k=>path.resolve(options['--'+k]);
  if(cmd==='compare')return compare(dir('a'),dir('b'),dir('out'));
  if(cmd==='capture'){
    const out=dir('out');
    assert(!fs.existsSync(out)||!fs.readdirSync(out).length,'use an empty capture directory');
    mkdir(out);
    return capture(dir('web'),out,options['--scenes']?.split(',')||scenes,undefined,options['--gpu']||'');
  }
  throw Error('capture --web DIR --out DIR [--scenes a,b] | compare --a DIR --b DIR --out DIR | selftest');
}
module.exports={capture};
if(require.main===module)main(process.argv.slice(2)).then(code=>process.exitCode=code).catch(e=>{console.error(e.message);process.exitCode=2;});
