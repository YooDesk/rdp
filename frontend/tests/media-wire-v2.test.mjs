import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeFragmentV2,encodeFragmentV2,decodeEnvelopeV2,decodeDropReceiptV2,SenderV2} from '../packages/transport/media-wire-v2.js';
const vectors=JSON.parse(await readFile(new URL('../../protocol/media-lane-v2-vectors.json',import.meta.url),'utf8'));
test('v2 binary and receipt peers share strict vectors without accepting v1',()=>{
  for(const [group,decode] of [['fragments',decodeFragmentV2],['envelopes',decodeEnvelopeV2],['receipts',decodeDropReceiptV2]]){
    for(const row of vectors[group]){
      const input=group==='receipts'?row.text:Uint8Array.from(row.bytes);
      if(!row.valid){assert.throws(()=>decode(input),row.name);continue;}
      const value=decode(input);
      if(group==='fragments')assert.deepEqual(encodeFragmentV2(value),input,row.name);
    }
  }
});
test('required chain excludes disposable pictures and invalid transitions are atomic',()=>{
  const s=new SenderV2();
  s.accept({epoch:1,message:1n,required:0n,flags:3});
  s.accept({epoch:1,message:2n,required:1n,flags:0});
  const before={...s};
  assert.throws(()=>s.accept({epoch:1,message:3n,required:2n,flags:1}));assert.deepEqual({...s},before);
  s.accept({epoch:1,message:3n,required:1n,flags:1});
  assert.throws(()=>s.accept({epoch:1,message:4n,required:1n,flags:0}));
  s.accept({epoch:2,message:4n,required:0n,flags:3});
});
