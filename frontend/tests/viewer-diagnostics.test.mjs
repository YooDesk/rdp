import test from 'node:test';
import assert from 'node:assert/strict';
import {
  transportSummary,
  payloadSize,
  observeViewerSockets,
} from '../packages/viewer/diagnostics.js';

class Socket extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
  }
  send(value) {
    if (value === undefined) throw new TypeError('missing value');
  }
}
const base = 'wss://device.example/yoodesk/webclient/rdp/api/v2/sessions/session/stream/';
function harness() {
  let sent = 0,
    received = 0;
  const events = [];
  const scope = {
    WebSocket: Socket,
    location: new URL('https://device.example/yoodesk/webclient/rdp/'),
  };
  const restore = observeViewerSockets(scope, {
    product: 'yoodesk',
    capability: 'rdp',
    traffic(up, down) {
      sent += up;
      received += down;
    },
    record(type, code) {
      events.push({ type, code });
    },
  });
  return { scope, restore, events, totals: () => ({ sent, received }) };
}

test('transport diagnostics whitelist fields and reject unavailable or invalid statistics', () => {
  assert.deepEqual(
    transportSummary({
      path: 'turn',
      pair: {
        local: 'relay',
        remote: 'host',
        rttMs: 450,
        bytesSent: 10,
        bytesReceived: NaN,
        address: 'private-address',
        ticket: 'secret',
      },
      grant: 'secret',
    }),
    { path: 'turn', local: 'relay', remote: 'host', rttMs: 450, iceSent: 10, iceReceived: null },
  );
  assert.equal(transportSummary({ path: 'unknown' }), null);
  assert.equal(transportSummary(null), null);
  assert.equal(transportSummary({ path: 'websocket', pair: {} }).iceSent, null);
});

test('payload sizes use UTF-8 and typed array views without reading payload contents', () => {
  assert.equal(payloadSize('中文'), 6);
  assert.equal(payloadSize(new Uint8Array(new ArrayBuffer(10), 2, 3)), 3);
  assert.equal(payloadSize(new Blob(['hello'])), 5);
  assert.equal(payloadSize({ byteLength: 99 }), 0);
});

test('only same-origin same-product same-protocol business sockets are observed', () => {
  const harnessed = harness();
  for (const url of [
    base.replace('device.example', 'elsewhere.example'),
    base.replace('rdp', 'ssh'),
    base.replace('yoodesk', 'other'),
    base.replace('/stream/', '/credentials/'),
    base.replace('wss:', 'ws:'),
  ]) {
    const socket = new harnessed.scope.WebSocket(url);
    assert.equal(socket.send, Socket.prototype.send);
    socket.send('unrelated');
  }
  const socket = new harnessed.scope.WebSocket(base);
  assert.ok(socket instanceof Socket);
  socket.send('中文');
  socket.dispatchEvent(new MessageEvent('message', { data: new Uint8Array(4).buffer }));
  socket.dispatchEvent(new Event('open'));
  socket.dispatchEvent(new Event('error'));
  assert.deepEqual(harnessed.totals(), { sent: 6, received: 4 });
  assert.equal(harnessed.events.length, 2);
  assert.throws(() => socket.send(undefined), TypeError);
  assert.deepEqual(harnessed.totals(), { sent: 6, received: 4 });
  harnessed.restore();
  assert.equal(harnessed.scope.WebSocket, Socket);
});

test('teardown never overwrites a newer transport shim', () => {
  const harnessed = harness();
  const replacement = class extends Socket {};
  harnessed.scope.WebSocket = replacement;
  harnessed.restore();
  assert.equal(harnessed.scope.WebSocket, replacement);
});
