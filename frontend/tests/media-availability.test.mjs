import test from 'node:test';
import assert from 'node:assert/strict';
import {connectPreferred} from '../packages/transport/preferred.js';
import {installShim} from '../packages/transport/shim.js';

test('late Native media capability remains live through transport selection and the iframe shim',async()=>{
  let available=false;
  const context={origin:'https://device.example',pathPrefix:'/desk/webclient/',sessionID:'session',capability:'desk',targetID:'local',generation:'1'};
  const link=await connectPreferred({context,policy:{allowTURN:false,allowWSS:false},
    prepare:async()=>({context,configuration:{iceTransportPolicy:'all',iceServers:[]}}),
    dial:async()=>({http:{context},get mediaAvailable(){return available;},selectedPair:async()=>({local:'host',remote:'host'}),close(){}})});
  const global={WebSocket:class {},fetch(){}};
  const original=global.WebSocket,remove=installShim(link,{global});
  try {
    assert.equal(global.WebSocket.mediaAvailable,false);
    available=true;assert.equal(global.WebSocket.mediaAvailable,true);
    available=false;assert.equal(global.WebSocket.mediaAvailable,false);
  } finally {remove();await link.close();}
  assert.equal(global.WebSocket,original);
});
