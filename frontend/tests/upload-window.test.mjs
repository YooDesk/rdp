import assert from 'node:assert/strict';
import test from 'node:test';
import {RemoteHTTP} from '../packages/transport/http.js';
import {UploadWindow,uploadWindow} from '../packages/transport/upload-window.js';

const tick=()=>new Promise(setImmediate);
const context={origin:'https://example.test',pathPrefix:'/product/webclient/',
  sessionID:'session',generation:'1',capability:'files',targetID:'target'};
const body=()=>new Blob([new Uint8Array(128*1024).fill(7)],{type:'application/octet-stream'});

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
    await until(()=>f.receipts.some(r=>r.active));assert.equal(payloadBytes(f.streams),65536);
    const control=await f.http.request('/product/webclient/input',{method:'POST',body:'{}',headers:{'content-type':'application/json'}});
    assert.equal(control.status,200);assert.equal(payloadBytes(f.streams),65536);
  }finally{controller.abort();await checked;await tick();}
  assert(f.receipts.every(r=>!r.active));assert.equal(f.streams[0].resetCount,1);
});

test('small binary bodies bypass a stalled bulk queue',{timeout:3000},async()=>{
  const f=fixture(),controller=new AbortController();
  const upload=f.http.request('/product/webclient/upload',{method:'POST',body:body(),signal:controller.signal});
  const checked=assert.rejects(upload,{name:'AbortError'});
  try{
    await until(()=>f.receipts.some(r=>r.active));
    const control=await f.http.request('/product/webclient/small',{method:'POST',body:new Blob(['tiny'],{type:'application/octet-stream'})});
    assert.equal(control.status,200);assert.equal(f.receipts.length,1);
  }finally{controller.abort();await checked;await tick();}
});

test('releasing peer receipts preserves the complete chunked upload',{timeout:3000},async()=>{
  const f=fixture();
  const upload=f.http.request('/product/webclient/upload',{method:'POST',body:body()});
  await until(()=>f.receipts.some(r=>r.active));f.release();
  await until(()=>f.receipts.filter(r=>r.active).length===1);f.release();
  assert.equal((await upload).status,200);assert.equal(payloadBytes(f.streams),128*1024);
  assert.equal(f.streams[0].resetCount,0);assert(f.receipts.every(r=>!r.active));
});

test('separate HTTP wrappers share the same mux bulk credit',{timeout:3000},async()=>{
  const f=fixture(),other=new RemoteHTTP(f.mux,context),a=new AbortController(),b=new AbortController();
  const pending=Promise.allSettled([
    f.http.request('/product/webclient/a',{method:'POST',body:body(),signal:a.signal}),
    other.request('/product/webclient/b',{method:'POST',body:body(),signal:b.signal})]);
  try{
    await until(()=>f.receipts.some(r=>r.active));assert.equal(payloadBytes(f.streams),65536);
    assert.equal(uploadWindow(f.mux),uploadWindow(f.mux));
  }finally{a.abort();b.abort();await pending;await tick();}
  assert(f.receipts.every(r=>!r.active));
});

test('a final early response stops bulk writes while retaining its HTTP status',{timeout:3000},async()=>{
  const f=fixture();
  const response=f.http.request('/product/webclient/upload',{method:'POST',body:body()});
  await until(()=>f.receipts.some(r=>r.active));f.streams[0].respond(403,'{"error":"denied"}');
  const denied=await response;assert.equal(denied.status,403);await tick();
  assert.deepEqual(await denied.json(),{error:'denied'});
  assert.equal(payloadBytes(f.streams),65536);assert(f.receipts.every(r=>!r.active));
  assert.equal(f.streams[0].resetCount,0);
});

test('a failed partial send keeps conservative debt until a fresh receipt',{timeout:3000},async()=>{
  let acknowledge;const mux={ping:()=>new Promise(resolve=>{acknowledge=resolve;})};
  const window=new UploadWindow(mux),signal=new AbortController().signal;
  await assert.rejects(window.write(async()=>{throw Error('partial');},65536,signal),/partial/);
  let sent=false;const next=window.write(async()=>{sent=true;},1,signal);
  await until(()=>!!acknowledge);assert.equal(sent,false);acknowledge();await next;
  assert.equal(sent,true);assert.equal(window.bytes,1);
});

test('cancelling a queued writer does not send after another receipt completes',{timeout:3000},async()=>{
  let acknowledge;const window=new UploadWindow({ping:()=>new Promise(resolve=>{acknowledge=resolve;})});
  const a=new AbortController(),b=new AbortController();
  const first=window.write(async()=>{},65536,a.signal);let sent=false;
  const second=window.write(async()=>{sent=true;},1,b.signal);
  const checked=assert.rejects(second,{name:'AbortError'});b.abort();
  await until(()=>!!acknowledge);acknowledge();await first;await checked;assert.equal(sent,false);
});

test('receipt failures retain internal causes but expose a plain upload error',async()=>{
  const cause=new Error('yamux ping timeout');
  const window=new UploadWindow({ping:async()=>{throw cause;}});
  await assert.rejects(window.write(async()=>{},65536,new AbortController().signal),error=>
    error.message==='Upload connection stopped responding'&&error.cause===cause);
  assert.equal(window.bytes,65536,'unknown delivery cannot refund write credit');
});
