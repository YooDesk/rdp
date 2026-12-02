import assert from 'node:assert/strict';
import test from 'node:test';
import { ResumableCarrier } from '../packages/transport/resume.js';
import { resumableMux } from '../packages/transport/resume-mux.js';
import { connectResumableSession } from '../packages/transport/resume-session.js';
import { encodeStreamHeader } from '../packages/transport/http.js';

test('invalid confirmation closes only the candidate', async () => {
  class Candidate extends EventTarget {
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    send(frame) { this.sent.push(frame); }
    close() { this.readyState = 3; }
    receive(frame) {
      this.dispatchEvent(new MessageEvent('message', { data: frame.slice().buffer }));
    }
  }
  const session = resumableMux();
  const primary = new Candidate();
  const first = session.confirm(1, primary);
  const [preface] = primary.sent;
  primary.receive(preface.subarray(0, 3));
  primary.receive(preface.subarray(3));
  await first;
  const candidate = new Candidate();
  const second = session.confirm(2, candidate);
  candidate.receive(preface);
  await assert.rejects(second, TypeError);
  assert.equal(candidate.readyState, 3);
  assert.equal(primary.readyState, 1);
  assert.equal(session.mux.closed, false);
  session.close();
});

test('keeps one yamux stream open across six simulated carrier replacements', async () => {
  const browser = resumableMux();
  const connector = resumableMux({ client: false });
  const received = [];
  connector.mux.onStream = (stream) => {
    stream.onData = (data) => {
      received.push(...data);
      stream.consume(data.length);
    };
  };
  class Channel extends EventTarget {
    bufferedAmount = 0;
    send(frame) {
      queueMicrotask(() => {
        if (this.peer.readyState !== 'closed') {
          const fragments = this.readyState === 1 ? [frame.slice(0, 5), frame.slice(5)] : [frame.slice()];
          for (const fragment of fragments)
            this.peer.dispatchEvent(new MessageEvent('message', { data: fragment.buffer }));
        }
      });
    }
    close(...args) {
      this.closeArgs = args;
      this.readyState = 'closed';
    }
  }
  const paths = ['wss', 'stun', 'turn', 'wss', 'turn', 'stun', 'wss'];
  const stream = browser.mux.openStream();
  try {
    let previous;
    for (const [index, path] of paths.entries()) {
      const left = new Channel();
      const right = new Channel();
      left.peer = right;
      right.peer = left;
      left.readyState = right.readyState = path === 'wss' ? 1 : 'open';
      connector.activate(index + 1, right);
      browser.activate(index + 1, left);
      if (previous) assert.deepEqual(previous.channel.closeArgs, previous.path === 'wss' ? [1000, 'done'] : []);
      previous = { channel: left, path };
      await stream.writeAsync(Uint8Array.of(index));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(received, [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(browser.mux.closed, false);
  } finally {
    browser.close();
    connector.close();
  }
});

test('replays unconfirmed bytes in both directions without duplicate delivery', () => {
  const leftBytes = [];
  const rightBytes = [];
  const left = new ResumableCarrier((bytes) => leftBytes.push(...bytes), () => {});
  const right = new ResumableCarrier((bytes) => rightBytes.push(...bytes), () => {});
  function connect() {
    const toLeft = [];
    const toRight = [];
    const leftLink = left.attach((frame) => Boolean(toRight.push(frame)));
    const rightLink = right.attach((frame) => Boolean(toLeft.push(frame)));
    return { toLeft, toRight, leftLink, rightLink };
  }
  let link = connect();
  for (let step = 0; step < 9; step += 1) {
    left.write(Uint8Array.of(step));
    right.write(Uint8Array.of(step + 10));
    while (link.toRight.length) link.rightLink.receive(link.toRight.shift());
    const old = link;
    link = connect();
    while (old.toLeft.length) old.leftLink.receive(old.toLeft.shift());
    old.leftLink.detach();
    link.leftLink.flush();
    link.rightLink.flush();
    while (link.toLeft.length || link.toRight.length) {
      while (link.toLeft.length) link.leftLink.receive(link.toLeft.shift());
      while (link.toRight.length) link.rightLink.receive(link.toRight.shift());
    }
  }
  assert.deepEqual(leftBytes, Array.from({ length: 9 }, (_, index) => index + 10));
  assert.deepEqual(rightBytes, Array.from({ length: 9 }, (_, index) => index));
});

test('stalls at the window limit and wakes after acknowledgment', () => {
  let wakeups = 0;
  const sender = new ResumableCarrier(() => {}, () => wakeups++);
  const frame = new Uint8Array(262144);
  for (let index=0; index<4; index++) assert.equal(sender.write(frame), true);
  assert.equal(sender.write(Uint8Array.of(1)), false);
  const link = sender.attach(() => true);
  link.flush();
  const ack = new Uint8Array(11);
  ack[0] = 1;
  new DataView(ack.buffer).setBigUint64(1, BigInt(frame.length * 4));
  link.receive(ack);
  assert.equal(wakeups, 1);
  assert.equal(sender.write(Uint8Array.of(1)), true);
  sender.close();
});

test('replacement skips records acknowledged before their replay reaches the new carrier', () => {
  const sender = new ResumableCarrier(() => {}, () => {});
  const old = sender.attach(() => true);
  const bytes = Uint8Array.from({length: 40000}, (_, index) => index % 251);
  assert.equal(sender.write(bytes), true);
  old.detach();
  const replayed = [];
  const replacement = sender.attach(frame => { replayed.push(frame.slice()); return true; });
  const ack = new Uint8Array(11);
  ack[0] = 1;
  new DataView(ack.buffer).setBigUint64(1, 16373n);
  replacement.receive(ack);
  const data = replayed.filter(frame => frame[0] === 0);
  assert.equal(Number(new DataView(data[0].buffer).getBigUint64(1)), 16373);
  assert.deepEqual(Buffer.concat(data.map(frame => Buffer.from(frame.subarray(11)))), Buffer.from(bytes.subarray(16373)));
  sender.close();
});

test('WSS watchdog ignores idle time and retires an open carrier after ACK stops', () => {
  let clock=0, tick;
  const losses=[];
  const session=resumableMux({
    now:()=>clock,
    setTimer:callback=>{tick=callback;},
    clearTimer:()=>{tick=undefined;},
    onCarrierLost:(...args)=>losses.push(args),
  });
  class Channel extends EventTarget {
    readyState=1;
    bufferedAmount=0;
    send() {}
    close() { this.readyState=3; }
  }
  const channel=new Channel();
  const receive=session.activate(1,channel);
  clock=120000;
  tick();
  assert.deepEqual(losses,[]);
  const stream=session.mux.openStream();
  stream.write(Uint8Array.of(1,2,3));
  tick();
  clock+=29000;
  const ack=new Uint8Array(11);
  ack[0]=1;
  new DataView(ack.buffer).setBigUint64(1,1n);
  receive(ack);
  tick();
  clock+=29000;
  tick();
  assert.deepEqual(losses,[]);
  clock+=1000;
  tick();
  assert.deepEqual(losses,[[1,'ack-stalled']]);
  assert.equal(channel.readyState,3);
  assert.equal(session.mux.closed,false);
  session.close();
});

test('bulk retries lost confirmation and exhausted recovery without rebinding its mux', async () => {
  const connector=resumableMux({client:false});
  let streams=0;
  let fileBytes='';
  const receivedFile=Promise.withResolvers();
  connector.mux.onStream=stream=>{
    if(++streams>1){
      stream.onData=bytes=>{
        fileBytes+=new TextDecoder().decode(bytes);
        stream.consume(bytes.length);
        receivedFile.resolve();
      };
      return;
    }
    stream.onData=bytes=>{
      assert.equal(JSON.parse(new TextDecoder().decode(bytes.subarray(8))).grant,'renewed-grant');
      stream.consume(bytes.length);
      stream.write(encodeStreamHeader({kind:'bind_result',ok:true,lease_version:'1'}));
    };
  };
  class Channel extends EventTarget {
    readyState=1;
    bufferedAmount=0;
    send(bytes) {
      queueMicrotask(()=>this.peer.dispatchEvent(new MessageEvent('message',{data:bytes.slice().buffer})));
    }
    close() { this.readyState=3; }
  }
  const generations=[];
  let blockWSS=false, closeRTCOnConfirm=true;
  const recoveryWaiting=Promise.withResolvers(), releaseRecovery=Promise.withResolvers();
  const turnWaiting=Promise.withResolvers(), releaseTurn=Promise.withResolvers();
  const retryWaiting=Promise.withResolvers(), releaseRetry=Promise.withResolvers();
  const recovered=Promise.withResolvers();
  let rtcRecoveries=0;
  async function dial({acceptCarrier},type,closeAfterConfirm=false) {
    const browser=new Channel(), server=new Channel();
    browser.peer=server;
    server.peer=browser;
    server.addEventListener('message',function preface(event){
      server.removeEventListener('message',preface);
      const generation=Number(new DataView(event.data).getBigUint64(4));
      generations.push(generation);
      if(generation!==1)server.send(new Uint8Array(event.data));
      connector.activate(generation,server);
      if(generation===1)browser.dispatchEvent(new Event('close'));
    });
    const selectedPair=async()=>({local:type,remote:type});
    await acceptCarrier(browser,selectedPair);
    if(closeAfterConfirm)browser.dispatchEvent(new Event('close'));
    return {selectedPair,close:()=>browser.close()};
  }
  const link=await connectResumableSession({
    context:{origin:'https://example.test',pathPrefix:'/desk/webclient/',sessionID:'desk',generation:'1',
      capability:'desktop',targetID:'screen'},
    grant:'initial-grant',getGrant:async()=>generations.length>1?'renewed-grant':'initial-grant',
    policy:{allowWSS:true,allowTURN:true},prepareCarrier:path=>({path}),autoProbe:false,retryBootstrap:true,retryRecovery:true,
    signal:AbortSignal.timeout(5000),
    async relayConnector(options){
      if(blockWSS) {
        if(rtcRecoveries===2) {
          retryWaiting.resolve();
          await releaseRetry.promise;
        }
        if(blockWSS)throw new Error('WSS unavailable');
      }
      const carrier=await dial(options,'websocket');
      if(rtcRecoveries===2)setImmediate(recovered.resolve);
      return carrier;
    },
    async rtcConnector(options){
      if(blockWSS&&!closeRTCOnConfirm)throw new Error('RTC unavailable');
      return dial(options,options.path==='turn'?'relay':'host',closeRTCOnConfirm);
    },
    async runRTCRecovery(attempt){
      if(++rtcRecoveries===1){
        recoveryWaiting.resolve();
        await releaseRecovery.promise;
      } else {
        turnWaiting.resolve();
        await releaseTurn.promise;
      }
      return attempt();
    },
  });
  try {
    assert.deepEqual(generations,[1,2]);
    assert.equal(streams,1);
    assert.equal(link.leaseVersion,'1');
    await assert.rejects(link.switchTo('stun'),/closed before activation/);
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(generations,[1,2,3,4]);
    assert.equal(link.path,'websocket');
    assert.equal(link.attached,true);
    assert.equal(streams,1);
    blockWSS=true;
    await assert.rejects(link.switchTo('stun'),/closed before activation/);
    await recoveryWaiting.promise;
    assert.deepEqual(generations,[1,2,3,4,5]);
    assert.equal(link.attached,false);
    closeRTCOnConfirm=false;
    releaseRecovery.resolve();
    await turnWaiting.promise;
    assert.deepEqual(generations,[1,2,3,4,5]);
    assert.equal(link.attached,false);
    releaseTurn.resolve();
    await retryWaiting.promise;
    assert.equal(link.mux.closed,false);
    const file=link.mux.openStream();
    const sent=file.writeAsync(new TextEncoder().encode('pending file bytes'));
    blockWSS=false;
    releaseRetry.resolve();
    await Promise.all([recovered.promise,sent,receivedFile.promise]);
    assert.equal(fileBytes,'pending file bytes');
    assert.deepEqual(generations,[1,2,3,4,5,10]);
    assert.equal(link.path,'websocket');
    assert.equal(link.attached,true);
    assert.equal(streams,2);
  }finally{link.close();connector.close();}
});
