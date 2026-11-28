import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaMemory, MediaReceiver} from '../packages/transport/media-receiver.js';
import {encodeMediaFragment} from '../packages/transport/media-wire.js';

function fixture(limit = 1024) {
  let time = 0;
  const messages = [], gaps = [], memory = new MediaMemory(limit);
  const receiver = new MediaReceiver({flow: 7, memory, now: () => time, waitMs: () => 90,
    onMessage: (frame) => messages.push(frame), onGap: (gap) => gaps.push(gap)});
  const push = (message, data, options = {}) => {
    const frame = {flow: 7, epoch: 1, message: BigInt(message), total: data.length, offset: 0, flags: message === 1 ? 3 : 0,
      data: Uint8Array.from(data), ...options};
    receiver.push(encodeMediaFragment(frame), Boolean(frame.flags & 1));
  };
  return {messages, gaps, memory, receiver, push, advance: (ms) => {time += ms; receiver.tick();}};
}

test('reliable announcement detects an entirely lost final message without allocating its body', () => {
  const f = fixture();
  f.push(1, [1]);
  const description = {flow: 7, epoch: 1, message: 2n, total: 1024, flags: 0};
  f.receiver.announce(description);
  assert.equal(f.memory.used, 0);
  f.advance(80);
  f.receiver.announce(description);
  f.advance(11);
  assert.equal(f.gaps.length, 1);
  assert.deepEqual(f.messages.map((m) => m.message), [1n]);
});

test('announcements may precede payload or follow delivery; metadata conflicts fail closed', () => {
  const f = fixture();
  const description = {flow: 7, epoch: 1, message: 1n, total: 3, flags: 3};
  f.receiver.announce(description);
  assert.equal(f.memory.used, 0);
  f.push(1, [1], {total: 3});
  assert.equal(f.memory.used, 3);
  f.push(1, [2, 3], {total: 3, offset: 1});
  f.receiver.announce(description);
  assert.equal(f.memory.used, 0);
  assert.equal(f.messages.length, 1);
  f.receiver.announce({...description, message: 2n, flags: 0});
  assert.throws(() => f.push(2, [2]), /mismatch/);
  assert.equal(f.receiver.closed, true);
  assert.equal(f.memory.used, 0);
});

test('unordered fragments preserve whole-message order and duplicate delivery is suppressed', () => {
  const f = fixture();
  f.push(2, [20]);
  f.push(1, [2, 3], {total: 3, offset: 1});
  assert.equal(f.messages.length, 0);
  f.push(1, [1], {total: 3});
  assert.deepEqual(f.messages.map((m) => [...m.bytes]), [[1, 2, 3], [20]]);
  f.push(1, [1, 2, 3]);
  f.push(2, [20]);
  assert.equal(f.messages.length, 2);
  assert.equal(f.memory.used, 0);
});

test('overlap disagreement, channel mismatch and flow forgery close and free the receiver', () => {
  const f = fixture();
  f.push(1, [1], {total: 3});
  assert.throws(() => f.push(1, [9], {total: 3}), /overlap/);
  assert.equal(f.memory.used, 0);
  assert.equal(f.receiver.closed, true);
  const g = fixture();
  assert.throws(() => g.push(1, [1], {flow: 8}), /scope/);
  const h = fixture();
  assert.throws(() => h.receiver.push(encodeMediaFragment({flow: 7, epoch: 1, message: 1n, total: 1, offset: 0, flags: 3, data: Uint8Array.of(1)}), false), /scope/);
});

test('only payload progress postpones a stall, while a progressing large reset can exceed total wait', () => {
  const f = fixture();
  f.push(1, [1], {total: 4});
  f.advance(80);
  f.push(1, [2], {total: 4, offset: 1});
  f.advance(80);
  f.push(1, [3], {total: 4, offset: 2});
  f.advance(80);
  assert.equal(f.gaps.length, 0);
  f.push(1, [3], {total: 4, offset: 2});
  f.advance(721);
  assert.equal(f.gaps.length, 1);
  assert.equal(f.memory.used, 0);
});

test('reliable reference fragments can finish after the expiring-lane deadline', () => {
  const f = fixture();
  f.push(1, [1]);
  f.push(2, [2], {flags: 1, total: 3});
  f.advance(301);
  assert.equal(f.gaps.length, 0);
  f.advance(220);
  f.push(2, [3,4], {flags: 1, total: 3, offset: 1});
  assert.equal(f.gaps.length, 0);
  assert.deepEqual([...f.messages[1].bytes], [2,3,4]);
  f.push(3, [5], {flags: 0, total: 3});
  f.advance(91);
  assert.equal(f.gaps.length, 1);
});

test('a missing message requests recovery once; old and incomplete epochs never reach the decoder', () => {
  const f = fixture();
  f.push(1, [1]); f.push(3, [3]);
  f.advance(91);
  f.advance(100);
  assert.equal(f.gaps.length, 1);
  f.push(2, [2]);
  assert.deepEqual(f.messages.map((m) => m.message), [1n]);
  f.push(4, [40], {epoch: 2, flags: 3});
  f.push(5, [50], {epoch: 2, flags: 0});
  f.push(3, [3]);
  assert.deepEqual(f.messages.map((m) => m.message), [1n, 4n, 5n]);
});

test('memory exhaustion retains the in-progress reset and signals recovery after delivering it', () => {
  const f = fixture(4);
  f.push(1, [1], {total: 3});
  f.push(2, [20]);
  f.push(3, [30]);
  assert.equal(f.gaps.length, 0);
  assert.equal(f.memory.used, 3);
  f.push(1, [2, 3], {total: 3, offset: 1});
  assert.deepEqual(f.messages.map((m) => [...m.bytes]), [[1, 2, 3]]);
  assert.equal(f.gaps.length, 1);
  assert.equal(f.memory.used, 0);
});

test('range-budget failure cannot retain an incomplete reset forever or resurrect it', () => {
  const f = fixture(1024);
  for (let offset = 0; offset <= 512; offset += 2) f.push(1, [1], {total: 1024, offset});
  assert.equal(f.gaps.length, 1);
  assert.equal(f.memory.used, 0);
  f.push(1, [1], {total: 1024, offset: 514});
  assert.equal(f.memory.used, 0);
  f.push(2, [2], {epoch: 2, flags: 3});
  assert.equal(f.messages.length, 1);
  assert.throws(() => new MediaMemory(Infinity));
});
