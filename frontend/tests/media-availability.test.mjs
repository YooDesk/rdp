import test from 'node:test';
import assert from 'node:assert/strict';
import {connectPreferred} from '../packages/transport/preferred.js';
import {installShim} from '../packages/transport/shim.js';

test('shim forwards media readiness and unsubscribes when removed',()=>{
  let notify,removed=0,events=0;
  const global=Object.assign(new EventTarget(),{WebSocket:class {},fetch(){},Event});
  global.addEventListener('transportmediachange',()=>events++);
  const link={http:{context:{origin:'https://device.example',pathPrefix:'/desk/'}},
    onMediaChange(listener){notify=listener;return ()=>{removed++;notify=null;};}};
  const remove=installShim(link,{global});notify();assert.equal(events,1);
  remove();assert.equal(removed,1);assert.equal(notify,null);
});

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
