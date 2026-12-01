import {CARRIER_LANES_CAPABILITY} from './carrier-lanes.js';
import {encodeLaneSDP,decodeLaneSDP,encodeCandidateRoute,decodeCandidateRoute} from './carrier-lane-signal.js';

const MAX_CANDIDATES=64,keys=['candidate','sdpMid','sdpMLineIndex','usernameFragment'];
function candidateObject(value){
  const c=typeof value?.toJSON==='function'?value.toJSON():value;
  if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).some(key=>!keys.includes(key))||
    typeof c.candidate!=='string'||c.candidate.length>4096||new TextEncoder().encode(c.candidate).length>4096||
    (c.sdpMid!=null&&(typeof c.sdpMid!=='string'||c.sdpMid.length>256||new TextEncoder().encode(c.sdpMid).length>256))||
    (c.sdpMLineIndex!=null&&(!Number.isInteger(c.sdpMLineIndex)||c.sdpMLineIndex<0||c.sdpMLineIndex>65535)))
    throw new TypeError('carrier candidate bounds');
  return Object.fromEntries(keys.filter(key=>c[key]!==undefined).map(key=>[key,c[key]]));
}

// New-mode caller must supply capabilities received from the authenticated session.
// This adapter cannot authorize a role or create/close the shared signaling socket.
export function createLaneSignaling(signaling,{role,generation,capabilities=[]}){
  if(!Array.isArray(capabilities)||capabilities.length>64||!capabilities.includes(CARRIER_LANES_CAPABILITY)||
    !['exchangeOffer','sendCandidate','onCandidate','onClose'].every(key=>typeof signaling?.[key]==='function'))
    throw new TypeError('negotiated carrier lanes required');
  encodeCandidateRoute(role,generation,null);
  const queued=[],subscriptions=new Set(),closeListeners=new Set();
  let stopped=false,reason,started=false,ready=false,pending=null,rootUnsubscribe=()=>{};
  function stop(error=new Error('carrier lane signaling closed')){
    if(stopped)return;
    stopped=true;reason=error;queued.length=0;
    for(const unsubscribe of [...subscriptions])unsubscribe();
    rootUnsubscribe();rootUnsubscribe=()=>{};
    pending?.abort(error);
    const listeners=[...closeListeners];closeListeners.clear();
    for(const listener of listeners){try{listener(error);}catch{/* Continue cleanup for other subscribers. */}}
  }
  const root=signaling.onClose(error=>stop(error??new Error('shared signaling closed')));
  if(typeof root!=='function'){stop(new TypeError('signaling unsubscribe required'));throw reason;}
  if(stopped)root();else rootUnsubscribe=root;

  return {
    async exchangeOffer(description,options={}){
      if(stopped)throw reason;
      if(started||description?.type!=='offer')throw new TypeError('one carrier offer required');
      const sdp=encodeLaneSDP(description.sdp,role,generation);
      started=true;
      const controller=new AbortController();pending=controller;
      const abort=()=>controller.abort(options.signal?.reason??new Error('carrier offer aborted'));
      let onAbort;
      const aborted=new Promise((_,reject)=>{
        onAbort=()=>reject(controller.signal.reason);
        controller.signal.addEventListener('abort',onAbort,{once:true});
      });
      options.signal?.addEventListener('abort',abort,{once:true});
      try{
        if(options.signal?.aborted)abort();
        // Capture synchronous admission errors as well as asynchronous failure in the abort race.
        const request=new Promise(resolve=>{
          if(controller.signal.aborted)throw controller.signal.reason;
          resolve(signaling.exchangeOffer({type:'offer',sdp},{...options,signal:controller.signal}));
        });
        const answer=await Promise.race([
          request,aborted,
        ]);
        if(stopped)throw reason;
        if(answer?.type!=='answer')throw new TypeError('carrier answer required');
        const parsed=decodeLaneSDP(answer.sdp);
        if(parsed.role!==role||parsed.generation!==generation)throw new TypeError('carrier answer scope');
        ready=true;
        for(const candidate of queued.splice(0))signaling.sendCandidate(candidate);
        return {type:'answer',sdp:parsed.sdp};
      }catch(error){stop(error);throw error;}
      finally{
        controller.signal.removeEventListener('abort',onAbort);
        options.signal?.removeEventListener('abort',abort);
        if(pending===controller)pending=null;
      }
    },
    sendCandidate(value){
      if(stopped)throw reason;
      if(value==null)return;
      try{
        const candidate=candidateObject(value);
        candidate.usernameFragment=encodeCandidateRoute(role,generation,candidate.usernameFragment);
        if(ready)signaling.sendCandidate(candidate);
        else{
          if(queued.length===MAX_CANDIDATES)throw new RangeError('carrier candidate queue limit');
          queued.push(candidate);
        }
      }catch(error){stop(error);throw error;}
    },
    onCandidate(listener){
      if(stopped)throw reason;
      if(typeof listener!=='function'||subscriptions.size>=8)throw new TypeError('bounded carrier candidate listener required');
      let active=true;
      const remove=signaling.onCandidate(value=>{
        if(stopped||!active||value==null)return;
        try{
          const candidate=candidateObject(value),route=decodeCandidateRoute(candidate.usernameFragment);
          if(route.role!==role||route.generation!==generation)return;
          listener({...candidate,usernameFragment:route.usernameFragment});
        }catch(error){stop(error);}
      });
      if(typeof remove!=='function'){stop(new TypeError('signaling unsubscribe required'));throw reason;}
      const unsubscribe=()=>{if(!active)return;active=false;subscriptions.delete(unsubscribe);remove();};
      if(stopped)unsubscribe();else subscriptions.add(unsubscribe);
      return unsubscribe;
    },
    onClose(listener){
      if(typeof listener!=='function'||closeListeners.size>=8)throw new TypeError('bounded carrier close listener required');
      if(stopped){listener(reason);return ()=>{};}
      closeListeners.add(listener);return ()=>closeListeners.delete(listener);
    },
    close(){stop();},
  };
}
