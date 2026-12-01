import test from 'node:test';
import assert from 'node:assert/strict';
import {negotiateSession} from '../packages/transport/negotiation.js';

const session = {session_id:'s'.repeat(16),device_id:'device',capability:'desktop',target_id:'screen',
  connection_generation:'1',negotiation_generation:'1',lease_version:'1',policy_revision:'policy',
  signal_url:'wss://fixture.test/signal/',relay_url:'wss://fixture.test/relay/',
  device_origin:'https://fixture.test',frontend_mode:'cookie',grant:'isolated-grant',
  lease_expires_at:new Date(Date.now()+60000).toISOString()};
test('explicit carrier admission sends a version header while preserving frozen negotiation JSON',async()=>{
  for(const carrierLanes of [false,true]){
    let sent;
    const result=await negotiateSession({origin:'https://fixture.test',productID:'yoodesk',session,path:'turn',
      csrfToken:'c'.repeat(16),requestID:'carrier-prepare',carrierLanes,
      fetchImpl:async(_url,init)=>{
        sent=init;return Response.json({v:2,request_id:'carrier-prepare',data:{...session,
          negotiation_generation:'2',lease_version:'2',grant:'isolated-next-grant'}});
      }});
    assert.deepEqual(JSON.parse(sent.body),{expected_negotiation_generation:'1',path:'turn'});
    assert.equal(sent.headers['X-Raccess-Transport-Features'],carrierLanes?'carrier-lanes.v1':undefined);
    assert.equal(result.session_id,session.session_id);assert(Object.isFrozen(result));
  }
});
test('carrier preference cannot be requested for a relay-byte or resume negotiation',async()=>{
  for(const path of ['websocket','resume'])await assert.rejects(negotiateSession({
    origin:'https://fixture.test',productID:'yoodesk',session,path,csrfToken:'c'.repeat(16),
    requestID:'invalid-mode',carrierLanes:true,fetchImpl:()=>{throw new Error('must not send');},
  }),/explicit RTC/);
});
