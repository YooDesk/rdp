import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {encodeLaneSDP,decodeLaneSDP,encodeCandidateRoute,decodeCandidateRoute} from '../packages/transport/carrier-lane-signal.js';
import {encodeControl,decodeControl,checkControlBinding} from '../packages/transport/control.js';
const vectors=JSON.parse(readFileSync(new URL('../../protocol/carrier-lanes-signal-v1-vectors.json',import.meta.url)));

test('shared SDP wrappers preserve exact descriptions and reject ambiguous roles',()=>{
  for(const row of vectors.sdp){
    let value;try{value=decodeLaneSDP(row.text);}catch{}
    assert.equal(!!value,row.valid,row.name);
    if(value){
      assert.deepEqual(value,{role:row.role,generation:row.generation,sdp:row.sdp});
      assert.equal(encodeLaneSDP(value.sdp,value.role,value.generation),row.text);
      assert.throws(()=>encodeLaneSDP(row.text,value.role,value.generation));
    }
  }
});
test('shared candidate wrappers restore the fragment and retain role generation',()=>{
  for(const row of vectors.candidates){
    let value;try{value=decodeCandidateRoute(row.text);}catch{}
    assert.equal(!!value,row.valid,row.name);
    if(value){
      assert.deepEqual(value,{role:row.role,generation:row.generation,usernameFragment:row.usernameFragment});
      assert.equal(encodeCandidateRoute(value.role,value.generation,value.usernameFragment),row.text);
    }
  }
});
test('wrapped values fit unchanged control-v2 envelopes and original grant generation',()=>{
  const clean='v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
  for(const [type,payload] of [['offer',{sdp:encodeLaneSDP(clean,'media','2'),negotiation_generation:'1'}],
    ['ice_candidate',{candidate:{candidate:'candidate:fixture',usernameFragment:encodeCandidateRoute('media','2',null)},negotiation_generation:'1'}]]){
    const message=decodeControl(encodeControl({v:2,type,request_id:'lane-request',connection_generation:'1',session_id:'session',payload}));
    checkControlBinding(message,{connectionGeneration:'1',sessionID:'session',negotiationGeneration:'1'});
  }
});
