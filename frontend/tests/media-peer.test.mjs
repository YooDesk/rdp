import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaPeer} from '../packages/transport/media-peer.js';
import {encodeMediaControl, encodeMediaFragment, MEDIA_CAP_PROTOCOL} from '../packages/transport/media-wire.js';

const peerID = '00000000000000000000000000000001';
const nonce = '00000000000000000000000000000002';
class Channel extends EventTarget {
  constructor(label, options = {}) {
    super(); Object.assign(this, {label, protocol:label, readyState:'open', ordered:true,
      maxRetransmits:null,maxPacketLifeTime:null,sent:[]}, options);
  }
  send(text) { this.sent.push(text); }
  message(data) { this.dispatchEvent(new MessageEvent('message', {data})); }
  close() { if (this.readyState === 'closed') return; this.readyState='closed'; this.dispatchEvent(new Event('close')); }
}
function fixture(profile = 'legacy200') {
  const suffix = profile === 'recovery400' ? '.recovery400' : '';
  const ttlMs = profile === 'recovery400' ? 400 : 200;
  let time = 0;
  const pc = new EventTarget();
  const peer = new MediaPeer(pc, {now:()=>time,waitMs:()=>90,profile});
  const add = channel => {const event=new Event('datachannel'); event.channel=channel; pc.dispatchEvent(event); return channel;};
  const cap=add(new Channel(MEDIA_CAP_PROTOCOL + suffix));
  cap.message(encodeMediaControl({kind:'hello',v:1,peer:peerID,fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs}, profile));
  const channel = critical => add(new Channel(`raccess.media-${critical?'critical':'normal'}.v1${suffix}:7`, {
    protocol:`raccess.media-${critical?'critical':'normal'}.v1${suffix}`,ordered:false,maxPacketLifeTime:critical?null:ttlMs}));
  const ready={kind:'ready',v:1,peer:peerID,flow:7,nonce};
  const messages=[], gaps=[],failures=[];
  let bound=0;
  const attach=()=>peer.attach(ready,{onBound(){bound++;},onMessage:frame=>messages.push(frame),onGap:gap=>gaps.push(gap),onFailure:error=>failures.push(error)});
  const raw = (epoch=1,flags=3) => {
    const bytes = new Uint8Array(25); bytes.set([0x82,23,89,77,87,49,flags,0,0,0]);
    const view = new DataView(bytes.buffer); view.setUint32(10,epoch);view.setBigUint64(14,1n);bytes.set([1,2,3],22);return bytes;
  };
  const push=(dc,message,bytes,options={})=>dc.message(encodeMediaFragment({flow:7,epoch:1,message:BigInt(message),total:bytes.length,offset:0,
    flags:message===1?3:0,data:bytes,...options}).buffer);
  return {peer,pc,cap,channel,ready,attach,messages,gaps,failures,raw,push,bound:()=>bound,advance(ms){time+=ms;peer.tick();}};
}

test('explicit recovery profile binds 400ms channels and permits bounded timeout recovery', () => {
  const f=fixture('recovery400');
  try {
    const critical=f.channel(true), normal=f.channel(false);f.attach();f.push(critical,1,f.raw());
    const bytes=f.raw(1,0);
    f.push(normal,2,bytes.subarray(0,5),{total:bytes.length});
    f.advance(401);assert.equal(f.gaps.length,0);
    f.push(normal,2,bytes.subarray(5),{offset:5,total:bytes.length});
    assert.equal(f.messages.length,2);
    f.cap.message(encodeMediaControl({kind:'frame',v:1,peer:peerID,flow:7,epoch:1,message:'3',total:25,flags:0},'recovery400'));
    f.advance(601);assert.equal(f.gaps.length,1);
  } finally { f.peer.close(); }
});

test('recovery negotiation rejects legacy channels and substituted channel lifetimes', () => {
  for (const legacy of [true,false]) {
    const f=fixture('recovery400');
    try {
      const protocol=legacy?'raccess.media-normal.v1':'raccess.media-normal.v1.recovery400';
      assert.throws(()=>f.peer.accept(new Channel(protocol+':7',{protocol,ordered:false,maxPacketLifeTime:200})),/reliability/);
    } finally { f.peer.close(); }
  }
  assert.throws(()=>new MediaPeer(new EventTarget(),{profile:'recovery401'}),/unknown/);
});

test('Native channels and authorized ready may arrive in either order; bind is sent once', () => {
  for (const readyFirst of [false,true]) {
    const f=fixture();
    try {
      let handle;
      if (readyFirst) handle=f.attach();
      const critical=f.channel(true); f.channel(false);
      if (!readyFirst) handle=f.attach();
      assert.equal(f.bound(),1);assert.equal(f.cap.sent.length,1);
      assert.equal(JSON.parse(f.cap.sent[0]).nonce,nonce);
      f.push(critical,1,f.raw());
      assert.deepEqual([...f.messages[0].bytes],[1,2,3]);
      assert.equal(f.peer.memory.used,0);
      assert.throws(()=>f.attach(),/replay/);
      handle.close();assert.equal(f.peer.flows.size,0);
      assert.equal(f.peer.available,true);
    } finally {f.peer.close();}
  }
});

test('reliable announcements detect all-lost final media without allocating payload memory',()=>{
  const f=fixture();try {
    const critical=f.channel(true);f.channel(false);f.attach();f.push(critical,1,f.raw());
    f.cap.message(encodeMediaControl({kind:'frame',v:1,peer:peerID,flow:7,epoch:1,message:'2',total:25,flags:0}));
    assert.equal(f.peer.memory.used,0);f.advance(91);assert.equal(f.gaps.length,1);
  } finally {f.peer.close();}
});

test('a late reliable reset cannot erase a newer reset already being reassembled',()=>{
  const f=fixture();try {
    const critical=f.channel(true);f.channel(false);const handle=f.attach();f.push(critical,1,f.raw());
    const next=f.raw(2);
    f.push(critical,2,next.subarray(0,1),{epoch:2,flags:3,total:next.length});
    assert.equal(f.peer.memory.used,25);
    handle.discard(2);
    assert.equal(f.peer.memory.used,25);
    f.push(critical,2,next.subarray(1),{epoch:2,flags:3,total:next.length,offset:1});
    assert.deepEqual(f.messages.map(frame=>frame.epoch),[1,2]);assert.equal(f.peer.memory.used,0);
  } finally {f.peer.close();}
});

test('envelope disagreement closes only its flow and wrong reliability closes the media peer',()=>{
  const f=fixture();try {
    const critical=f.channel(true);f.channel(false);f.attach();f.push(critical,1,f.raw(2));
    assert.equal(f.failures.length,1);assert.equal(f.peer.flows.size,0);assert.equal(f.peer.available,true);
    assert.equal(f.peer.memory.used,0);
  } finally {f.peer.close();}
  const g=fixture();g.peer.accept(new Channel('raccess.media-critical.v1:7',{protocol:'raccess.media-critical.v1',ordered:false}));
  g.pc.close=()=>{throw new Error('media failure must preserve the reliable PC');};
  const invalid=new Event('datachannel');
  invalid.channel=new Channel('raccess.media-normal.v1:7',{protocol:'raccess.media-normal.v1',ordered:true,maxPacketLifeTime:200});
  g.pc.dispatchEvent(invalid);assert.equal(g.peer.closed,true);
  g.peer.close();
});

test('orphaned bindings expire and peer closure frees an incomplete reset',()=>{
  const f=fixture();try {
    f.channel(true);f.advance(5001);assert.equal(f.peer.flows.size,0);
    const critical=f.channel(true);f.channel(false);f.attach();
    f.push(critical,1,f.raw().subarray(0,1),{total:25});assert.equal(f.peer.memory.used,25);
    f.peer.close();assert.equal(f.peer.memory.used,0);assert.equal(f.failures.length,1);
  } finally {f.peer.close();}
});
