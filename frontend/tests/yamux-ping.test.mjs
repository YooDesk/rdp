import assert from 'node:assert/strict';
import test from 'node:test';
import {YamuxConnection,YAMUX} from '../packages/transport/yamux.js';

function clock(){
  let time=0,next=0;const jobs=new Map();
  return {now:()=>time,setTimer(fn,delay){jobs.set(++next,{fn,at:time+delay});return next;},
    clearTimer:id=>jobs.delete(id),get pending(){return jobs.size;},
    advance(ms){time+=ms;for(const [id,job] of [...jobs])if(job.at<=time){jobs.delete(id);job.fn();}}};
}
function packet(id,{flags=2,streamId=0}={}){
  const bytes=new Uint8Array(12),view=new DataView(bytes.buffer);
  bytes[1]=YAMUX.TAG_PING;view.setUint16(2,flags);view.setUint32(4,streamId);view.setUint32(8,id);
  return bytes;
}
function fixture(send){
  const timer=clock(),wire=[];
  const mux=new YamuxConnection(bytes=>{wire.push(bytes.slice());return send?.(bytes);},timer);
  return {mux,timer,wire};
}

test('PING uses the existing nonce header and measures only its matching ACK',async()=>{
  const {mux,timer,wire}=fixture();
  try{
    const pending=mux.ping();
    assert.deepEqual(wire[0],packet(1,{flags:1}));
    timer.advance(37);mux.feed(packet(1));
    assert.equal(await pending,37);assert.equal(timer.pending,0);assert.equal(mux._pings.size,0);
  }finally{mux._close();}
});

test('unsolicited and malformed ACKs cannot complete a receipt barrier',async()=>{
  const {mux,timer,wire}=fixture();
  const pending=mux.ping();
  const checked=assert.rejects(pending,/timeout/);
  mux.feed(packet(2));mux.feed(packet(1,{streamId:2}));mux.feed(packet(1,{flags:3}));
  mux.feed(packet(1,{flags:1}));
  assert.deepEqual(wire.at(-1),packet(1));
  assert.equal(mux._pings.size,1);
  timer.advance(15000);await checked;
  assert.equal(mux.closed,false);assert.equal(timer.pending,0);mux._close();
});

test('abort preserves falsy reasons, removes the waiter and ignores late responses',async()=>{
  const {mux,timer}=fixture(),controller=new AbortController();
  const first=mux.ping({signal:controller.signal});
  const checked=first.then(()=>assert.fail('aborted ping resolved'),reason=>assert.equal(reason,null));
  controller.abort(null);await checked;assert.equal(timer.pending,0);
  const second=mux.ping();mux.feed(packet(1));assert.equal(mux._pings.size,1);
  timer.advance(4);mux.feed(packet(2));assert.equal(await second,4);mux._close();
});

test('pre-aborted callers send no bytes and allocate no timers',async()=>{
  const {mux,timer,wire}=fixture(),controller=new AbortController();controller.abort();
  await assert.rejects(mux.ping({signal:controller.signal}),{name:'AbortError'});
  assert.equal(wire.length,0);assert.equal(timer.pending,0);mux._close();
});

test('closing rejects every pending barrier and releases its timers',async()=>{
  const {mux,timer}=fixture();
  const pending=Promise.allSettled([mux.ping(),mux.ping()]);mux._close();
  assert((await pending).every(result=>result.status==='rejected'));
  assert.equal(timer.pending,0);assert.equal(mux._pings.size,0);
});

test('the outstanding receipt count is bounded',async()=>{
  const {mux,timer}=fixture();
  const pending=Promise.allSettled(Array.from({length:32},()=>mux.ping()));
  await assert.rejects(mux.ping(),/limit exceeded/);assert.equal(timer.pending,64);
  mux._close();await pending;assert.equal(timer.pending,0);
});

test('a bounded repeated PING can obtain a delayed receipt without replaying data',async()=>{
  const timer=clock(),wire=[];let left;
  const right=new YamuxConnection(bytes=>{
    if(wire.length>=4)left.feed(bytes);
  },{client:false});
  left=new YamuxConnection(bytes=>{wire.push(bytes.slice());right.feed(bytes);},timer);
  try{
    const pending=left.ping();
    for(let i=0;i<3;i++)timer.advance(100);
    assert.equal(await pending,300);assert.equal(wire.length,4);
    assert(wire.every(bytes=>bytes.length===12&&new DataView(bytes.buffer).getUint32(8)===1));
    assert.equal(left._pingStats.probes,3);assert.equal(left._pingStats.completed,1);
    assert.equal(timer.pending,0);
  }finally{left._close();right._close();}
});

test('probe traffic stops after six attempts and the original timeout still applies',async()=>{
  const {mux,timer,wire}=fixture();const pending=mux.ping();
  const checked=assert.rejects(pending,/timeout/);
  for(let i=0;i<10;i++)timer.advance(100);
  assert.equal(wire.length,7);assert.equal(timer.pending,1);
  timer.advance(14000);await checked;
  assert.equal(mux._pingStats.timeouts,1);assert.equal(timer.pending,0);
  assert.equal(mux.closed,false);mux._close();
});

test('zero-probe control mode retains the same single-request wire behavior',async()=>{
  const timer=clock(),wire=[];
  const mux=new YamuxConnection(bytes=>wire.push(bytes.slice()),{...timer,pingProbeLimit:0});
  try{
    const pending=mux.ping();timer.advance(1000);
    assert.equal(wire.length,1);assert.equal(timer.pending,1);
    mux.feed(packet(1));assert.equal(await pending,1000);
    assert.equal(mux._pingStats.probes,0);assert.equal(mux._pingStats.sent,1);
    assert.equal(timer.pending,0);
  }finally{mux._close();}
});

test('probe limits reject unbounded or fractional configurations',()=>{
  for(const limit of [-1,7,NaN,Infinity,0.5])
    assert.throws(()=>new YamuxConnection(()=>{}, {pingProbeLimit:limit}),RangeError);
});

test('identities never wrap and reuse a stale response',async()=>{
  const {mux,timer,wire}=fixture();mux._nextPing=0xffffffff;
  const last=mux.ping();assert.deepEqual(wire[0],packet(0xffffffff,{flags:1}));
  mux.feed(packet(0xffffffff));await last;
  await assert.rejects(mux.ping(),/identity exhausted/);
  assert.equal(timer.pending,0);assert.equal(mux.closed,false);mux._close();
});

test('blocked or throwing transports cannot leave orphaned barriers',async()=>{
  for(const send of [()=>false,()=>{throw new Error('send failed');}]){
    const {mux,timer}=fixture(send);await assert.rejects(mux.ping());
    assert.equal(mux.closed,true);assert.equal(timer.pending,0);assert.equal(mux._pings.size,0);
  }
});

test('simultaneous peer requests may use the same nonce without crossing replies',async()=>{
  let left,right;
  left=new YamuxConnection(bytes=>queueMicrotask(()=>right.feed(bytes)));
  right=new YamuxConnection(bytes=>queueMicrotask(()=>left.feed(bytes)),{client:false});
  try{
    const times=await Promise.all([left.ping(),right.ping()]);assert(times.every(time=>time>=0));
    assert.equal(left._pings.size,0);assert.equal(right._pings.size,0);
  }finally{left._close();right._close();}
});
