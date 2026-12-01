import test from 'node:test';
import assert from 'node:assert/strict';
import Driver from 'websocket-driver/lib/websocket/driver.js';
import {MediaPeerV2} from '../packages/transport/media-peer-v2.js';
import {RemoteMediaSocket, openMediaSocket} from '../packages/transport/media-socket.js';
import {encodeControlV2,encodeFragmentV2,RESET_FENCE_PROTOCOL} from '../packages/transport/media-wire-v2.js';
import {mediaProfile} from '../packages/transport/media-profile.js';

if (!globalThis.CloseEvent) globalThis.CloseEvent=class extends Event {constructor(type,init){super(type);Object.assign(this,init);}};
const protocol='raccess.media-ws.v2',peerID='1'.repeat(32),nonce='2'.repeat(32);
class Channel extends EventTarget {
  constructor(label,critical) {super();Object.assign(this,{label,protocol:label.split(':')[0],ordered:critical===undefined,
    maxRetransmits:null,maxPacketLifeTime:critical===false?200:null,readyState:'open'});}
  send() {}
  close(){if(this.readyState==='closed')return;this.readyState='closed';this.dispatchEvent(new Event('close'));}
  message(data){this.dispatchEvent(new MessageEvent('message',{data}));}
}

test('explicit v2 profile rejects mixed and mismatched socket versions',()=>{
  assert.equal(mediaProfile('dependency2').request,'+media2');
  assert.equal(mediaProfile().request,'+media1');
  assert.throws(()=>openMediaSocket(null,'', [protocol,'raccess.media-ws.v1'],{}),/mixed/);
  assert.throws(()=>openMediaSocket(null,'', [protocol],{selected:{version:1}}),/v2 peer/);
  assert.throws(()=>openMediaSocket(null,'', ['raccess.media-ws.v1'],{selected:{version:2}}),/v1 peer/);
});

for (const full of [false,true]) test(`v2 receipt precedes decoder ACK and enqueue failure blocks delivery (full=${full})`,async()=>{
  const peer=new MediaPeerV2(new EventTarget());
  const cap=new Channel('raccess.media-cap.v2');peer.accept(cap);
  cap.message(encodeControlV2({kind:'hello',v:2,peer:peerID,fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200}));
  const critical=new Channel('raccess.media-critical.v2:1',true);peer.accept(critical);
  peer.accept(new Channel('raccess.media-normal.v2:1',false));
  const server=Driver.server({protocols:[protocol]}),received=[],sent=[];
  let header=true;
  const stream={async writeAsync(bytes){if(header){header=false;return;}server.parse(Buffer.from(bytes));},consume(){},
    closeWrite(){},reset(){queueMicrotask(()=>stream.onClose());}};
  server.io.on('data',bytes=>queueMicrotask(()=>stream.onData(new Uint8Array(bytes))));
  server.on('connect',()=>server.start());
  server.on('open',()=>server.text(encodeControlV2({kind:'ready',v:2,peer:peerID,flow:1,nonce})));
  server.messages.on('data',text=>sent.push(JSON.parse(text)));
  const http={context:{origin:'https://device.example',pathPrefix:'/desk/'},mux:{openStream:()=>stream},header:()=>({kind:'http'})};
  const socket=new RemoteMediaSocket(http,'wss://device.example/desk/stream/',[protocol],peer);
  socket.binaryType='arraybuffer';
  socket.addEventListener('message',event=>{
    received.push([...new Uint8Array(event.data)]);
    socket.send(JSON.stringify({type:'video_received',pts:received.length===1?10:30}));
  });
  const push=(id,parent,flags)=>{
    const bytes=new Uint8Array(39),v=new DataView(bytes.buffer);
    bytes.set([0x82,37,89,77,87,50,flags]);v.setUint32(10,1);v.setBigUint64(14,BigInt(id));
    v.setBigUint64(22,BigInt(parent));v.setBigUint64(30,1n);bytes[38]=id;
    critical.message(encodeFragmentV2({flow:1,epoch:1,message:BigInt(id),required:BigInt(parent),flags,
      total:bytes.length,offset:0,data:bytes}).buffer);
  };
  try {
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=()=>reject(new Error('handshake failed'));});
    assert.equal(socket.protocol,protocol);
    push(1,0,3);
    await new Promise(setImmediate);
    if(full) socket._applicationBytes=4*1024*1024;
    push(3,1,1);
    await new Promise(setImmediate);
    if(full) {
      assert.deepEqual(received,[[1]]);
      assert.deepEqual(sent,[{type:'video_received',pts:10}]);
      assert.equal(socket.readyState,3);
    } else {
      assert.deepEqual(received,[[1],[3]]);
      assert.deepEqual(sent,[{type:'video_received',pts:10},
        {type:'media_drop',v:2,media_epoch:1,messages:['2']},{type:'video_received',pts:30}]);
    }
  } finally {socket._fail(new Error('fixture complete'));peer.close();}
});

for(const mode of ['normal','no-consent','queue-full','not-offered','replay'])test(`ordered decoder reset fence (${mode})`,async()=>{
  const peer=new MediaPeerV2(new EventTarget()),cap=new Channel('raccess.media-cap.v2');peer.accept(cap);
  cap.message(encodeControlV2({kind:'hello',v:2,peer:peerID,fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200}));
  const critical=new Channel('raccess.media-critical.v2:1',true);peer.accept(critical);
  peer.accept(new Channel('raccess.media-normal.v2:1',false));
  const server=Driver.server({protocols:[protocol]}),events=[],sent=[];let header=true;
  const stream={async writeAsync(bytes){if(header){header=false;return;}server.parse(Buffer.from(bytes));},consume(){},
    closeWrite(){},reset(){queueMicrotask(()=>stream.onClose());}};
  server.io.on('data',bytes=>queueMicrotask(()=>stream.onData(new Uint8Array(bytes))));
  server.on('connect',()=>server.start());
  server.on('open',()=>server.text(encodeControlV2({kind:'ready',v:2,peer:peerID,flow:1,nonce})));
  server.messages.on('data',text=>{sent.push(JSON.parse(text));events.push(JSON.parse(text).type);});
  const http={context:{origin:'https://device.example',pathPrefix:'/desk/'},mux:{openStream:()=>stream},header:()=>({kind:'http'})};
  const socket=new RemoteMediaSocket(http,'wss://device.example/desk/stream/',
    mode==='not-offered'?[protocol]:[protocol,RESET_FENCE_PROTOCOL],peer);
  socket.binaryType='arraybuffer';
  socket.addEventListener('mediafence',event=>{
    events.push('decoder-reset');
    if(mode!=='no-consent')event.preventDefault();
  });
  let delivered=0;
  socket.addEventListener('message',()=>{delivered++;socket.send(JSON.stringify({type:'video_received',pts:delivered*10}));});
  const push=(epoch,id,parent,flags)=>{
    const bytes=new Uint8Array(39),v=new DataView(bytes.buffer);
    bytes.set([0x82,37,89,77,87,50,flags]);v.setUint32(10,epoch);v.setBigUint64(14,BigInt(id));
    v.setBigUint64(22,BigInt(parent));v.setBigUint64(30,1n);bytes[38]=id;
    critical.message(encodeFragmentV2({flow:1,epoch,message:BigInt(id),required:BigInt(parent),flags,
      total:bytes.length,offset:0,data:bytes}).buffer);
  };
  const fence=()=>server.text(JSON.stringify({type:'video_reset_fence',v:1,fence:1,media_epoch:2}));
  try{
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=()=>reject(new Error('handshake failed'));});
    push(1,1,0,3);await new Promise(setImmediate);
    if(mode==='queue-full')socket._applicationBytes=4*1024*1024;
    fence();await new Promise(setImmediate);
    if(['no-consent','queue-full','not-offered'].includes(mode)){
      assert.equal(socket.readyState,3);
      assert.deepEqual(sent,[{type:'video_received',pts:10}]);
    }else{
      assert.deepEqual(events,['video_received','decoder-reset','video_reset_fence_ack']);
      assert.deepEqual(sent[1],{type:'video_reset_fence_ack',v:1,fence:1});
      // Even an independent old picture cannot resurrect the fenced decoder.
      push(1,1,0,3);push(1,2,1,1);assert.equal(delivered,1);
      if(mode==='replay'){fence();await new Promise(setImmediate);assert.equal(socket.readyState,3);}
      else{push(2,3,0,3);await new Promise(setImmediate);assert.equal(delivered,2);assert.equal(socket.readyState,1);}
    }
  }finally{socket._fail(new Error('fixture complete'));peer.close();}
});
