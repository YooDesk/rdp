import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import {decodeLaneBinding,encodeLaneBinding,checkLaneBinding,checkLaneChannel} from '../packages/transport/carrier-lanes.js';

const vectors=JSON.parse(readFileSync(new URL('../../protocol/carrier-lanes-v1-vectors.json',import.meta.url)));
const schema=JSON.parse(readFileSync(new URL('../../protocol/carrier-lanes-v1.schema.json',import.meta.url)));
const validate=new Ajv().compile(schema);

test('shared binding vectors distinguish structural schema and raw JSON requirements',()=>{
  for(const row of vectors.bindings){
    let binding;try{binding=decodeLaneBinding(row.text);}catch{}
    assert.equal(!!binding,row.valid,row.name);
    if(binding)assert.deepEqual(decodeLaneBinding(encodeLaneBinding(binding)),binding);
    if(row.schemaValid!==null)assert.equal(validate(JSON.parse(row.text)),row.schemaValid,row.name);
  }
});
test('bootstrap channel vectors enforce exact role and full reliability',()=>{
  for(const row of vectors.channels){
    const binding=decodeLaneBinding(JSON.stringify({protocol:'raccess.carrier-lanes.v1',kind:'bind',role:row.role,generation:'1'}));
    if(row.valid)assert.doesNotThrow(()=>checkLaneChannel(binding,row.channel),row.name);
    else assert.throws(()=>checkLaneChannel(binding,row.channel),undefined,row.name);
  }
});
test('scope vectors reject wrong kind, role and generation',()=>{
  for(const row of vectors.matches){
    const binding={protocol:'raccess.carrier-lanes.v1',kind:row.kind,role:row.role,generation:row.generation};
    const expected={kind:row.expectedKind,role:row.expectedRole,generation:row.expectedGeneration};
    if(row.valid)assert.doesNotThrow(()=>checkLaneBinding(binding,expected),row.name);
    else assert.throws(()=>checkLaneBinding(binding,expected),undefined,row.name);
  }
});
