import test from 'node:test';
import assert from 'node:assert/strict';
import {connectFastLaneSession} from '../packages/transport/fast-lane-session.js';
import {ConnectivityError} from '../packages/transport/rtc.js';

function fixture(prepareICE=async path=>({configuration:{iceTransportPolicy:path==='turn'?'relay':'all'}})) {
  const calls=[],requests=[],closed=[],mediaCalls=[];
  const context={sessionID:'original',generation:'1',capability:'desktop',targetID:'screen'};
  const options={context,grant:'same-grant',capabilities:['carrier-lanes.v1','carrier-lanes.resume.v1','carrier-lanes.switch.v1'],
    policy:{allowWSS:true,allowTURN:true},prepareICE};
  const connectResume=async value=>{
    const role=calls.length?'bulk':'interactive';calls.push(value);
    let path='websocket';
    return {mux:{role},leaseVersion:'1',get path(){return path;},attached:true,
      http:{request(input,init){requests.push({role,input,body:init?.body});return Promise.resolve(role);}},
      async switchTo(next){if(next!=='websocket')await value.prepareCarrier(next,{signal:value.signal});path=next;},
      selectedPair:async()=>({local:path==='turn'?'relay':path==='websocket'?'websocket':'host',remote:path==='turn'?'relay':path==='websocket'?'websocket':'host'}),
      close(){closed.push(role);}};
  };
  const dialMedia=async value=>{
    mediaCalls.push(value);let open=true;
    return {mediaPeer:{get available(){return open;}},selectedPair:async()=>{const type=value.configuration.iceTransportPolicy==='relay'?'relay':'host';return {local:type,remote:type};},close(){open=false;closed.push('media');}};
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

test('recovery waits for a failed group switch to release RTC preparation',async()=>{
  let rejectTurn;
  const f=fixture(path=>path==='turn'
    ? new Promise((_resolve,reject)=>{rejectTurn=reject;})
    : Promise.resolve({configuration:{}}));
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    const switching=link.switchTransport('turn');
    const failed=assert.rejects(switching,/TURN unavailable/);
    let resumed=0;
    const waiting=f.calls.map(call=>call.runRTCRecovery(()=>{resumed++;}));
    await Promise.resolve();
    assert.equal(resumed,0);
    rejectTurn(new ConnectivityError('TURN unavailable'));
    await failed;
    await Promise.all(waiting);
    assert.equal(resumed,2);
    assert.equal(link.path,'stun');
  }finally{link.close();}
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
  release({configuration:{iceTransportPolicy:'relay'}});await pending;link.close();
});

test('switch support never invents WSS or TURN permissions',async()=>{
  const f=fixture();await assert.rejects(connectFastLaneSession({...f.options,policy:{allowWSS:false}},f.deps),/approved/);
  const link=await connectFastLaneSession({...f.options,policy:{allowWSS:true,allowTURN:false}},f.deps);await link.background;
  await assert.rejects(link.switchTransport('turn'),/unapproved/);link.close();
});

test('bulk bootstrap does not block transport switching or state and joins when ready',async()=>{
  const f=fixture();
  let resolveBulk;
  const connect=f.deps.connectResume;
  f.deps.connectResume=async options=>{
    if(f.calls.length)await new Promise(resolve=>{resolveBulk=resolve;});
    return connect(options);
  };
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(link.path,'stun');
    assert.deepEqual((await link.selectedPairs()).bulk,{path:null});
    await link.switchTransport('turn');
    const canceled=new AbortController();
    const dropped=link.http.request('/unused',{raccessLane:'bulk',signal:canceled.signal});
    canceled.abort(new Error('request canceled'));
    await assert.rejects(dropped,/request canceled/);
    const file=link.http.request('/file',{raccessLane:'bulk'});
    resolveBulk();
    assert.equal(await file,'bulk');
    assert.deepEqual(f.requests.map(request=>request.input),['/file']);
    await link.background;
    assert.equal((await link.selectedPairs()).bulk.path,'turn');
  }finally{link.close();}
});

test('media keeps its old peer when the candidate selects the wrong ICE path',async()=>{
  const f=fixture();
  const dial=f.deps.dialMedia;
  f.deps.dialMedia=async options=>{
    const peer=await dial(options);
    peer.selectedPair=async()=>({local:'host',remote:'host'});
    return peer;
  };
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    const generation=link.mediaGeneration;
    await assert.rejects(link.switchTransport('turn'),/unexpected selected media ICE path/);
    assert.equal(link.mediaGeneration,generation);
    assert.equal(link.mediaAvailable,true);
    const lanes=await link.selectedPairs();
    assert.equal(lanes.interactive.path,'turn');
    assert.equal(lanes.media.path,'stun');
    assert.deepEqual(f.closed,['media']);
  }finally{link.close();}
});

test('TURN refresh replaces the media peer before the old credentials expire',async({mock})=>{
  mock.timers.enable({apis:['setTimeout','Date'],now:0});
  let turnApprovals=0;
  const f=fixture(async path=>({
    configuration:{iceTransportPolicy:path==='turn'?'relay':'all'},
    turnCredentialExpiresAt:path==='turn'?100000+(turnApprovals++)*100000:undefined,
  }));
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    await link.switchTransport('turn');
    const generation=link.mediaGeneration;
    mock.timers.tick(25000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(turnApprovals,2);
    assert(link.mediaGeneration>generation);
    assert.equal((await link.selectedPairs()).media.path,'turn');
    assert.equal(f.closed.filter(role=>role==='media').length,2);
  }finally{link.close();}
});

test('the default Desk viewer negotiates authorized RTC paths when WSS is denied',async t=>{
  const {connectViewer}=await import('../packages/transport/viewer.js');
  const navigationalGlobals={
    location:new URL('https://example.test/desk/webclient/desk/'),
    addEventListener:()=>{},
    removeEventListener:()=>{},
  };
  for(const [name,value] of Object.entries(navigationalGlobals)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,name,previous);else delete globalThis[name];});
  }
  const requests=[];
  const session={session_id:'session-1234567890',device_id:'device',capability:'desktop',
    target_id:'screen',negotiation_generation:'1',lease_version:'1'};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(!url.endsWith('/negotiate/'))return Response.json({v:2,data:{
      page_id:'page',csrf_token:'token-1234567890',session,policy:{allowWSS:false,allowTURN:true},
    }});
    const path=JSON.parse(options.body).path;
    requests.push([path,options.headers['X-Raccess-Transport-Features']]);
    if(path==='stun')return Response.json({v:2,error:{code:'remote_path_unavailable'}},{status:503});
    return new Response(null,{status:403});
  });
  await assert.rejects(connectViewer('desk'),/session negotiation rejected/);
  assert.deepEqual(requests,[['stun','carrier-lanes.v1'],['turn','carrier-lanes.v1']]);
});

test('selecting the previous path does not hide a lost reliable carrier',async()=>{
  const f=fixture(), sessions=[];
  const connect=f.deps.connectResume;
  f.deps.connectResume=async options=>{
    const link=await connect(options);
    sessions.push(link);
    return link;
  };
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    await link.switchTransport('websocket');
    sessions[0].attached=false;
    let redials=0;
    sessions[0].switchTo=async path=>{
      assert.equal(path,'websocket');
      redials++;
      sessions[0].attached=true;
    };
    await link.switchTransport('websocket');
    assert.equal(redials,1);
  }finally{link.close();}
});

test('state discards candidate statistics collected before a same-path replacement',async()=>{
  const f=fixture(),sessions=[];
  const connect=f.deps.connectResume;
  f.deps.connectResume=async options=>{
    const session=await connect(options);
    sessions.push(session);
    return session;
  };
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    await link.switchTransport('websocket');
    const [main,bulk]=sessions;
    main.carrierGeneration=1;
    main.selectedPair=async()=>{
      main.carrierGeneration=2;
      throw new Error('the previous peer closed while reading stats');
    };
    bulk.selectedPair=async()=>assert.fail('nested bulk uses the interactive snapshot');
    assert.deepEqual(await link.selectedPairs(),{
      interactive:{path:null},bulk:{path:null},
      media:{local:undefined,remote:undefined,path:null,reliable:true},
    });
  }finally{link.close();}
});

test('state rechecks an early role sample after a slower role finishes',async()=>{
  const f=fixture(),sessions=[];
  const connect=f.deps.connectResume;
  f.deps.connectResume=async options=>{
    const session=await connect(options);
    sessions.push(session);
    return session;
  };
  const link=await connectFastLaneSession(f.options,f.deps);
  try {
    await link.background;
    const [main,bulk]=sessions;
    main.carrierGeneration=1;
    main.selectedPair=async()=>({local:'host',remote:'host'});
    let finishBulk;
    bulk.selectedPair=()=>new Promise(resolve=>{finishBulk=resolve;});
    const reading=link.selectedPairs();
    await new Promise(resolve=>setImmediate(resolve));
    main.carrierGeneration=2;
    finishBulk({local:'host',remote:'host'});
    const snapshot=await reading;
    assert.deepEqual(snapshot.interactive,{path:null});
    assert.equal(snapshot.bulk.path,'stun');
  }finally{link.close();}
});

test('an answered automatic RTC offer lets another role prepare ICE before the first channel opens',async()=>{
  const f=fixture();
  f.options.signaling={async exchangeOffer(){return {type:'answer'};}};
  const link=await connectFastLaneSession(f.options,f.deps);
  let first,second;
  try {
    await link.background;
    const signal=AbortSignal.timeout(1000);
    first=await f.calls[0].prepareCarrier('turn',{signal});
    let secondReady=false;
    const next=f.calls[1].prepareCarrier('turn',{signal}).then(value=>{
      secondReady=true;
      return value;
    });
    await Promise.resolve();
    assert.equal(secondReady,false);
    await first.signaling.exchangeOffer({type:'offer'});
    second=await next;
    await assert.rejects(link.switchTransport('websocket'),/busy/);
    second.disposeCarrier();
    await assert.rejects(link.switchTransport('websocket'),/busy/);
  }finally{second?.disposeCarrier();first?.disposeCarrier();link.close();}
});

test('group close cancels queued ICE and discards an approval that arrives late',async()=>{
  let pendingApproval;
  const f=fixture(path=>path==='turn'
    ? new Promise(resolve=>{pendingApproval=resolve;})
    : Promise.resolve({configuration:{iceTransportPolicy:'all'}}));
  const link=await connectFastLaneSession(f.options,f.deps);
  await link.background;
  const signal=new AbortController().signal;
  const current=f.calls[0].prepareCarrier('turn',{signal});
  await Promise.resolve();
  const queued=f.calls[1].prepareCarrier('turn',{signal});
  const currentRejected=assert.rejects(current,{name:'AbortError'});
  const queuedRejected=assert.rejects(queued,{name:'AbortError'});
  link.close();
  await queuedRejected;
  pendingApproval({configuration:{iceTransportPolicy:'relay'}});
  await currentRejected;
  assert.equal(signal.aborted,false);
});
