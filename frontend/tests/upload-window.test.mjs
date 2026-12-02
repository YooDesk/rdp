import assert from 'node:assert/strict';
import test from 'node:test';
import {RemoteHTTP} from '../packages/transport/http.js';
import {UploadWindow,uploadWindow} from '../packages/transport/upload-window.js';

const tick=()=>new Promise(setImmediate);
const context={origin:'https://example.test',pathPrefix:'/product/webclient/',
  sessionID:'session',generation:'1',capability:'files',targetID:'target'};
const body=(size=512*1024)=>new Blob([new Uint8Array(size).fill(7)],{type:'application/octet-stream'});

function fixture(){
  const streams=[],receipts=[];
  const mux={autoConsume:false,acknowledgedUploads:true,
    openStream(){
      const stream={writes:[],resetCount:0,responded:false,
        writeAsync(bytes){this.writes.push(bytes.slice());return Promise.resolve();},
        consume(){},reset(){this.resetCount++;this.onTerminate?.();},
        closeWrite(){if(!this.responded)queueMicrotask(()=>this.respond());},
        respond(status=200,body=''){
          if(this.responded)return;this.responded=true;
          const bytes=new TextEncoder().encode(body);
          this.onData(new TextEncoder().encode(`HTTP/1.1 ${status} Result\r\nContent-Length: ${bytes.length}\r\n\r\n${body}`));
        }};
      streams.push(stream);return stream;
    },
    ping({signal}){
      return new Promise((resolve,reject)=>{
        const receipt={active:true,resolve:()=>finish(),reject:error=>finish(error,true)};
        const abort=()=>finish(signal.reason,true);
        function finish(error,failed=false){
          if(!receipt.active)return;receipt.active=false;signal.removeEventListener('abort',abort);
          if(failed)reject(error);else resolve(1);
        }
        receipts.push(receipt);signal.addEventListener('abort',abort,{once:true});
        if(signal.aborted)abort();
      });
    }};
  return {mux,streams,receipts,http:new RemoteHTTP(mux,context),
    release(){for(const receipt of receipts)if(receipt.active)receipt.resolve();}};
}
const payloadBytes=streams=>streams.flatMap(s=>s.writes)
  .filter(bytes=>bytes.length===16384&&bytes[0]===7).reduce((sum,b)=>sum+b.length,0);
async function until(predicate){for(let i=0;i<30&&!predicate();i++)await tick();assert(predicate());}

test('a bulk receipt barrier bounds writes without blocking a small control request',{timeout:3000},async()=>{
  const f=fixture(),controller=new AbortController();
  const upload=f.http.request('/product/webclient/upload',{method:'POST',body:body(),signal:controller.signal});
  const checked=assert.rejects(upload,{name:'AbortError'});
  try{
    await until(()=>payloadBytes(f.streams)===245760);assert.equal(payloadBytes(f.streams),245760);
    const control=await f.http.request('/product/webclient/input',{method:'POST',body:'{}',headers:{'content-type':'application/json'}});
    assert.equal(control.status,200);assert.equal(payloadBytes(f.streams),245760);
  }finally{controller.abort();await checked;await tick();}
  assert(f.receipts.every(r=>!r.active));assert.equal(f.streams[0].resetCount,1);
});

test('small binary bodies bypass a stalled bulk queue',{timeout:3000},async()=>{
  const f=fixture(),controller=new AbortController();
  const upload=f.http.request('/product/webclient/upload',{method:'POST',body:body(),signal:controller.signal});
  const checked=assert.rejects(upload,{name:'AbortError'});
  try{
    await until(()=>payloadBytes(f.streams)===245760);
    const control=await f.http.request('/product/webclient/small',{method:'POST',body:new Blob(['tiny'],{type:'application/octet-stream'})});
    assert.equal(control.status,200);assert.equal(f.receipts.length,3);
  }finally{controller.abort();await checked;await tick();}
});

test('releasing peer receipts preserves the complete chunked upload',{timeout:3000},async()=>{
  const f=fixture();
  const upload=f.http.request('/product/webclient/upload',{method:'POST',body:body(128*1024)});
  let done=false;void upload.then(()=>{done=true;});
  await until(()=>{f.release();return done;});
  assert.equal((await upload).status,200);assert.equal(payloadBytes(f.streams),128*1024);
  assert.equal(f.streams[0].resetCount,0);assert(f.receipts.every(r=>!r.active));
});

test('separate HTTP wrappers share the same mux bulk credit',{timeout:3000},async()=>{
  const f=fixture(),other=new RemoteHTTP(f.mux,context),a=new AbortController(),b=new AbortController();
  const pending=Promise.allSettled([
    f.http.request('/product/webclient/a',{method:'POST',body:body(),signal:a.signal}),
    other.request('/product/webclient/b',{method:'POST',body:body(),signal:b.signal})]);
  try{
    await until(()=>payloadBytes(f.streams)===245760);assert.equal(payloadBytes(f.streams),245760);
    assert.equal(uploadWindow(f.mux),uploadWindow(f.mux));
  }finally{a.abort();b.abort();await pending;await tick();}
  assert(f.receipts.every(r=>!r.active));
});

test('a final early response stops bulk writes while retaining its HTTP status',{timeout:3000},async()=>{
  const f=fixture();
  const response=f.http.request('/product/webclient/upload',{method:'POST',body:body()});
  await until(()=>payloadBytes(f.streams)===245760);f.streams[0].respond(403,'{"error":"denied"}');
  const denied=await response;assert.equal(denied.status,403);await tick();
  assert.deepEqual(await denied.json(),{error:'denied'});
  assert.equal(payloadBytes(f.streams),245760);assert(f.receipts.every(r=>!r.active));
  assert.equal(f.streams[0].resetCount,0);
});

test('a later receipt releases only its preceding bytes, even with out-of-order replies',async()=>{
  const pending=[];
  const window=new UploadWindow({ping:()=>new Promise(resolve=>pending.push(resolve))});
  const signal=new AbortController().signal;
  for(let i=0;i<3;i++)await window.write(async()=>{},65536,signal);
  assert.equal(window.bytes,196608);assert.equal(pending.length,3);
  pending[1]();await tick();assert.equal(window.bytes,65536);
  pending[0]();await tick();assert.equal(window.bytes,65536);
  pending[2]();await tick();assert.equal(window.bytes,0);
});

test('unknown partial delivery is not refunded and a new owner can recover',async()=>{
  const pending=[];const window=new UploadWindow({ping:()=>new Promise(resolve=>pending.push(resolve))});
  const a=new AbortController(),b=new AbortController();
  await assert.rejects(window.write(async()=>{throw Error('partial');},65536,a.signal),/partial/);
  assert.equal(window.bytes,65536);
  await window.write(async()=>{},65536,b.signal);
  assert.equal(window.bytes,131072);pending[0]();await tick();assert.equal(window.bytes,0);
});

test('the mux has bounded shared debt and cancellation cannot refund it',{timeout:3000},async()=>{
  const f=fixture(),window=uploadWindow(f.mux),a=new AbortController(),b=new AbortController();
  for(let i=0;i<4;i++)await window.write(async()=>{},65536,a.signal);
  let sent=false;const blocked=window.write(async()=>{sent=true;},1,b.signal);
  await tick();assert.equal(sent,false);assert.equal(window.bytes,262144);
  assert.equal(f.receipts.length,4);a.abort();await tick();
  assert.equal(sent,false);assert.equal(window.bytes,262144);
  assert.equal(f.receipts.filter(r=>r.active).length,1);
  f.release();await blocked;assert.equal(sent,true);assert.equal(window.bytes,1);
  const finished=window.finish(b.signal);await tick();f.release();await finished;
  assert.equal(window.bytes,0);assert.equal(window.receipts.size,0);
});

test('a cancelled queued writer promptly leaves unrelated receipts intact',{timeout:3000},async()=>{
  const f=fixture(),window=uploadWindow(f.mux),a=new AbortController(),b=new AbortController();
  for(let i=0;i<4;i++)await window.write(async()=>{},65536,a.signal);
  let sent=false;const queued=window.write(async()=>{sent=true;},1,b.signal);
  const checked=assert.rejects(queued,{name:'AbortError'});b.abort();
  await checked;assert.equal(sent,false);assert(!a.signal.aborted);
  assert.equal(f.receipts.filter(r=>r.active).length,4);f.release();
});

test('receipt failure reaches its owner but does not poison another upload',async()=>{
  const cause=new Error('yamux ping timeout');let broken=true;
  const window=new UploadWindow({ping:async()=>{if(broken)throw cause;}});
  const a=new AbortController(),b=new AbortController();
  await window.write(async()=>{},65536,a.signal);await tick();
  await assert.rejects(window.finish(a.signal),error=>
    error.message==='Upload connection stopped responding'&&error.cause===cause);
  assert.equal(window.bytes,65536);broken=false;
  await window.write(async()=>{},65536,b.signal);await window.finish(b.signal);
  assert.equal(window.bytes,0);
});
