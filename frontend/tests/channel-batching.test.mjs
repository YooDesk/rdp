import test from 'node:test';
import assert from 'node:assert/strict';
import { dataChannelMux } from '../packages/transport/channel.js';
import { YamuxConnection } from '../packages/transport/yamux.js';

class Channel extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  sent = [];
  fail = false;
  send(bytes) {
    if (this.fail) throw new Error('synthetic send failure');
    this.sent.push(bytes.slice());
    this.bufferedAmount += bytes.length;
  }
  close() {
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
  }
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function flush() {
  await turn();
  await turn();
}
function fixture(t) {
  const channel = new Channel();
  let closes = 0;
  const mux = dataChannelMux(channel, () => closes++);
  t.after(() => mux._close());
  return {
    channel,
    mux,
    get closes() {
      return closes;
    },
  };
}
function readBytes(packets) {
  const bytes = [];
  const peer = new YamuxConnection(() => true, { client: false, autoConsume: false });
  peer.onStream = (stream) => {
    stream.onData = (chunk) => bytes.push(...chunk);
  };
  for (const packet of packets) peer.feed(packet);
  peer._close();
  return bytes;
}

test('await-separated small writes share one bounded carrier message and preserve bytes', async (t) => {
  const f = fixture(t),
    stream = f.mux.openStream();
  const bytes = Uint8Array.of(1, 2);
  await stream.writeAsync(bytes);
  bytes.fill(9);
  await stream.writeAsync(Uint8Array.of(3, 4));
  assert.equal(f.channel.sent.length, 0);
  await flush();
  assert.equal(f.channel.sent.length, 1);
  assert.deepEqual(readBytes(f.channel.sent), [1, 2, 3, 4]);
});
test('small bursts stay below 1KiB and large writes keep their original ordering', async (t) => {
  const f = fixture(t),
    stream = f.mux.openStream();
  for (let i = 0; i < 100; i++) stream.write(Uint8Array.of(i));
  await flush();
  assert(f.channel.sent.every((bytes) => bytes.length <= 1024));
  assert.equal(f.channel.sent.length, 2);
  assert.deepEqual(
    readBytes(f.channel.sent),
    Array.from({ length: 100 }, (_, i) => i),
  );
  const g = fixture(t),
    other = g.mux.openStream();
  other.write(Uint8Array.of(1));
  other.write(new Uint8Array(1500).fill(2));
  other.write(Uint8Array.of(3));
  await flush();
  assert.equal(g.channel.sent[1].length, 1512);
  assert.deepEqual(readBytes(g.channel.sent), [1, ...new Uint8Array(1500).fill(2), 3]);
});
test('reserved pending bytes participate in backpressure and low-water resumes the queue', async (t) => {
  const f = fixture(t);
  f.channel.bufferedAmount = 65520;
  const stream = f.mux.openStream();
  stream.write(Uint8Array.of(1));
  assert.equal(stream.sentBytes, 0);
  await flush();
  assert.equal(stream.sentBytes, 0);
  f.channel.bufferedAmount = 0;
  f.channel.dispatchEvent(new Event('bufferedamountlow'));
  await flush();
  assert.equal(stream.sentBytes, 1);
  assert.deepEqual(readBytes(f.channel.sent), [1]);
});
test('retiring a connection cancels its pending send task', async (t) => {
  const f = fixture(t);
  f.mux.openStream().write(Uint8Array.of(1));
  f.mux._close();
  await flush();
  assert.equal(f.channel.sent.length, 0);
  assert.equal(f.closes, 1);
});
test('a deferred send failure closes the mux and its streams once', async (t) => {
  const f = fixture(t),
    stream = f.mux.openStream();
  let terminated = 0;
  stream.onClose = () => terminated++;
  f.channel.fail = true;
  await flush();
  assert.equal(f.mux.closed, true);
  assert.equal(f.closes, 1);
  assert.equal(terminated, 1);
});
