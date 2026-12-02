import {connectResumableSession} from './resume-session.js';
import {connectRTC,ConnectivityError} from './rtc.js';
import {connectMuxCarrier} from './lane-mux-carrier.js';
import {openMediaSocket} from './media-socket.js';
import {jitterDelay} from './drain-poller.js';
let nextMediaPublication=0;

// Logical byte streams survive all carrier changes. WSS readiness, not RTC
// probing, is the startup boundary exposed to business code.
export async function connectFastLaneSession(options,{
  connectResume=connectResumableSession,dialMedia=connectRTC,connectNested=connectMuxCarrier,
}={}) {
  if(!options.capabilities?.includes('carrier-lanes.v1') || !options.capabilities.includes('carrier-lanes.switch.v1') || !options.capabilities.includes('carrier-lanes.resume.v1') ||
      options.policy?.allowWSS!==true || typeof options.prepareICE!=='function')
    throw new TypeError('approved switchable carrier capability required');
  const lifetime=new AbortController();
  const signal=options.signal?AbortSignal.any([options.signal,lifetime.signal]):lifetime.signal;
  const generations={interactive:0n,bulk:0n,media:0n};
  let mediaRefreshTimer;
  let switching;
  let closed=false,busy=false,media=null,stageICE=null,stagePath=null,selectedPath='websocket',lastProbeError,mediaPublication=0;
  const attempts=[];
  const mediaObservers=new Set();
  const publishMedia=()=>{for(const listener of mediaObservers){try{listener();}catch{/* Observers do not own the transport. */}}};
  let autoIceBusy=false,autoRoleAttempts=0;const autoWaiters=[];
  const record=(path,outcome)=>{attempts.push({path,outcome});if(attempts.length>40)attempts.shift();};
  const rtcOptions=(role,approved=stageICE)=>{
    if(!approved)throw new Error('fresh role ICE approval required');
    const generation=String(++generations[role]);
    if(generations[role]>0xffffffffffffffffn)throw new RangeError('carrier generation exhausted');
    return {...options,...approved,signal,enableMedia:role==='media',
      carrierLane:{role,generation,capabilities:options.capabilities}};
  };
  const acquireAuto=attemptSignal=>new Promise((resolve,reject)=>{
    if(closed){reject(new Error('carrier group closed'));return;}
    if(attemptSignal.aborted){reject(attemptSignal.reason);return;}
    const cancel=()=>{const index=autoWaiters.indexOf(grant);if(index>=0)autoWaiters.splice(index,1);reject(attemptSignal.reason);};
    const grant=()=>{
      attemptSignal.removeEventListener('abort',cancel);
      autoIceBusy=true;let released=false;
      resolve(()=>{if(released)return;released=true;autoIceBusy=false;autoWaiters.shift()?.();});
    };
    if(!autoIceBusy)grant();
    else if(autoWaiters.length<2){autoWaiters.push(grant);attemptSignal.addEventListener('abort',cancel,{once:true});}
    else reject(new Error('carrier approval queue full'));
  });
  const prepareRole=async(role,path,attemptSignal=signal)=>{
    const preparationSignal=attemptSignal===signal?signal:AbortSignal.any([signal,attemptSignal]);
    preparationSignal.throwIfAborted();
    if(path==='websocket')return options;
    if(stageICE){if(path!==stagePath)throw new ConnectivityError('carrier stage path changed');return rtcOptions(role);}
    if(busy)throw new ConnectivityError('carrier group switch in progress');
    const release=await acquireAuto(preparationSignal);
    autoRoleAttempts++;
    let disposed=false;
    const disposeCarrier=()=>{
      if(disposed)return;
      disposed=true;
      autoRoleAttempts--;
      release();
    };
    try {
      preparationSignal.throwIfAborted();
      const approved=await options.prepareICE(path,{signal:preparationSignal});
      preparationSignal.throwIfAborted();
      const prepared=rtcOptions(role,approved);
      const signaling=prepared.signaling;
      if(signaling)prepared.signaling={...signaling,async exchangeOffer(...args){
        const answer=await signaling.exchangeOffer(...args);
        // Native snapshots the approved ICE configuration before answering the offer.
        release();
        return answer;
      }};
      return {...prepared,disposeCarrier};
    }catch(error){disposeCarrier();throw error;}
  };
  // Recovery can try WSS independently. A fresh RTC probe must wait for
  // the current switch's ICE stage to release the shared signaling control.
  const runRTCRecovery=async attempt=>{
    while(busy)await switching.catch(()=>{});
    return attempt();
  };
  const main=await connectResume({...options,signal,autoProbe:false,probeFallback:false,runRTCRecovery,
    onSessionClose:()=>lifetime.abort(),
    prepareCarrier:(path,{signal})=>prepareRole('interactive',path,signal)});
  signal.throwIfAborted();
  let bulk,bulkFailure;
  const bulkWaiters=new Set();
  // Authorization allows one bulk mux. Keep it alive through repeated carrier outages.
  const bulkReady=connectResume({...options,signal,autoProbe:false,probeFallback:false,retryBootstrap:true,retryRecovery:true,runRTCRecovery,
    onRecoveryFailed:undefined,
    relayConnector:value=>connectNested({...value,parent:main}),
    prepareCarrier:(path,{signal})=>prepareRole('bulk',path,signal)}).then(link=>{
      if(closed){link.close();throw new Error('carrier group closed');}
      bulk=link;return link;
    });
  void bulkReady.then(
    link=>{for(const finish of bulkWaiters)finish(null,link);},
    error=>{bulkFailure=error;for(const finish of bulkWaiters)finish(error);},
  );
  // When bulk binds after the initial probe, align it with the interactive path.
  const bulkAlignment=bulkReady.then(async()=>{
    await switching?.catch(()=>{});
    if(!closed&&main.path!=='websocket'&&bulk.path==='websocket')
      await switchTransport(main.path);
  }).catch(()=>{});
  function clearMedia() {
    clearTimeout(mediaRefreshTimer);
    const previous=media;
    media=null;
    previous?.close();
  }
  const close=()=>{if(closed)return;closed=true;lifetime.abort();clearMedia();bulk?.close();main.close();mediaObservers.clear();};
  signal.addEventListener('abort',close,{once:true});
  if(signal.aborted){close();signal.throwIfAborted();}
  async function replaceMedia(path,options) {
    const validateLanePair=pair=>{
      if(path==='turn' ? pair.local!=='relay'||pair.remote!=='relay' : pair.local==='relay'||pair.remote==='relay')
        throw new ConnectivityError('unexpected selected media ICE path');
    };
    const link=await dialMedia({...options,validateLanePair,timeoutMs:path==='turn'?35000:undefined});
    try {
      validateLanePair(await link.selectedPair());
      options.signal.throwIfAborted();
      if(!Number.isSafeInteger(nextMediaPublication+1))throw new RangeError('media publication exhausted');
    }catch(error){link.close();throw error;}
    mediaPublication=++nextMediaPublication;
    link.mediaPeer.carrierGeneration=mediaPublication;
    const previous=media;
    media=link;selectedPath=path;
    clearTimeout(mediaRefreshTimer);
    const expiry=options.turnCredentialExpiresAt;
    if(path==='turn'&&Number.isFinite(expiry))scheduleMediaRefresh(link,expiry);
    previous?.close();
    publishMedia();
  }

  function scheduleMediaRefresh(peer,expiry,retry=false) {
    const delay=retry?jitterDelay(5000):Math.max(0,expiry-Date.now()-75000);
    mediaRefreshTimer=setTimeout(async()=>{
      if(closed||media!==peer)return;
      if(busy){scheduleMediaRefresh(peer,expiry,true);return;}
      const attemptSignal=AbortSignal.any([signal,AbortSignal.timeout(35000)]);
      let approved;
      try {
        approved=await prepareRole('media','turn',attemptSignal);
        if(!Number.isFinite(approved.turnCredentialExpiresAt)||approved.turnCredentialExpiresAt<=expiry)
          throw new ConnectivityError('replacement media TURN credentials not yet available');
        await replaceMedia('turn',{...approved,signal:attemptSignal});
      }catch{
        if(!closed&&media===peer)scheduleMediaRefresh(peer,expiry,true);
      }finally{approved?.disposeCarrier?.();}
    },delay);
  }

  function switchTransport(path) {
    if(busy||autoIceBusy||autoRoleAttempts)return Promise.reject(new Error('carrier switch busy'));
    switching=switchGroup(path);
    return switching;
  }

  async function switchGroup(path) {
    if(path==='ws'||path==='wss')path='websocket';
    if(!['stun','turn','websocket'].includes(path)||path==='turn'&&options.policy.allowTURN!==true)
      throw new TypeError('unapproved carrier path');
    if(closed)throw new Error('carrier group closed');
    busy=true;
    try {
      const files=bulk;
      const rolesAttached=main.attached&&(!files||files.attached);
      if(rolesAttached&&path===main.path&&(!files||path===files.path)&&
          (path==='websocket'?!media:media?.mediaPeer?.available&&selectedPath===path))return;
      if(path==='websocket') {
        // The nested fallback then follows a real WSS canonical carrier.
        await main.switchTo(path);await files?.switchTo(path);
        clearMedia();selectedPath=path;publishMedia();record(path,'connected');return;
      }
      stageICE=await options.prepareICE(path,{signal});
      stagePath=path;
      signal.throwIfAborted();
      const settled=await Promise.allSettled([
        main.switchTo(path),files?.switchTo(path),replaceMedia(path,rtcOptions('media')),
      ]);
      const failure=settled.find(value=>value.status==='rejected');
      if(failure){record(path,'failed');throw failure.reason;}
      record(path,'connected');
    }finally{busy=false;stageICE=null;stagePath=null;}
  }
  function waitForBulk(requestSignal) {
    if(bulk)return Promise.resolve(bulk);
    if(bulkFailure)return Promise.reject(bulkFailure);
    if(bulkWaiters.size>=256)return Promise.reject(new Error('bulk startup request limit'));
    const waitSignal=AbortSignal.any([signal,AbortSignal.timeout(30000),...(requestSignal?[requestSignal]:[])]);
    return new Promise((resolve,reject)=>{
      waitSignal.throwIfAborted();
      const finish=(error,link)=>{
        bulkWaiters.delete(finish);
        waitSignal.removeEventListener('abort',abort);
        if(error)reject(error);else resolve(link);
      };
      const abort=()=>finish(waitSignal.reason);
      bulkWaiters.add(finish);
      waitSignal.addEventListener('abort',abort,{once:true});
    });
  }

  const http=Object.create(main.http);
  http.request=(input,init)=>{
    const role=init?.raccessLane??'interactive';
    if(!['interactive','bulk'].includes(role))return Promise.reject(new TypeError('HTTP lane invalid'));
    if(role==='interactive')return main.http.request(input,init);
    const requestSignal=init?.signal===undefined&&input instanceof Request?input.signal:init?.signal;
    return waitForBulk(requestSignal).then(link=>link.http.request(input,init));
  };
  record('websocket','connected');
  const background=Promise.resolve().then(async()=>{
    try{await switchTransport('stun');}
    catch(error){
      if(!closed&&error instanceof ConnectivityError&&options.policy.allowTURN){
        try{await switchTransport('turn');return;}catch(next){lastProbeError=next;}
      }else lastProbeError=error;
      try{options.onProbeError?.(lastProbeError);}catch{/* Diagnostics never close the working WSS stream. */}
    }
  }).then(async()=>{
    if(closed||main.path==='websocket')return;
    try {
      await waitForBulk();
      await bulkAlignment;
    }catch{/* The interactive probe is usable even when bulk bootstrap times out. */}
  });
  async function readPath(path,readPair,isCurrent) {
    if(!isCurrent())return ()=>({path:null});
    try {
      const pair=await readPair();
      return ()=>isCurrent()?{...pair,path}:{path:null};
    }catch(error){
      return ()=>{
        if(isCurrent())throw error;
        return {path:null};
      };
    }
  }

  function readReliable(link) {
    const path=link.path,generation=link.carrierGeneration;
    return readPath(path,()=>link.selectedPair(),
      ()=>link.attached&&link.path===path&&link.carrierGeneration===generation);
  }

  return {mode:'carrier-lanes.switch.v1',resumable:true,http,mux:main.mux,leaseVersion:main.leaseVersion,background,switchTransport,close,
    onMediaChange(listener){
      if(typeof listener!=='function')throw new TypeError('media listener required');
      if(closed)throw new Error('carrier group closed');
      if(mediaObservers.size>=16)throw new Error('media listener limit');
      mediaObservers.add(listener);return ()=>mediaObservers.delete(listener);
    },
    get path(){return main.path;},get mediaAvailable(){return media?.mediaPeer?.available===true;},
    get mediaGeneration(){return mediaPublication;},
    get attempts(){return attempts;},
    selectedPair:()=>main.selectedPair(),
    async selectedPairs(){
      const files=bulk,peer=media;
      const nested=files?.attached&&files.path==='websocket';
      const bulkGeneration=files?.carrierGeneration;
      const mediaState=peer?.mediaPeer?.available
        ? readPath(selectedPath,()=>peer.selectedPair(),()=>media===peer&&peer.mediaPeer.available)
        : null;
      const [finishInteractive,finishBulk,finishMedia]=await Promise.all([
        readReliable(main),
        files&&!nested?readReliable(files):null,
        mediaState,
      ]);
      const interactive=finishInteractive();
      const bulkLane=nested&&files.attached&&files.path==='websocket'&&
          files.carrierGeneration===bulkGeneration&&interactive.path
        ? {...interactive,via:'interactive'}:finishBulk?.()??{path:null};
      const mediaLane=finishMedia?.()??(media?.mediaPeer?.available?{path:null}:{
        local:interactive.local,remote:interactive.remote,path:interactive.path,reliable:true,
      });
      return {interactive,bulk:bulkLane,media:mediaLane};
    },
    openSocket:(url,protocols)=>openMediaSocket(main.http,url,protocols,media?.mediaPeer),
  };
}
