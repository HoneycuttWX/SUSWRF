'use strict';
// Fetch, decompress via the browser, and unpack the volume outside the UI thread.
self.onmessage = async ({data:{id,path,headers}}) => {
  try {
    const r = await fetch(path,{headers,priority:'low',signal:AbortSignal.timeout(45000)});
    if (!r.ok) throw Error('Sky HTTP '+r.status);
    if (r.status===204) return self.postMessage({id,status:204});
    const buf = await r.arrayBuffer();
    const len = new DataView(buf).getUint32(0,true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,len)));
    const data = new Uint8Array(buf,4+len);
    let ground=null, heights=null;
    const transfer=[buf];
    if (header.ground) {
      const n=header.nx*header.ny, off=data.byteOffset+n*header.nz*header.channels;
      ground=new Uint16Array(buf.slice(off,off+2*n));
      heights=Float32Array.from(ground,v=>v/header.ztop);
      transfer.push(ground.buffer,heights.buffer);
    }
    self.postMessage({id,status:r.status,time:r.headers.get('X-Model-Time'),timing:r.headers.get('Server-Timing'),packet:{header,data,ground,heights}},transfer);
  } catch (e) { self.postMessage({id,error:e.message}); }
};
