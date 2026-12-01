import assert from 'node:assert/strict';
import test from 'node:test';
import Driver from 'websocket-driver/lib/websocket/driver.js';
import {RemoteSocket} from '../packages/transport/socket.js';

if(!globalThis.CloseEvent)globalThis.CloseEvent=class extends Event{
  constructor(type,init){super(type);Object.assign(this,init);}
};
const tick=()=>new Promise(setImmediate);

function fixture(blockHeader=false){
  const server=Driver.server(),received=[];
  let header=true,rejectHeader;
  const stream={resets:0,async writeAsync(bytes){
    if(header){header=false;if(blockHeader)await new Promise((_,reject)=>{rejectHeader=reject;});return;}
    server.parse(Buffer.from(bytes));
    if(this.hold)await new Promise(resolve=>{this.release=resolve;});
  },consume(){},closeWrite(){},reset(){this.resets++;rejectHeader?.(new Error('cancelled'));queueMicrotask(()=>this.onClose());}};
  server.io.on('data',bytes=>queueMicrotask(()=>stream.onData(new Uint8Array(bytes))));
  server.on('connect',()=>server.start());server.messages.on('data',data=>received.push(data));
  const http={context:{origin:'https://example.test',pathPrefix:'/desk/'},
    mux:{openStream:()=>stream},header:()=>({kind:'http'})};
  const socket=new RemoteSocket(http,'wss://example.test/desk/video');
  let opens=0,closes=0,errors=0,messages=0;
  socket.onopen=()=>opens++;socket.onclose=()=>closes++;socket.onerror=()=>errors++;
  socket.onmessage=()=>messages++;
  return {socket,server,stream,received,get counts(){return {opens,closes,errors,messages};}};
}

test('abort discards queued sends, resets only its stream once and rejects late events',async()=>{
  const f=fixture();await tick();assert.equal(f.socket.readyState,1);
  f.socket.send('queued synthetic feedback');f.socket.abort();f.socket.abort();
  f.server.text('late');f.socket._driver.emit('open');await tick();
  assert.equal(f.stream.resets,1);assert.equal(f.socket.readyState,3);
  assert.deepEqual(f.received,[]);assert.deepEqual(f.counts,{opens:1,closes:1,errors:0,messages:0});
  assert.equal(f.socket.bufferedAmount,0);
});

test('abort during an unfinished upgrade cannot send a late handshake or reopen',async()=>{
  const f=fixture(true);f.socket.abort();await tick();
  f.socket._driver.emit('open');await tick();
  assert.equal(f.stream.resets,1);assert.equal(f.socket.readyState,3);
  assert.deepEqual(f.counts,{opens:0,closes:1,errors:0,messages:0});
});

test('ordinary close still performs the WebSocket close exchange without RST',async()=>{
  const f=fixture();await tick();assert.equal(f.socket.readyState,1);
  f.socket.close();await tick();assert.equal(f.socket.readyState,3);
  assert.equal(f.stream.resets,0);assert.equal(f.counts.closes,1);assert.equal(f.counts.errors,0);
});

test('cancelling an in-flight write cannot make queue accounting negative after it settles',async()=>{
  const f=fixture();await tick();f.stream.hold=true;f.socket.send('in flight');await tick();
  assert.equal(typeof f.stream.release,'function');f.socket.abort();f.stream.release();await tick();
  assert.equal(f.socket.bufferedAmount,0);assert.equal(f.socket._wireBytes,0);
  assert.equal(f.stream.resets,1);assert.equal(f.socket.readyState,3);
});
