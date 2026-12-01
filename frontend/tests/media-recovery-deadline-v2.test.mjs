import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaReceiverV2} from '../packages/transport/media-receiver-v2.js';
import {encodeFragmentV2} from '../packages/transport/media-wire-v2.js';
import {RemoteMediaSocket} from '../packages/transport/media-socket.js';
function fixture(){
  let now=0;const gaps=[],drops=[];
  const r=new MediaReceiverV2({flow:1,now:()=>now,waitMs:()=>90,onMessage(){},
    onGap:value=>gaps.push(value),onDrop:value=>drops.push(value)});
  const push=(id,parent,flags,{epoch=1,total=1,offset=0}={})=>r.push(encodeFragmentV2({
    flow:1,epoch,message:BigInt(id),required:BigInt(parent),flags,total,offset,data:Uint8Array.of(1)}),Boolean(flags&1));
  return {r,gaps,drops,push,advance(ms){now+=ms;r.tick();}};
}
test('actual decoded output does not shorten required retransmission protection',()=>{
  const f=fixture();f.push(1,0,3);f.push(2,1,1,{total:2});
  f.advance(91);assert.equal(f.gaps.length,0);
  assert.equal(f.r.decoded(1),true);f.advance(0);
  assert.equal(f.gaps.length,0);f.advance(1509);
  assert.equal(f.gaps.length,1);assert.equal(f.drops.length,0);
});
test('decoded steady reference waits 1600ms and requests recovery once',()=>{
  const f=fixture();f.push(1,0,3);f.r.decoded(1);f.push(2,1,1,{total:2});
  f.advance(1599);assert.equal(f.gaps.length,0);f.advance(1);
  assert.equal(f.gaps.length,1);assert.equal(f.gaps[0].reason,'stalled');
  f.advance(1000);assert.equal(f.gaps.length,1);assert.equal(f.drops.length,0);
  assert.equal(f.r.decoded(1),false);
});
test('missing steady predecessor retains reliable recovery time without discard credit',()=>{
  const f=fixture();f.push(1,0,3);f.r.decoded(1);f.push(3,2,1);
  f.advance(1599);assert.equal(f.gaps.length,0);f.advance(1);
  assert.equal(f.gaps.length,1);assert.equal(f.drops.length,0);
});
test('new epoch resets decoded readiness and an incomplete key retains retransmission protection',()=>{
  const f=fixture();f.push(1,0,3);f.r.decoded(1);
  f.push(3,0,3,{epoch:2,total:2});
  assert.equal(f.r.decoded(1),false);assert.equal(f.r.decoded(2),false);
  f.advance(1599);assert.equal(f.gaps.length,0);
  f.push(3,0,3,{epoch:2,total:2,offset:1});
  assert.equal(f.r.decodedEpoch,0);assert.equal(f.r.decoded(2),true);
});
test('required retransmission arriving after 1400ms preserves the original reference chain',()=>{
  const f=fixture();f.push(1,0,3);f.r.decoded(1);f.push(2,1,1,{total:2});
  f.advance(1400);assert.equal(f.gaps.length,0);
  f.push(2,1,1,{total:2,offset:1});assert.equal(f.r.required,2n);
  assert.equal(f.r.decoded(1),true);assert.equal(f.r.frames.size,0);
  assert.equal(f.gaps.length,0);assert.equal(f.drops.length,0);
});

test('required progress excludes metadata, duplicate payload, old epochs and disposable data',()=>{
  const progress=[];const r=new MediaReceiverV2({flow:1,onMessage(){},onGap(){},onDrop(){},
    onRequiredProgress:epoch=>progress.push(epoch)});
  const packet=(epoch,message,required,flags,total,offset)=>({flow:1,epoch,message:BigInt(message),
    required:BigInt(required),flags,total,offset,data:Uint8Array.of(1)});
  r.announce({flow:1,epoch:1,message:1n,required:0n,flags:3,total:2});
  assert.deepEqual(progress,[]);
  const first=packet(1,1,0,3,2,0);r.push(encodeFragmentV2(first),true);
  r.push(encodeFragmentV2(first),true);r.fence(2);
  r.push(encodeFragmentV2(packet(1,1,0,3,2,1)),true);
  r.push(encodeFragmentV2(packet(2,2,0,3,1,0)),true);r.decoded(2);
  r.push(encodeFragmentV2(packet(2,3,2,0,2,0)),false);
  assert.deepEqual(progress,[1,2]);r.close();assert.equal(r.memory.used,0);
});

test('required progress callback reentry fails closed and releases reserved payload',()=>{
  let r;const bytes=encodeFragmentV2({flow:1,epoch:1,message:1n,required:0n,flags:3,
    total:1,offset:0,data:Uint8Array.of(1)});
  r=new MediaReceiverV2({flow:1,onMessage(){assert.fail('reentrant delivery');},onGap(){},onDrop(){},
    onRequiredProgress(){r.push(bytes,true);}});
  assert.throws(()=>r.push(bytes,true),/reentry/);assert(r.closed);assert.equal(r.memory.used,0);
});

test('gap-release timer cannot declare a genuinely decoded epoch',()=>{
  const epochs=[];const socket={mediaEpoch:7,_mediaBinding:{decoded:epoch=>epochs.push(epoch)},
    _pendingGap:null,_finished:false};
  RemoteMediaSocket.prototype.mediaDecoded.call(socket,false);
  assert.deepEqual(epochs,[]);
  RemoteMediaSocket.prototype.mediaDecoded.call(socket);
  assert.deepEqual(epochs,[7]);
});

test('disposable frames still expire at their short deadline after actual decode',()=>{
  const f=fixture();f.push(1,0,3);f.r.decoded(1);f.push(2,1,0,{total:2});
  f.advance(89);assert.equal(f.drops.length,0);f.advance(1);
  assert.equal(f.drops.length,1);assert.deepEqual(f.drops[0].messages,['2']);
  assert.equal(f.gaps.length,0);assert.equal(f.r.required,1n);
});

test('only genuine required-fragment progress renews the retransmission deadline',()=>{
  for(const progress of [false,true]){
    const f=fixture();f.push(1,0,3);f.r.decoded(1);f.push(2,1,1,{total:3});
    f.advance(1500);f.push(2,1,1,{total:3,offset:progress?1:0});f.advance(100);
    assert.equal(f.gaps.length,progress?0:1);assert.equal(f.drops.length,0);
    if(progress){f.advance(1500);assert.equal(f.gaps.length,1);}
  }
});
