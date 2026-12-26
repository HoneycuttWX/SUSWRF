const assert=require("node:assert"),fs=require("node:fs"), vm=require("node:vm");
const host='127.0.0.1:'+process.argv[2],base='http://'+host;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const post=(path,body)=>fetch(base+'/api/c/'+path,{method:'POST',headers:{Connection:'close'},body:JSON.stringify(body)}).then(r=>r.json());
 await post('host',{on:true});
 const join=await post('join',{name:'driver'});
 let sent=0,received=0;
 class Slow {
  constructor(url){
   this.ws=new WebSocket(url,{headers:{Origin:base}});
   this.ws.onmessage=e=>setTimeout(()=>{received++;this.onmessage(e)},2000);
   this.ws.onopen=()=>this.onopen();
   this.ws.onclose=()=>this.onclose();
   this.ws.onerror=e=>console.log(e.message);
  }
  send(s){sent++;this.ws.send(s)}
  close(){this.ws.close()}
  get readyState(){return this.ws.readyState}
  get bufferedAmount(){return this.ws.bufferedAmount}
 }
 const window={addEventListener(){}};
 vm.runInNewContext(fs.readFileSync('web/js/chase/net.js','utf8'),{window,console,performance,location:{host,protocol:'http:',hostname:'remote'},WebSocket:Slow,fetch:(u,o)=>fetch(base+u,o),setTimeout,clearTimeout});
 const n=window.Net;
 Object.assign(n.st,{token:join.token,id:join.id,joined:true});
 const car={p:[0,0,1],v:[10,0,0],q:[0,0,0,1],wheels:Array(4).fill({steer:0,spin:0,L:.5}),in:{brk:0},gear:1};
 const timer=setInterval(()=>{car.p[0]++;n.tick(car,{name:'driver',kind:'suv',color:[125,80,45]})},50);
 await pause(1900);console.log('before first WS reply',sent,received,n.st.transport,n.st.err);
 assert(sent>=25 && !received);
 await pause(1300);clearInterval(timer);
 console.log('sent',sent,'received',received,'tier',n.st.tier,'rtt',n.st.rtt,n.st.err);
 assert(n.st.tier===2 && received>10 && n.st.transport==='WS');
 const cars=await fetch(base+'/api/c/players',{headers:{Connection:'close'}}).then(r=>r.json());
 assert(cars.players[0].x>42);
 process.exit(0)
})().catch(e=>{console.error(e);process.exit(1)});
