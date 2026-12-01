import test from 'node:test';
import assert from 'node:assert/strict';
import {createLaneSignaling} from '../packages/transport/carrier-lane-signaling.js';
import {encodeLaneSDP,decodeLaneSDP,encodeCandidateRoute,decodeCandidateRoute} from '../packages/transport/carrier-lane-signal.js';
import {SignalControl} from '../packages/transport/signaling.js';
import {encodeControl,decodeControl} from '../packages/transport/control.js';
const clean='v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
function fixture(){
  const candidates=new Set(),closes=new Set(),sent=[],requests=[];
  return {candidates,closes,sent,requests,closeCalls:0,
    exchangeOffer(description,options){return new Promise((resolve,reject)=>requests.push({description,options,resolve,reject}));},
    sendCandidate(candidate){sent.push(candidate);},
    onCandidate(listener){candidates.add(listener);return ()=>candidates.delete(listener);},
    onClose(listener){closes.add(listener);return ()=>closes.delete(listener);},
    close(){this.closeCalls++;},
    incoming(candidate){for(const listener of [...candidates])listener(candidate);},
  };
}
const options=(role='media',generation='2')=>({role,generation,capabilities:['carrier-lanes.v1']});
const answer=(role='media',generation='2')=>({type:'answer',sdp:encodeLaneSDP(clean,role,generation)});

test('requires explicit negotiated capability without subscribing to shared signaling',()=>{
  const base=fixture();assert.throws(()=>createLaneSignaling(base,{role:'media',generation:'1'}));
  assert.equal(base.closes.size,0);assert.equal(base.requests.length,0);
});
test('buffers bounded local candidates until the exact role answer and preserves input',async()=>{
  const base=fixture(),lane=createLaneSignaling(base,options());
  try{
    const candidate={candidate:'candidate:fixture',usernameFragment:'abcd',sdpMid:'0',sdpMLineIndex:0};
    lane.sendCandidate(candidate);lane.sendCandidate(null);
    const pending=lane.exchangeOffer({type:'offer',sdp:clean});
    assert.equal(base.sent.length,0);
    assert.deepEqual(decodeLaneSDP(base.requests[0].description.sdp),{role:'media',generation:'2',sdp:clean});
    base.requests[0].resolve(answer());assert.deepEqual(await pending,{type:'answer',sdp:clean});
    assert.deepEqual(decodeCandidateRoute(base.sent[0].usernameFragment),{role:'media',generation:'2',usernameFragment:'abcd'});
    assert.equal(candidate.usernameFragment,'abcd');
    lane.sendCandidate({candidate:'candidate:later'});assert.equal(base.sent.length,2);
    assert.equal(decodeCandidateRoute(base.sent[1].usernameFragment).usernameFragment,null);
  }finally{lane.close();}
  assert.equal(base.closeCalls,0);assert.equal(base.closes.size,0);
});
test('shared candidates route by exact role and generation with no cross-role mutation',()=>{
  const base=fixture(),received={};const lanes=[];
  try{
    for(const role of ['interactive','bulk','media']){
      const lane=createLaneSignaling(base,options(role));lanes.push(lane);received[role]=[];
      lane.onCandidate(candidate=>received[role].push(candidate));
    }
    const incoming={candidate:'candidate:fixture',usernameFragment:encodeCandidateRoute('media','2','same')};
    base.incoming(incoming);base.incoming({...incoming,usernameFragment:encodeCandidateRoute('media','1','same')});
    base.incoming({...incoming,usernameFragment:encodeCandidateRoute('interactive','2','same')});
    assert.equal(received.media.length,1);assert.equal(received.interactive.length,1);assert.equal(received.bulk.length,0);
    assert.equal(received.media[0].usernameFragment,'same');assert(incoming.usernameFragment.startsWith('raccess-lane-v1:'));
  }finally{lanes.forEach(lane=>lane.close());}
  assert.equal(base.candidates.size,0);assert.equal(base.closes.size,0);
});
test('local close aborts its request without closing shared signaling or reviving late answers',async()=>{
  const base=fixture(),lane=createLaneSignaling(base,options()),other=createLaneSignaling(base,options('bulk'));
  lane.sendCandidate({candidate:'candidate:queued'});
  const pending=lane.exchangeOffer({type:'offer',sdp:clean});lane.close();
  await assert.rejects(pending);assert(base.requests[0].options.signal.aborted);
  base.requests[0].resolve(answer());await Promise.resolve();assert.equal(base.sent.length,0);
  assert.equal(base.closes.size,1);assert.equal(base.closeCalls,0);other.close();
});
test('wrong role answers fail locally and release listeners without flushing candidates',async()=>{
  const base=fixture(),lane=createLaneSignaling(base,options());
  lane.onCandidate(()=>{});lane.sendCandidate({candidate:'candidate:queued'});
  const pending=lane.exchangeOffer({type:'offer',sdp:clean});base.requests[0].resolve(answer('bulk'));
  await assert.rejects(pending);assert.equal(base.sent.length,0);
  assert.equal(base.candidates.size,0);assert.equal(base.closes.size,0);assert.equal(base.closeCalls,0);
});
test('queue and value bounds close only the local role and keep cleanup resilient',()=>{
  const base=fixture(),lane=createLaneSignaling(base,options());let notified=0;
  lane.onClose(()=>{throw new Error('subscriber fixture failure');});lane.onClose(()=>notified++);
  lane.onCandidate(()=>{});
  for(let i=0;i<64;i++)lane.sendCandidate({candidate:'candidate:fixture'});
  assert.throws(()=>lane.sendCandidate({candidate:'candidate:overflow'}));
  assert.equal(notified,1);assert.equal(base.closes.size,0);assert.equal(base.candidates.size,0);assert.equal(base.closeCalls,0);
  const oversized=createLaneSignaling(base,options());
  assert.throws(()=>oversized.sendCandidate({candidate:'x'.repeat(4097)}));assert.equal(base.closes.size,0);
});
test('user abort cancels only its offer and does not consume a stale response',async()=>{
  const base=fixture(),lane=createLaneSignaling(base,options()),controller=new AbortController();
  const pending=lane.exchangeOffer({type:'offer',sdp:clean},{signal:controller.signal});controller.abort();
  await assert.rejects(pending);assert.equal(base.closes.size,0);assert.equal(base.closeCalls,0);
});
test('pre-aborted and synchronous admission failures leave no orphan request or listener',async()=>{
  const base=fixture(),controller=new AbortController();controller.abort();
  const before=createLaneSignaling(base,options());
  await assert.rejects(before.exchangeOffer({type:'offer',sdp:clean},{signal:controller.signal}));
  assert.equal(base.requests.length,0);assert.equal(base.closes.size,0);
  base.exchangeOffer=()=>{throw new Error('fixture admission failure');};
  const synchronous=createLaneSignaling(base,options());
  await assert.rejects(synchronous.exchangeOffer({type:'offer',sdp:clean}));
  assert.equal(base.closes.size,0);assert.equal(base.closeCalls,0);
});
test('synchronous replay of a malformed candidate still releases its shared subscription',()=>{
  const base=fixture();
  base.onCandidate=listener=>{
    base.candidates.add(listener);listener({candidate:'candidate:fixture',usernameFragment:'legacy'});
    return ()=>base.candidates.delete(listener);
  };
  const lane=createLaneSignaling(base,options());lane.onCandidate(()=>{});
  assert.equal(base.candidates.size,0);assert.equal(base.closes.size,0);assert.equal(base.closeCalls,0);
});
test('three role adapters use the existing SignalControl envelope and keep authorization generation distinct',async()=>{
  class Wire extends EventTarget {
    protocol='raccess.signal.v2';readyState=1;bufferedAmount=0;frames=[];closeCalls=0;
    send(text){
      const message=decodeControl(text);this.frames.push(message);
      if(message.type==='offer'){
        const route=decodeLaneSDP(message.payload.sdp);
        const reply={...message,type:'answer',payload:{sdp:encodeLaneSDP(route.sdp,route.role,route.generation),negotiation_generation:'1'}};
        queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data:encodeControl(reply)})));
      }
    }
    close(){this.closeCalls++;this.readyState=3;}
  }
  const wire=new Wire(),base=new SignalControl(wire,{connectionGeneration:'1',sessionID:'session',negotiationGeneration:'1'});
  const roles=['interactive','bulk','media'],lanes=roles.map(role=>createLaneSignaling(base,options(role))),received={};
  try{
    for(let i=0;i<roles.length;i++){
      received[roles[i]]=[];lanes[i].onCandidate(candidate=>received[roles[i]].push(candidate));
      lanes[i].sendCandidate({candidate:'candidate:local',usernameFragment:'same'});
    }
    const answers=await Promise.all(lanes.map(lane=>lane.exchangeOffer({type:'offer',sdp:clean})));
    assert(answers.every(value=>value.sdp===clean));
    assert.equal(wire.frames.filter(frame=>frame.type==='offer').length,3);
    assert.equal(wire.frames.filter(frame=>frame.type==='ice_candidate').length,3);
    assert(wire.frames.every(frame=>frame.payload.negotiation_generation==='1'));
    for(const role of roles){
      const message={v:2,type:'ice_candidate',request_id:'remote-'+role,connection_generation:'1',session_id:'session',
        payload:{candidate:{candidate:'candidate:remote',usernameFragment:encodeCandidateRoute(role,'2','same')},negotiation_generation:'1'}};
      wire.dispatchEvent(new MessageEvent('message',{data:encodeControl(message)}));
      assert.equal(received[role].length,1);assert.equal(received[role][0].usernameFragment,'same');
    }
    lanes[2].close();assert.equal(wire.readyState,1);assert.equal(wire.closeCalls,0);
  }finally{lanes.forEach(lane=>lane.close());base.close();}
  assert.equal(wire.closeCalls,1);
});
