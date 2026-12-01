import {connectRTC} from './rtc.js';
import {openMediaSocket} from './media-socket.js';
import {CARRIER_LANES_CAPABILITY, encodeLaneBinding, CARRIER_LANES_PROTOCOL} from './carrier-lanes.js';
import {connectInteractiveRecovery} from './carrier-lane-resume.js';

// One authorization and shared signaling, with independent SCTP associations.
// A failed business request is never replayed on a different lane.
export async function connectLaneSession(options, dial = connectRTC) {
  const {capabilities, generations = {interactive:'1',bulk:'1',media:'1'}, signal} = options;
  if (!Array.isArray(capabilities) || !capabilities.includes(CARRIER_LANES_CAPABILITY))
    throw new TypeError('negotiated carrier lanes required');
  const roles = ['interactive','bulk','media'];
  for (const role of roles) encodeLaneBinding({protocol:CARRIER_LANES_PROTOCOL,kind:'bind',role,generation:generations[role]});
  signal?.throwIfAborted();
  const abort = new AbortController(), links = new Map();
  let closed = false, firstFailure;
  const close = () => {
    if (closed) return;closed = true;
    signal?.removeEventListener('abort', close);
    abort.abort(new Error('carrier session closed'));
    for (const link of links.values()) { try { link.close(); } catch { /* Close the remaining peers too. */ } }
  };
  signal?.addEventListener('abort', close, {once:true});
  const results = await Promise.allSettled(roles.map(async role => {
    try {
      const link = role === 'interactive' && capabilities.includes('carrier-lanes.resume.v1')
        ? await connectInteractiveRecovery({...options,signal:abort.signal,generation:generations[role]})
        : await dial({...options,signal:abort.signal,enableMedia:role === 'media',
          mediaRecoveryProfile:options.mediaRecoveryProfile || 'dependency2',carrierLane:{role,generation:generations[role],capabilities}});
      if (closed) { link.close();throw abort.signal.reason; }
      links.set(role,link);return link;
    } catch (error) {
      firstFailure ??= error;
      const known = ['carrier answer scope','carrier candidate bounds','carrier ICE fragment','control message violates v2 schema',
        'carrier SDP size or framing','carrier SDP lines','carrier SDP media scope','carrier SDP role marker',
        'carrier SDP role case','carrier SDP role version','carrier session closed','carrier bootstrap closed',
        'carrier binding deadline exceeded','ICE connection deadline exceeded','signaling request timed out',
        'carrier lane signaling closed','shared signaling closed','carrier offer aborted','RTC connection closed',
        'signaling closed by caller','signaling connection closed','remote signaling terminated','signaling aborted',
        'lease maintenance stopped','signaling lease already maintained'];
      try { options.onDiagnostic?.({phase:'lane-failure',role,
        errorName:['Error','TypeError','RangeError','InvalidAccessError','OperationError','AbortError'].includes(error?.name)?error.name:'other',
        reason:known.includes(error?.message)?error.message:'unclassified'}); } catch { /* Diagnostics must not interrupt cleanup. */ }
      close();throw error;
    }
  }));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw signal?.aborted ? signal.reason : firstFailure;
  // The dial signal bounds startup; established peers outlive the selection deadline.
  signal?.removeEventListener('abort', close);
  const interactive = links.get('interactive'), bulk = links.get('bulk'), media = links.get('media');
  const http = Object.create(interactive.http);
  http.request = (input, init) => {
    if (closed) return Promise.reject(new Error('carrier session closed'));
    const role = init?.raccessLane ?? 'interactive';
    if (!['interactive','bulk'].includes(role)) return Promise.reject(new TypeError('HTTP lane invalid'));
    return (role === 'bulk' ? bulk : interactive).http.request(input,init);
  };
  return {
    http, mux:interactive.mux, leaseVersion:interactive.leaseVersion,
    get mediaAvailable() { return media.mediaPeer.available; },
    openSocket(url, protocols) { return openMediaSocket(interactive.http,url,protocols,media.mediaPeer); },
    selectedPair: () => interactive.selectedPair(),
    async selectedPairs() { return Object.fromEntries(await Promise.all(roles.map(async role => {
      const link = links.get(role);
      return [role,{...await link.selectedPair(),...(typeof link.path === 'string' ? {path:link.path} : {})}];
    }))); },
    close,
  };
}
