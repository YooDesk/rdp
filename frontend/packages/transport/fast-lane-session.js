import {connectResumableSession} from './resume-session.js';
import {connectRTC,ConnectivityError} from './rtc.js';
import {connectMuxCarrier} from './lane-mux-carrier.js';
import {openMediaSocket} from './media-socket.js';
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
  let closed=false,busy=false,media=null,stageICE=null,stagePath=null,selectedPath='websocket',lastProbeError,mediaPublication=0;
  const attempts=[];
  const mediaObservers=new Set();
  const publishMedia=()=>{for(const listener of mediaObservers){try{listener();}catch{/* Observers do not own the transport. */}}};
  let autoIceBusy=false;const autoWaiters=[];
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
    if(path==='websocket')return options;
    if(stageICE){if(path!==stagePath)throw new ConnectivityError('carrier stage path changed');return rtcOptions(role);}
    if(busy)throw new ConnectivityError('carrier group switch in progress');
    const release=await acquireAuto(attemptSignal);
    try {
      attemptSignal.throwIfAborted();
      const approved=await options.prepareICE(path,{signal:attemptSignal});
      return {...rtcOptions(role,approved),disposeCarrier:release};
    }catch(error){release();throw error;}
  };
  const main=await connectResume({...options,signal,autoProbe:false,probeFallback:false,
    prepareCarrier:(path,{signal})=>prepareRole('interactive',path,signal)});
  let bulk;
  const bulkReady=connectResume({...options,signal,autoProbe:false,probeFallback:false,
    relayConnector:value=>connectNested({...value,parent:main}),
    prepareCarrier:(path,{signal})=>prepareRole('bulk',path,signal)}).then(link=>{
      if(closed){link.close();throw new Error('carrier group closed');}
      bulk=link;return link;
    });
  // Startup is allowed to finish while the small independent bulk bind is in
  // flight. A failed bind fails its own requests instead of replaying them.
  bulkReady.catch(()=>{});
  const close=()=>{if(closed)return;closed=true;lifetime.abort();media?.close();bulk?.close();main.close();mediaObservers.clear();};
  signal.addEventListener('abort',close,{once:true});
  async function switchTransport(path) {
    if(path==='ws'||path==='wss')path='websocket';
    if(!['stun','turn','websocket'].includes(path)||path==='turn'&&options.policy.allowTURN!==true)
      throw new TypeError('unapproved carrier path');
    if(closed)throw new Error('carrier group closed');
    if(busy||autoIceBusy)throw new Error('carrier switch busy');
    busy=true;
    try {
      const files=await bulkReady;
      if(path===main.path&&path===files.path&&(path==='websocket'?!media:media?.mediaPeer?.available&&selectedPath===path))return;
      if(path==='websocket') {
        // The nested fallback then follows a real WSS canonical carrier.
        await main.switchTo(path);await files.switchTo(path);
        media?.close();media=null;selectedPath=path;publishMedia();record(path,'connected');return;
      }
      stageICE=await options.prepareICE(path,{signal});
      stagePath=path;
      signal.throwIfAborted();
      const mediaOptions=rtcOptions('media');
      const settled=await Promise.allSettled([
        main.switchTo(path),files.switchTo(path),dialMedia(mediaOptions).then(link=>{
          if(closed){link.close();throw new Error('carrier group closed');}
          if(!Number.isSafeInteger(nextMediaPublication+1)){link.close();throw new RangeError('media publication exhausted');}
          mediaPublication=++nextMediaPublication;
          link.mediaPeer.carrierGeneration=mediaPublication;
          const previous=media;
          media=link;selectedPath=path;
          previous?.close();
          publishMedia();
        }),
      ]);
      const failure=settled.find(value=>value.status==='rejected');
      if(failure){record(path,'failed');throw failure.reason;}
      record(path,'connected');
    }finally{busy=false;stageICE=null;stagePath=null;}
  }
  const http=Object.create(main.http);
  http.request=(input,init)=>{
    const role=init?.raccessLane??'interactive';
    if(!['interactive','bulk'].includes(role))return Promise.reject(new TypeError('HTTP lane invalid'));
    return role==='bulk'?bulkReady.then(link=>link.http.request(input,init)):main.http.request(input,init);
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
  });
  return {mode:'carrier-lanes.switch.v1',http,mux:main.mux,leaseVersion:main.leaseVersion,background,switchTransport,close,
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
      const files=await bulkReady;
      const mainPair=await main.selectedPair();
      const filesPair=await files.selectedPair();
      return {interactive:{...mainPair,path:main.path},bulk:{...filesPair,
        path:files.path==='websocket'?main.path:files.path,...(files.path==='websocket'?{via:'interactive'}:{})},
        media:media?.mediaPeer?.available?{...await media.selectedPair(),path:selectedPath}:{local:mainPair.local,remote:mainPair.remote,path:main.path,reliable:true}};
    },
    openSocket:(url,protocols)=>openMediaSocket(main.http,url,protocols,media?.mediaPeer),
  };
}
