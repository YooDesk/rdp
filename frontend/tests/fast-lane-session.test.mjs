import test from 'node:test';
import assert from 'node:assert/strict';
import {connectFastLaneSession} from '../packages/transport/fast-lane-session.js';
import {ConnectivityError} from '../packages/transport/rtc.js';

function fixture(prepareICE=async()=>({configuration:{}})) {
  const calls=[],requests=[],closed=[],mediaCalls=[];
  const context={sessionID:'original',generation:'1',capability:'desktop',targetID:'screen'};
  const options={context,grant:'same-grant',capabilities:['carrier-lanes.v1','carrier-lanes.resume.v1','carrier-lanes.switch.v1'],
    policy:{allowWSS:true,allowTURN:true},prepareICE};
  const connectResume=async value=>{
    const role=calls.length?'bulk':'interactive';calls.push(value);
    let path='websocket';
    return {mux:{role},leaseVersion:'1',get path(){return path;},
      http:{request(input,init){requests.push({role,input,body:init?.body});return Promise.resolve(role);}},
      async switchTo(next){if(next!=='websocket')await value.prepareCarrier(next,{signal:value.signal});path=next;},
      selectedPair:async()=>({local:path==='turn'?'relay':path==='websocket'?'websocket':'host',remote:path==='turn'?'relay':path==='websocket'?'websocket':'host'}),
      close(){closed.push(role);}};
  };
  const dialMedia=async value=>{
    mediaCalls.push(value);let open=true;
    return {mediaPeer:{get available(){return open;}},selectedPair:async()=>({local:'host',remote:'host'}),close(){open=false;closed.push('media');}};
  };
  return {calls,requests,closed,mediaCalls,options,deps:{connectResume,dialMedia},context};
}

test('WSS business is returned while RTC preparation is blocked',async()=>{
  let release;
  const f=fixture(()=>new Promise(resolve=>{release=resolve;}));
  const link=await connectFastLaneSession(f.options,f.deps);
  assert.equal(link.path,'websocket');assert.equal(link.mediaAvailable,false);
  assert.equal(await link.http.request('/first-picture'),'interactive');
  assert.equal(await link.http.request('/first-file',{raccessLane:'bulk'}),'bulk');
  assert(f.calls.every(value=>value.autoProbe===false&&value.context===f.context));
  assert.equal(f.mediaCalls.length,0);
  release({configuration:{}});await link.background;
  assert.equal(link.path,'stun');assert.equal(link.mediaAvailable,true);link.close();
});

test('repeated path changes reuse both logical sessions without replaying business writes',async()=>{
  const f=fixture(),link=await connectFastLaneSession(f.options,f.deps);await link.background;
  const originalMux=link.mux,body=new Uint8Array([1,2,3]);
  await link.http.request('/mutate',{method:'POST',body,raccessLane:'bulk'});
  for(let cycle=0;cycle<5;cycle++)for(const path of ['websocket','turn','stun'])await link.switchTransport(path);
  assert.equal(f.calls.length,2);assert.equal(link.mux,originalMux);
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].body,body);
  const generations=f.mediaCalls.map(value=>BigInt(value.carrierLane.generation));
  assert(generations.every((value,index)=>index===0||value>generations[index-1]));
  assert(f.mediaCalls.every(value=>value.context===f.context&&value.grant==='same-grant'));
  link.close();assert.equal(f.closed.filter(role=>role==='bulk').length,1);
});

test('failed background probes preserve the usable WSS session',async()=>{
  const f=fixture(async()=>{throw new ConnectivityError('fixture unavailable');});
  const link=await connectFastLaneSession(f.options,f.deps);await link.background;
  assert.equal(link.path,'websocket');assert.equal(await link.http.request('/still-working'),'interactive');
  assert.equal(f.calls.length,2);link.close();
});

test('replacement media is published before the retired peer notifies its subscribers',async()=>{
  const f=fixture();let session,observed;
  const dial=f.deps.dialMedia;
  f.deps.dialMedia=async options=>{
    const peer=await dial(options),close=peer.close;
    peer.close=()=>{close();if(session)observed={available:session.mediaAvailable,generation:session.mediaGeneration};};
    return peer;
  };
  session=await connectFastLaneSession(f.options,f.deps);await session.background;
  const previous=session.mediaGeneration;
  await session.switchTransport('turn');
  assert.equal(observed.available,true);assert(observed.generation>previous);
  session.close();
});

test('concurrent switch requests report busy instead of queuing or replaying',async()=>{
  let release,block=false;
  const f=fixture(()=>block?new Promise(resolve=>{release=resolve;}):Promise.resolve({configuration:{}}));
  const link=await connectFastLaneSession(f.options,f.deps);await link.background;block=true;
  const pending=link.switchTransport('turn');await Promise.resolve();
  await assert.rejects(link.switchTransport('websocket'),/busy/);
  assert.equal(await link.http.request('/live-control'),'interactive');
  release({configuration:{}});await pending;link.close();
});

test('switch support never invents WSS or TURN permissions',async()=>{
  const f=fixture();await assert.rejects(connectFastLaneSession({...f.options,policy:{allowWSS:false}},f.deps),/approved/);
  const link=await connectFastLaneSession({...f.options,policy:{allowWSS:true,allowTURN:false}},f.deps);await link.background;
  await assert.rejects(link.switchTransport('turn'),/unapproved/);link.close();
});
