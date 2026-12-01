import test from 'node:test';
import assert from 'node:assert/strict';
import Driver from 'websocket-driver/lib/websocket/driver.js';
import {RemoteMediaSocket} from '../packages/transport/media-socket.js';
import {MediaPeerV2} from '../packages/transport/media-peer-v2.js';
import {encodeControlV2,RESET_FENCE_PROTOCOL} from '../packages/transport/media-wire-v2.js';

if(!globalThis.CloseEvent)globalThis.CloseEvent=class extends Event{constructor(type,value){super(type);Object.assign(this,value);}};
const protocol='raccess.media-ws.v2',peerID='1'.repeat(32),nonce='2'.repeat(32);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture({fenced=true}={}){
  const server=Driver.server({protocols:[protocol]});let header=true,minimumEpoch=0,decodedCalls=0;
  const peer={selected:{version:2},available:true,suspended:false,
    disable(){this.suspended=true;this.available=false;},
    attach(_ready,listener){this.listener=listener;queueMicrotask(listener.onBound);
      return {close(){},epoch:()=>minimumEpoch,decoded(){decodedCalls++;return true;},
        fence(epoch){assert(epoch>minimumEpoch);minimumEpoch=epoch;}};}};
  const stream={async writeAsync(bytes){if(header){header=false;return;}server.parse(Buffer.from(bytes));},
    consume(){},closeWrite(){},reset(){queueMicrotask(()=>stream.onClose());}};
  server.io.on('data',bytes=>queueMicrotask(()=>stream.onData(new Uint8Array(bytes))));
  server.on('connect',()=>server.start());
  server.on('open',()=>server.text(encodeControlV2({kind:'ready',v:2,peer:peerID,flow:1,nonce})));
  const http={context:{origin:'https://device.example',pathPrefix:'/desk/'},mux:{openStream:()=>stream},header:()=>({kind:'http'})};
  const socket=new RemoteMediaSocket(http,'wss://device.example/desk/stream/',
    [protocol,...(fenced?[RESET_FENCE_PROTOCOL]:[])],peer);
  const closed=[];socket.addEventListener('close',event=>closed.push(event));
  socket.addEventListener('mediafence',event=>event.preventDefault());
  await new Promise(resolve=>socket.addEventListener('open',resolve,{once:true}));
  return {socket,peer,closed,decodedCalls:()=>decodedCalls,async fence(value){
    server.text(JSON.stringify({type:'video_reset_fence',v:1,fence:value,media_epoch:value}));await flush();
  },async close(){socket.abort();await flush();}};
}

test('repeated reset fences cannot extend an outstanding decoded-progress budget',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    await f.fence(1);t.mock.timers.tick(2000);await f.fence(2);f.socket.mediaDecoded(false);
    t.mock.timers.tick(999);assert.equal(f.closed.length,0);
    t.mock.timers.tick(1);await flush();
    assert.equal(f.closed.length,1);assert.equal(f.closed[0].code,1006);
    assert(f.peer.suspended,'failed media carrier must not be reopened repeatedly');
  }finally{await f.close();}
});

test('renderer notification ends recovery and a healthy static image remains open',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    await f.fence(1);t.mock.timers.tick(2000);
    f.peer.listener.onMessage({flags:3,epoch:1,bytes:new Uint8Array([1])});
    f.socket.mediaDecoded();t.mock.timers.tick(20000);await flush();
    assert.equal(f.closed.length,0);assert.equal(f.socket.readyState,1);
    await f.fence(2);t.mock.timers.tick(3000);await flush();assert.equal(f.closed.length,1);
  }finally{await f.close();}
});

test('first key keeps transport recovery headroom without a decoded-output history',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.peer.listener.onMessage({flags:3,epoch:1,bytes:new Uint8Array([1])});
    t.mock.timers.tick(1000);await flush();assert.equal(f.closed.length,0);
    await f.fence(2);
    t.mock.timers.tick(1999);await flush();assert.equal(f.closed.length,0);
    t.mock.timers.tick(1);await flush();assert.equal(f.closed.length,1);
  }finally{await f.close();}
});

test('late fence never extends an earlier recovery deadline',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.peer.listener.onGap({epoch:0,reason:'stalled'});
    now=2750;t.mock.timers.tick(2750);await f.fence(1);
    now=2999;t.mock.timers.tick(249);await flush();assert.equal(f.closed.length,0);
    now=3000;t.mock.timers.tick(1);await flush();assert.equal(f.closed.length,1);
  }finally{await f.close();}
});

test('fence after three seconds without decoded output reserves reliable reopening time',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.socket.mediaDecoded();now=3000;t.mock.timers.tick(3000);await f.fence(1);
    now=3250;t.mock.timers.tick(250);await f.fence(2);
    now=3499;t.mock.timers.tick(249);await flush();assert.equal(f.closed.length,0);
    now=3500;t.mock.timers.tick(1);await flush();assert.equal(f.closed.length,1);
  }finally{await f.close();}
});

test('recent decoded output preserves retransmission headroom after a fence',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.socket.mediaDecoded();now=800;t.mock.timers.tick(800);await f.fence(1);
    now=3300;t.mock.timers.tick(2500);await flush();assert.equal(f.closed.length,0);
    f.socket.mediaDecoded();now=10000;t.mock.timers.tick(6700);await flush();
    assert.equal(f.closed.length,0);
  }finally{await f.close();}
});

test('genuine required bytes retain bounded recovery headroom without declaring decode',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.socket.mediaDecoded();now=3000;t.mock.timers.tick(3000);await f.fence(1);
    now=3400;t.mock.timers.tick(400);f.peer.listener.onRequiredProgress(1);
    assert.equal(f.decodedCalls(),1);assert(f.socket._awaitingImage);
    now=4900;t.mock.timers.tick(1500);f.peer.listener.onRequiredProgress(1);
    now=4999;t.mock.timers.tick(99);await flush();assert.equal(f.closed.length,0);
    now=5000;t.mock.timers.tick(1);await flush();assert.equal(f.closed.length,1);
  }finally{await f.close();}
});

test('old-epoch fragment progress cannot defer a fenced outage',async t=>{
  let now=0;t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    f.socket.mediaDecoded();now=3000;t.mock.timers.tick(3000);await f.fence(2);
    now=3400;t.mock.timers.tick(400);f.peer.listener.onRequiredProgress(1);
    now=3500;t.mock.timers.tick(100);await flush();assert.equal(f.closed.length,1);
    assert.equal(f.decodedCalls(),1);
  }finally{await f.close();}
});

test('clients without the decoder-fence offer retain their existing recovery behavior',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture({fenced:false});
  try{
    f.peer.listener.onGap({epoch:0,reason:'stalled'});t.mock.timers.tick(10000);await flush();
    assert.equal(f.closed.length,0);assert.equal(f.peer.suspended,false);
  }finally{await f.close();}
});

test('intentional socket closure does not suspend a healthy shared media peer',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=await fixture();
  try{
    await f.fence(1);t.mock.timers.tick(2000);f.socket.close();
    t.mock.timers.tick(1000);await flush();assert.equal(f.peer.suspended,false);
  }finally{await f.close();}
});

test('real media capability readiness and suspension settle waiters without closing signaling',async()=>{
  class Cap extends EventTarget{
    label='raccess.media-cap.v2';protocol='raccess.media-cap.v2';ordered=true;maxRetransmits=null;maxPacketLifeTime=null;readyState='connecting';
    send(){}close(){this.readyState='closed';this.dispatchEvent(new Event('close'));}
  }
  const peer=new MediaPeerV2(new EventTarget()),cap=new Cap();
  try{
    let settled=false;const ready=peer.whenAvailable().then(()=>{settled=true;});peer.accept(cap);
    cap.dispatchEvent(new MessageEvent('message',{data:encodeControlV2({kind:'hello',v:2,peer:peerID,
      fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200})}));
    await flush();assert.equal(settled,false);
    cap.readyState='open';cap.dispatchEvent(new Event('open'));await ready;assert(peer.available);
    peer.disable();assert.equal(peer.available,false);assert.equal(cap.readyState,'open');
    await assert.rejects(peer.whenAvailable(),/suspended/);
  }finally{peer.close();}
  const pendingPeer=new MediaPeerV2(new EventTarget());
  try{
    const rejected=assert.rejects(pendingPeer.whenAvailable(),/suspended/);pendingPeer.disable();await rejected;
    assert.equal(pendingPeer.readyWaiters.size,0);
  }finally{pendingPeer.close();}
});
