import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeControlV2, encodeControlV2} from '../packages/transport/media-wire-v2.js';
const vectors = JSON.parse(readFileSync(new URL('../../protocol/media-control-v2-vectors.json',import.meta.url),'utf8'));
test('v2 control codec shares strict vectors and exact decimal dependencies', () => {
  for (const row of vectors.control) {
    if (row.valid) {
      const c = decodeControlV2(row.text);
      assert.deepEqual(decodeControlV2(encodeControlV2(c)),c,row.name);
    } else assert.throws(() => decodeControlV2(row.text),undefined,row.name);
  }
});
