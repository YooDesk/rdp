import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {connectInteractiveRecovery} from '../packages/transport/carrier-lane-resume.js';

const vectors=JSON.parse(readFileSync(new URL('../../protocol/carrier-lanes-resume-v1-vectors.json',import.meta.url)));
for(const row of vectors.cases)test('shared recovery admission: '+row.id,async()=>{
  let admitted=0,dialed=0;
  const options={capabilities:row.features,lanePolicy:{allowWSS:row.allowWSS,allowTURN:row.allowTURN},
    configuration:{iceTransportPolicy:row.mode},
    ...(row.relay?{requestLaneRelay:async()=>admitted++}:{})};
  const dial=async value=>{
    dialed++;assert.equal(value.initialRTCPath,row.path);
    return {path:row.path,background:Promise.resolve(),close(){}};
  };
  if(row.allow){
    const link=await connectInteractiveRecovery(options,dial);
    assert.equal(link.path,row.path);assert.equal(admitted,1);assert.equal(dialed,1);
  }else{
    await assert.rejects(connectInteractiveRecovery(options,dial),TypeError);
    assert.equal(admitted,0);assert.equal(dialed,0);
  }
});
