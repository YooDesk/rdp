import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeMediaControl, decodeMediaFragment, encodeMediaFragment, decodeMediaEnvelope, decodeMediaWsFrame} from '../packages/transport/media-wire.js';

const vectors = JSON.parse(await readFile(new URL('../../protocol/media-lane-v1-vectors.json', import.meta.url), 'utf8'));
const recoveryVectors = JSON.parse(await readFile(new URL('../../protocol/media-recovery400-vectors.json', import.meta.url), 'utf8'));

test('explicit recovery profiles share strict positive and negative control vectors', () => {
  for (const row of recoveryVectors.control) {
    if (row.valid) assert.doesNotThrow(() => decodeMediaControl(row.text, row.profile), row.name);
    else assert.throws(() => decodeMediaControl(row.text, row.profile), row.name);
  }
});

test('independent media WS validates boundaries before exposing opaque payload', () => {
  for (const row of vectors.websockets) {
    if (row.valid) assert.doesNotThrow(() => decodeMediaWsFrame(Uint8Array.from(row.bytes)), row.name);
    else assert.throws(() => decodeMediaWsFrame(Uint8Array.from(row.bytes)), row.name);
  }
});

test('shared media control vectors reject duplicate/unknown fields and mismatched profiles', () => {
  for (const row of vectors.control) {
    if (row.valid) assert.doesNotThrow(() => decodeMediaControl(row.text), row.name);
    else assert.throws(() => decodeMediaControl(row.text), row.name);
  }
});

test('shared media binary vectors preserve unsigned 64-bit IDs and exact byte ranges', () => {
  for (const row of vectors.fragments) {
    const bytes = Uint8Array.from(row.bytes);
    if (!row.valid) { assert.throws(() => decodeMediaFragment(bytes), row.name); continue; }
    const decoded = decodeMediaFragment(bytes);
    assert.deepEqual(encodeMediaFragment(decoded), bytes, row.name);
    if (row.message) assert.equal(decoded.message.toString(), row.message);
  }
});

test('backend envelopes keep control on the reliable carrier and enforce epoch rules', () => {
  for (const row of vectors.envelopes) {
    if (row.valid) assert.doesNotThrow(() => decodeMediaEnvelope(Uint8Array.from(row.bytes)), row.name);
    else assert.throws(() => decodeMediaEnvelope(Uint8Array.from(row.bytes)), row.name);
  }
});
