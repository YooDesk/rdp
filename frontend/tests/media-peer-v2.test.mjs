import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaPeerV2} from '../packages/transport/media-peer-v2.js';
import {encodeControlV2,encodeFragmentV2} from '../packages/transport/media-wire-v2.js';
const peerID='1'.repeat(32),nonce='2'.repeat(32);
class Channel extends EventTarget {
  constructor(label,options={}) {super();Object.assign(this,{label,protocol:label,readyState:'open',ordered:true,
    maxRetransmits:null,maxPacketLifeTime:null,sent:[]},options);}
  send(text){this.sent.push(text);}
  message(data){this.dispatchEvent(new MessageEvent('message',{data}));}
  close(){if(this.readyState==='closed')return;this.readyState='closed';this.dispatchEvent(new Event('close'));}
}
function fixture(onDrop,onRequiredProgress) {
  const pc=new EventTarget(),peer=new MediaPeerV2(pc),events=[],failures=[];
  const cap=new Channel('raccess.media-cap.v2');peer.accept(cap);
  cap.message(encodeControlV2({kind:'hello',v:2,peer:peerID,fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200}));
  const channel=critical=>{const protocol=`raccess.media-${critical?'critical':'normal'}.v2`;
    const c=new Channel(protocol+':7',{protocol,ordered:false,maxPacketLifeTime:critical?null:200});peer.accept(c);return c;};
  const critical=channel(true),normal=channel(false);
  const ready={kind:'ready',v:2,peer:peerID,flow:7,nonce};
  const attach=()=>peer.attach(ready,{onBound:()=>events.push(['bound']),onGap:g=>events.push(['gap',g]),
    onFailure:e=>failures.push(e),onMessage:f=>events.push(['frame',f.message,...f.bytes]),
    onDrop:onDrop??(r=>events.push(['drop',r.messages])),onRequiredProgress});
  const push=(message,required,flags,override={})=>{
    const bytes=new Uint8Array(39),v=new DataView(bytes.buffer);
    bytes.set([0x82,37,89,77,87,50,flags]);v.setUint32(10,1);v.setBigUint64(14,BigInt(message));
    v.setBigUint64(22,BigInt(required));v.setBigUint64(30,1n);bytes[38]=42;
    const f={flow:7,epoch:1,message:BigInt(message),required:BigInt(required),flags,total:bytes.length,
      offset:0,data:bytes,...override};
    (flags&1?critical:normal).message(encodeFragmentV2(f).buffer);
  };
  return {peer,cap,critical,normal,ready,attach,push,events,failures};
}
test('v2 bound channels deliver opaque payload with receipt before later frame',()=>{
  const progress=[];const f=fixture(undefined,epoch=>progress.push(epoch));try {
    f.attach();assert.equal(JSON.parse(f.cap.sent[0]).v,2);assert.equal(JSON.parse(f.cap.sent[0]).nonce,nonce);
    f.push(1,0,3);f.push(3,1,1);
    assert.deepEqual(f.events,[['bound'],['frame',1n,42],['drop',['2']],['frame',3n,42]]);
    assert.equal(f.peer.memory.used,0);assert.equal(f.failures.length,0);
    assert.deepEqual(progress,[1,1]);
  } finally {f.peer.close();}
});
test('v2 rejects v1 channels and wrong normal TTL',()=>{
  for(const [protocol,ttl] of [['raccess.media-normal.v1',200],['raccess.media-normal.v2',400]]) {
    const peer=new MediaPeerV2(new EventTarget());try {
      assert.throws(()=>peer.accept(new Channel(protocol+':7',{protocol,ordered:false,maxPacketLifeTime:ttl})));
    }finally{peer.close();}
  }
});
test('v2 envelope identity mismatch closes only the affected flow',()=>{
  const f=fixture();try {
    f.attach();f.push(1,0,3,{message:2n});
    assert.equal(f.failures.length,1);assert.equal(f.peer.flows.size,0);assert.equal(f.peer.available,true);
    assert.equal(f.peer.memory.used,0);
  }finally{f.peer.close();}
});
test('v2 requires synchronous receipt enqueue and stops delivery on callback failure',()=>{
  for(const callback of [()=>Promise.resolve(),()=>{throw new Error('closed receipt stream');}]) {
    const f=fixture(callback);try {
      f.attach();f.push(1,0,3);f.push(3,1,1);
      assert.equal(f.failures.length,1);assert.equal(f.events.filter(e=>e[0]==='frame').length,1);
      assert.equal(f.peer.memory.used,0);
    }finally{f.peer.close();}
  }
});
