import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeResetFenceV1} from '../packages/transport/media-wire-v2.js';
const vectors=JSON.parse(await readFile(new URL('../../protocol/vectors-v2/desk-media-reset-fence.json',import.meta.url),'utf8'));
for(const [index,vector] of vectors.vectors.entries())test(`reset fence vector ${index}`,()=>{
  if(vector.valid)assert.equal(decodeResetFenceV1(vector.text).v,1);
  else assert.throws(()=>decodeResetFenceV1(vector.text));
});
