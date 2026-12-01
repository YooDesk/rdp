import test from 'node:test';
import assert from 'node:assert/strict';
import {bindLaneChannel} from '../packages/transport/carrier-lane-bootstrap.js';
import {CARRIER_LANES_PROTOCOL, decodeLaneBinding} from '../packages/transport/carrier-lanes.js';
import {connectRTC} from '../packages/transport/rtc.js';
import {encodeLaneSDP, decodeLaneSDP} from '../packages/transport/carrier-lane-signal.js';

class Channel extends EventTarget {
  label = `${CARRIER_LANES_PROTOCOL}:interactive`;
  protocol = CARRIER_LANES_PROTOCOL;
  ordered = true;
  maxPacketLifeTime = null;
  maxRetransmits = null;
  readyState = 'connecting';
  sent = [];
  send(value) { this.sent.push(value); }
  close() { this.readyState = 'closed'; }
  open() { this.readyState = 'open'; this.dispatchEvent(new Event('open')); }
  receive(value) { this.dispatchEvent(new MessageEvent('message', {data:value})); }
}
const scope = {role:'interactive', generation:'2'};
const bound = (role = 'interactive', generation = '2') => JSON.stringify({protocol:CARRIER_LANES_PROTOCOL,kind:'bound',role,generation});

test('subscribes before open, sends one scoped bind and waits for matching bound', async () => {
  const channel = new Channel();
  let ready = false;
  const pending = bindLaneChannel(channel, scope).then(() => { ready = true; });
  assert.equal(channel.sent.length, 0);
  channel.open();channel.open();
  assert.equal(channel.sent.length, 1);
  assert.deepEqual(decodeLaneBinding(channel.sent[0]), {protocol:CARRIER_LANES_PROTOCOL,kind:'bind',...scope});
  await Promise.resolve();assert.equal(ready, false);
  channel.receive(bound());await pending;
  assert.equal(ready, true);
});

test('foreign role, stale generation, binary and duplicate bindings fail', async () => {
  for (const value of [bound('media'),bound('interactive','1'),new ArrayBuffer(1),bound().replace('"kind":"bound"','"kind":"bound","kind":"bound"')]) {
    const channel = new Channel();channel.open();
    const pending = bindLaneChannel(channel, scope);
    channel.receive(value);
    await assert.rejects(pending);
  }
});

test('abort, close and deadline reject without closing shared signaling', async () => {
  const controller = new AbortController(), channel = new Channel();
  const pending = bindLaneChannel(channel, scope, {signal:controller.signal});
  controller.abort(new Error('cancelled'));
  await assert.rejects(pending, /cancelled/);
  channel.open();assert.equal(channel.sent.length, 0);
  const closed = new Channel();
  const closing = bindLaneChannel(closed, scope);
  closed.dispatchEvent(new Event('close'));
  await assert.rejects(closing, /closed/);
  await assert.rejects(bindLaneChannel(new Channel(), scope, {timeoutMs:10}), /deadline/);
});

test('existing RTC driver negotiates its role and rejects wrong bound before binding a business grant', async () => {
  const previous = globalThis.RTCPeerConnection;
  const peers = [];
  class Peer extends EventTarget {
    channels = [];connectionState = 'new';
    constructor() { super();peers.push(this); }
    createDataChannel(label, options) {
      const channel = new Channel();Object.assign(channel, {label,protocol:options.protocol});
      if (label.startsWith(CARRIER_LANES_PROTOCOL)) channel.send = value => {
        channel.sent.push(value);queueMicrotask(() => channel.receive(bound('media')));
      };
      this.channels.push(channel);return channel;
    }
    async createOffer() { return {type:'offer',sdp:'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'}; }
    async setLocalDescription(value) { this.localDescription = value; }
    async setRemoteDescription() { for (const channel of this.channels) channel.open(); }
    close() { this.connectionState = 'closed'; }
  }
  globalThis.RTCPeerConnection = Peer;
  let grants = 0, rootClosed = 0;
  const listeners = new Set();
  const signaling = {
    async exchangeOffer(description) {
      const parsed = decodeLaneSDP(description.sdp);
      assert.equal(parsed.role, 'interactive');assert.equal(parsed.generation, '2');
      return {type:'answer',sdp:encodeLaneSDP(parsed.sdp,parsed.role,parsed.generation)};
    },
    sendCandidate() {}, onCandidate() { return () => {}; },
    onClose(listener) { listeners.add(listener);return () => listeners.delete(listener); },
    close() { rootClosed++; },
  };
  try {
    await assert.rejects(connectRTC({configuration:{},signaling,enableMedia:false,
      carrierLane:{...scope,capabilities:['carrier-lanes.v1']},
      context:{sessionID:'session',generation:'1',capability:'desktop',targetID:'screen',pathPrefix:'/desk/webclient/',origin:'https://example.test'},
      getGrant() { grants++;return 'unused'; },timeoutMs:1000,
    }), /scope mismatch/);
    assert.equal(grants,0);assert.equal(rootClosed,0);assert.equal(listeners.size,0);
    assert.equal(peers[0].connectionState,'closed');
  } finally { globalThis.RTCPeerConnection = previous; }
});
