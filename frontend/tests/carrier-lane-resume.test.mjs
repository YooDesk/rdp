import test from 'node:assert/strict';
import {test as run} from 'node:test';
import {connectInteractiveRecovery} from '../packages/transport/carrier-lane-resume.js';
import {connectPreferred} from '../packages/transport/preferred.js';
import {ConnectivityError} from '../packages/transport/rtc.js';

const options={capabilities:['carrier-lanes.v1','carrier-lanes.resume.v1'],
  lanePolicy:{allowWSS:true,allowTURN:true},configuration:{iceTransportPolicy:'all'},
  context:{sessionID:'original'},grant:'same-grant',generation:'1',url:'/relay',
  deviceBind:{type:'device.bind',token:'same-grant'},signaling:{},requestLaneRelay:async()=>{}};

run('approved bootstrap and both carriers preserve the original logical authorization',async()=>{
  const events=[];
  const link={path:'stun',background:Promise.resolve(),close(){events.push('close');}};
  const result=await connectInteractiveRecovery({...options,requestLaneRelay:async()=>events.push('approved')},async value=>{
    events.push('connect');test.equal(value.context,options.context);test.equal(value.grant,options.grant);
    test.equal(value.probeFallback,false);
    const wss=await value.prepareCarrier('websocket');test.equal(wss.deviceBind,options.deviceBind);
    const rtc=await value.prepareCarrier('stun');test.equal(rtc.signaling,options.signaling);
    test.equal(rtc.enableMedia,false);test.equal(rtc.carrierLane.role,'interactive');
    test.equal(rtc.carrierLane.generation,'1');
    await test.rejects(value.prepareCarrier('turn'),/fresh lane carrier approval/);
    return link;
  });
  test.equal(result,link);test.deepEqual(events,['approved','connect']);
});

run('missing capability or WSS permission fails before any relay admission or dial',async()=>{
  let calls=0;
  for(const override of [{capabilities:['carrier-lanes.v1']},{capabilities:['carrier-lanes.resume.v1']},
    {lanePolicy:{allowWSS:false}}]){
    await test.rejects(connectInteractiveRecovery({...options,...override,requestLaneRelay:async()=>calls++},async()=>calls++),/approved lane recovery/);
  }
  test.equal(calls,0);
});

run('explicit TURN recovery requires TURN approval before admitting WSS and keeps TURN configuration',async()=>{
  const configuration={iceTransportPolicy:'relay'},value={...options,configuration};
  let calls=0;
  await test.rejects(connectInteractiveRecovery({...value,lanePolicy:{allowWSS:true,allowTURN:false},
    requestLaneRelay:async()=>calls++},async()=>calls++),/approved initial RTC path/);
  test.equal(calls,0);
  const link={path:'turn',background:Promise.resolve(),close(){}};
  test.equal(await connectInteractiveRecovery(value,async request=>{
    test.equal(request.initialRTCPath,'turn');
    test.equal((await request.prepareCarrier('turn')).configuration,configuration);
    await test.rejects(request.prepareCarrier('stun'),/fresh lane carrier approval/);
    return link;
  }),link);
});

run('relay admission failure never creates an RTC or business session',async()=>{
  let calls=0;
  await test.rejects(connectInteractiveRecovery({...options,requestLaneRelay:async()=>{throw new Error('denied');}},async()=>calls++),/denied/);
  test.equal(calls,0);
});

run('startup cannot report WSS as successful requested RTC; closes the logical link',async()=>{
  let closed=0;
  await test.rejects(connectInteractiveRecovery(options,async()=>({path:'websocket',background:Promise.resolve(),close(){closed++;}})),/initial interactive RTC/);
  test.equal(closed,1);
});

run('background probe failure is preserved instead of hiding its cause',async()=>{
  const failure=new Error('candidate closed before confirmation');let closed=0;
  await test.rejects(connectInteractiveRecovery(options,async value=>{
    value.onProbeError(failure);
    return {path:'websocket',background:Promise.resolve(),close(){closed++;}};
  }),error=>error===failure);
  test.equal(closed,1);
});

run('abort during background RTC preparation closes the completed logical link',async()=>{
  const controller=new AbortController();let closed=0;
  await test.rejects(connectInteractiveRecovery({...options,signal:controller.signal},async()=>{
    controller.abort(new Error('cancelled'));
    return {path:'stun',background:Promise.resolve(),close(){closed++;}};
  }),/cancelled/);
  test.equal(closed,1);
});

run('failed role RTC stages return to the outer bounded TURN/WSS selector',async()=>{
  const context={origin:'https://fixture.test',pathPrefix:'/yoodesk/webclient/',sessionID:'original',
    capability:'desktop',targetID:'screen',generation:'1'};
  const paths=[];let generation=0,closed=0;
  const link=await connectPreferred({context,policy:options.lanePolicy,
    prepare:async path=>({...options,context:{...context,generation:String(++generation)},
      configuration:{iceTransportPolicy:path==='turn'?'relay':'all',iceServers:[]}}),
    dial:async(path,prepared)=>{
      paths.push(path);
      if(path==='websocket')return {close(){},selectedPair:async()=>({local:'websocket',remote:'websocket'})};
      return connectInteractiveRecovery(prepared,async value=>{
        // The legacy inner fallback would request an unapproved mixed path and
        // mask this connectivity error before the outer selector sees it.
        if(value.probeFallback!==false)await value.prepareCarrier('mixed');
        value.onProbeError(new ConnectivityError('fixture RTC unavailable'));
        return {path:'websocket',background:Promise.resolve(),close(){closed++;}};
      });
    }});
  test.deepEqual(paths,['stun','turn','websocket']);test.equal(closed,2);test.equal(link.path,'websocket');
  await link.close();
});
