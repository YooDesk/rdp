import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaReceiverV2} from '../packages/transport/media-receiver-v2.js';
import {MediaMemory} from '../packages/transport/media-receiver.js';
import {encodeFragmentV2} from '../packages/transport/media-wire-v2.js';
function fixture(callback = () => {}) {
  let time = 0;
  const events = [], gaps = [], memory = new MediaMemory(1024);
  const r = new MediaReceiverV2({flow: 7, memory, now: () => time, waitMs: () => 90,
    onMessage: f => events.push(['frame', f.message]), onGap: g => gaps.push(g),
    onDrop: d => {events.push(['drop', d.messages]); callback(r);}});
  const push = (id, required, flags = 0, options = {}) => {
    const f = {flow: 7, epoch: 1, message: BigInt(id), required: BigInt(required), flags,
      total: 1, offset: 0, data: new Uint8Array([id % 256]), ...options};
    r.push(encodeFragmentV2(f), Boolean(flags & 1));
  };
  return {r, push, events, gaps, memory, advance: ms => {time += ms; r.tick();}};
}

test('reset fence rejects old fragments including delayed independent starts until the new epoch', () => {
  const f=fixture();
  f.push(1,0,3);
  f.push(2,1,1,{total:2});
  assert.equal(f.memory.used,2);
  f.r.fence(2);
  assert.equal(f.memory.used,0);
  f.push(1,0,3);f.push(2,1,1,{total:2,offset:1});f.advance(5000);
  assert.deepEqual(f.events,[['frame',1n]]);assert.deepEqual(f.gaps,[]);
  assert.throws(()=>f.r.fence(1),/epoch/);
  f.push(3,0,3,{epoch:2});
  f.push(4,3,1,{epoch:2});
  assert.deepEqual(f.events,[['frame',1n],['frame',3n],['frame',4n]]);
  assert.equal(f.memory.used,0);
});
test('lost disposable receipt precedes later required delivery; late payload stays retired', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(3, 1, 1); f.push(2, 1);
  assert.deepEqual(f.events, [['frame', 1n], ['drop', ['2']], ['frame', 3n]]);
  assert.equal(f.memory.used, 0); assert.equal(f.gaps.length, 0);
});
test('required predecessor must arrive before dependent pictures', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(4, 3); f.push(3, 1, 1, {total: 2});
  assert.equal(f.events.length, 1); f.advance(799); assert.equal(f.gaps.length, 0);
  f.push(3, 1, 1, {total: 2, offset: 1});
  assert.deepEqual(f.events, [['frame', 1n], ['drop', ['2']], ['frame', 3n], ['frame', 4n]]);
});
test('known required picture cannot be skipped by contradictory later metadata', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(2, 1, 1, {total: 2});
  assert.throws(() => f.push(3, 1), /contradiction/);
  assert.equal(f.r.closed, true); assert.equal(f.memory.used, 0);
});
test('entirely lost announced disposable expires without reset or allocation', () => {
  const f = fixture(); f.push(1, 0, 3);
  f.r.announce({flow: 7, epoch: 1, message: 2n, required: 1n, flags: 0, total: 1024});
  assert.equal(f.memory.used, 0); f.advance(91); f.advance(1000);
  assert.deepEqual(f.events, [['frame', 1n], ['drop', ['2']]]); assert.equal(f.gaps.length, 0);
});
test('unbounded sparse IDs fail budget without receipt amplification', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(1000000, 1);
  assert.equal(f.gaps[0].reason, 'skip-budget'); assert.equal(f.events.length, 1);
});
test('receipt callback close prevents decoder delivery and releases memory', () => {
  const f = fixture(r => r.close()); f.push(1, 0, 3); f.push(3, 1);
  assert.deepEqual(f.events, [['frame', 1n], ['drop', ['2']]]); assert.equal(f.memory.used, 0);
});
test('future epoch delta waits for reliable epoch start', () => {
  const f = fixture(); f.push(2, 1); f.advance(1599); assert.equal(f.gaps.length, 0);
  f.advance(1); assert.equal(f.gaps[0].reason, 'missing-reset'); assert.equal(f.memory.used, 0);
});
test('metadata dependency mismatch closes and frees partial assembly', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(4, 1, 0, {total: 2});
  assert.throws(() => f.push(4, 2, 0, {total: 2}), /mismatch/); assert.equal(f.memory.used, 0);
});

test('skip receipts are sorted and bounded to sixteen IDs per callback', () => {
  const f = fixture(); f.push(1, 0, 3); f.push(35, 1, 1);
  const drops = f.events.filter(e => e[0] === 'drop');
  assert.deepEqual(drops.map(e => e[1].length), [16, 16, 1]);
  assert.deepEqual(drops.flatMap(e => e[1]), Array.from({length: 33}, (_, i) => String(i + 2)));
  assert.deepEqual(f.events.at(-1), ['frame', 35n]);
});
test('throwing receipt callback fails closed before later delivery', () => {
  const f = fixture(() => {throw new Error('receipt transport failed');}); f.push(1, 0, 3);
  assert.throws(() => f.push(3, 1), /transport failed/);
  assert.equal(f.r.closed, true); assert.equal(f.memory.used, 0);
  assert.equal(f.events.some(e => e[0] === 'frame' && e[1] === 3n), false);
});
test('u64 IDs remain exact across delivery and drop receipts', () => {
  const f = fixture(), start = 9007199254740993n;
  f.push(1, 0, 3, {message: start});
  f.push(3, 1, 1, {message: start + 2n, required: start});
  assert.deepEqual(f.events, [['frame', start], ['drop', [String(start + 1n)]], ['frame', start + 2n]]);
});
test('receiver input reentry fails closed without double release', () => {
  const f = fixture(r => r.announce({flow: 7, epoch: 2, message: 4n, required: 0n, flags: 3, total: 1}));
  f.push(1, 0, 3); assert.throws(() => f.push(3, 1), /reentry/);
  assert.equal(f.memory.used, 0); assert.equal(f.r.closed, true);
});
