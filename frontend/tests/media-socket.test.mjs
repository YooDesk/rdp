import test from 'node:test';
import assert from 'node:assert/strict';
import Driver from 'websocket-driver/lib/websocket/driver.js';
import {MediaPeer} from '../packages/transport/media-peer.js';
import {RemoteMediaSocket} from '../packages/transport/media-socket.js';
import {encodeMediaControl,encodeMediaFragment,MEDIA_CAP_PROTOCOL,MEDIA_WS_PROTOCOL} from '../packages/transport/media-wire.js';

if (!globalThis.CloseEvent) globalThis.CloseEvent=class extends Event {constructor(type,init){super(type);Object.assign(this,init);}};
const peerID='00000000000000000000000000000001',nonce='00000000000000000000000000000002';
class Channel extends EventTarget {
  constructor(label,critical) {super();Object.assign(this,{label,protocol:label.split(':')[0],ordered:critical===undefined,
    maxRetransmits:null,maxPacketLifeTime:critical===false?200:null,readyState:'open',sent:[]});}
  send(data){this.sent.push(data);}
  close(){if(this.readyState==='closed')return;this.readyState='closed';this.dispatchEvent(new Event('close'));}
  message(data){this.dispatchEvent(new MessageEvent('message',{data}));}
}
function envelope(flags,epoch,payload) {
  const bytes=new Uint8Array(20+payload.length);bytes.set([89,77,87,49,flags]);
  const view=new DataView(bytes.buffer);view.setUint32(8,epoch);view.setBigUint64(12,flags===4?0n:1n);
  bytes.set(payload,20);return bytes;
}

test('complete media messages cannot corrupt a partially parsed reliable WS; recovery waits for decoded image',async()=>{
  let now=0;
  const pc=new EventTarget(),peer=new MediaPeer(pc,{now:()=>now,waitMs:()=>90});
  const add=channel=>{const event=new Event('datachannel');event.channel=channel;pc.dispatchEvent(event);return channel;};
  const cap=add(new Channel(MEDIA_CAP_PROTOCOL));
  cap.message(encodeMediaControl({kind:'hello',v:1,peer:peerID,fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200}));
  const critical=add(new Channel('raccess.media-critical.v1:1',true));add(new Channel('raccess.media-normal.v1:1',false));
  const server=Driver.server({protocols:[MEDIA_WS_PROTOCOL]});
  let header=true,hold=false,tail;
  const stream={async writeAsync(bytes){if(header){header=false;return;}server.parse(Buffer.from(bytes));},consume(){},
    closeWrite(){},reset(){queueMicrotask(()=>stream.onClose());}};
  server.io.on('data',bytes=>queueMicrotask(()=>{
    if(hold){hold=false;stream.onData(new Uint8Array(bytes.subarray(0,1)));tail=new Uint8Array(bytes.subarray(1));}
    else stream.onData(new Uint8Array(bytes));
  }));
  server.on('connect',()=>server.start());
  server.on('open',()=>server.text(encodeMediaControl({kind:'ready',v:1,peer:peerID,flow:1,nonce})));
  const http={context:{origin:'https://device.example',pathPrefix:'/desk/'},mux:{openStream:()=>stream},header:()=>({kind:'http'})};
  const socket=new RemoteMediaSocket(http,'wss://device.example/desk/stream/',[],peer);
  socket.binaryType='arraybuffer';
  const received=[];let gaps=0,resets=0;
  socket.addEventListener('message',event=>received.push([...new Uint8Array(event.data)]));
  socket.addEventListener('mediagap',()=>gaps++);socket.addEventListener('mediareset',()=>resets++);
  try {
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=()=>reject(new Error('socket handshake failed'));});
    assert.equal(socket.readyState,1);assert.equal(cap.sent.length,1);
    hold=true;server.binary(Buffer.from(envelope(4,0,[9,8])));
    await new Promise(setImmediate);assert(tail);
    const body=envelope(3,1,[1,2,3]),raw=new Uint8Array(2+body.length);raw.set([0x82,body.length]);raw.set(body,2);
    critical.message(encodeMediaFragment({flow:1,epoch:1,message:1n,total:raw.length,offset:0,flags:3,data:raw}).buffer);
    assert.deepEqual(received,[[1,2,3]]);assert.equal(resets,1);
    stream.onData(tail);assert.deepEqual(received,[[1,2,3],[9,8]]);
    cap.message(encodeMediaControl({kind:'frame',v:1,peer:peerID,flow:1,epoch:1,message:'2',total:25,flags:0}));
    now=100;peer.tick();assert.equal(gaps,0,'reassembly completion is not decoded output');
    socket.mediaDecoded();assert.equal(gaps,1);assert.equal(peer.memory.used,0);
  } finally {socket._fail(new Error('fixture complete'));peer.close();}
});
