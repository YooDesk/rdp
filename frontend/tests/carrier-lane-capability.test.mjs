import test from 'node:test';
import assert from 'node:assert/strict';
import {SignalControl} from '../packages/transport/signaling.js';
import {encodeControl} from '../packages/transport/control.js';
import {signalSubprotocols} from '../packages/transport/protocols.js';
class Socket extends EventTarget {
  protocol = 'raccess.signal.carrier-lanes.v1';readyState = 1;bufferedAmount = 0;
  close() { this.readyState = 3; }
  receive(features, session = 'session') {
    this.dispatchEvent(new MessageEvent('message',{data:encodeControl({v:2,type:'session_accept',request_id:'native-accept',
      connection_generation:'1',session_id:session,payload:{features}})}));
  }
}
const binding = {connectionGeneration:'1',sessionID:'session',negotiationGeneration:'1',carrierLanes:true};
test('versioned signaling requires explicit selection and authenticated capability confirmation',async()=>{
  assert.deepEqual(signalSubprotocols('1'),['raccess.signal.v2','raccess.negotiation.1']);
  assert.equal(signalSubprotocols('1',{carrierLanes:true})[0],'raccess.signal.carrier-lanes.v1');
  assert.throws(()=>new SignalControl(new Socket(),{...binding,carrierLanes:false}));
  const socket = new Socket(), control = new SignalControl(socket,binding);
  try {
    const waiting = control.waitForLaneFeatures();
    socket.receive(['carrier-lanes.v1']);
    const features = await waiting;
    assert.deepEqual(features,['carrier-lanes.v1']);assert.equal(Object.isFrozen(features),true);
  } finally {control.close();}
});
test('missing capability, foreign session and replay cannot enable roles',async()=>{
  for (const [features,session] of [[[],'session'],[['carrier-lanes.v1'],'foreign']]) {
    const socket = new Socket(), control = new SignalControl(socket,binding);
    const waiting = control.waitForLaneFeatures();socket.receive(features,session);
    await assert.rejects(waiting);assert.equal(socket.readyState,3);
  }
  const socket = new Socket(), control = new SignalControl(socket,binding);
  socket.receive(['carrier-lanes.v1']);socket.receive(['carrier-lanes.v1']);
  await assert.rejects(control.waitForLaneFeatures());
});
