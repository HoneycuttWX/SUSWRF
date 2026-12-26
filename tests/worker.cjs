const vm=require('vm'),fs=require('fs'),assert=require('node:assert/strict');
const header={nx:2,ny:2,nz:1,channels:2,ground:true,ztop:100};
const h=new TextEncoder().encode(JSON.stringify(header));
const buf=new ArrayBuffer(4+h.length+8+8);
new DataView(buf).setUint32(0,h.length,true);new Uint8Array(buf,4).set(h);
new Uint8Array(buf,4+h.length+8).set(new Uint8Array(Uint16Array.from([10,20,30,40]).buffer));
const self={postMessage:packet=>{self.result=packet}};
vm.runInNewContext(fs.readFileSync('web/js/chase/weatherworker.js','utf8'),{self,AbortSignal,TextDecoder,fetch:async()=>new Response(buf)});
(async()=>{
 await self.onmessage({data:{id:1,path:'local',headers:{}}});
 const d=self.result.packet;
 assert.equal(d.ground[2],30);assert(Math.abs(d.heights[1]-.2)<1e-6);
 console.log('worker decoded heights and data');
})();
