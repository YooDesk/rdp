import {connectResumableSession} from './resume-session.js';

// Resume only transport bytes. The original bound mux and business requests
// survive carrier loss; bulk and media keep their own connections.
export async function connectInteractiveRecovery(options, connect = connectResumableSession) {
  if (!options.capabilities?.includes('carrier-lanes.v1') ||
      !options.capabilities?.includes('carrier-lanes.resume.v1') ||
      options.lanePolicy?.allowWSS !== true || typeof options.requestLaneRelay !== 'function')
    throw new TypeError('approved lane recovery required');
  const initialRTCPath = options.configuration?.iceTransportPolicy === 'relay' ? 'turn' : 'stun';
  if (initialRTCPath === 'turn' && options.lanePolicy.allowTURN !== true)
    throw new TypeError('approved initial RTC path required');
  await options.requestLaneRelay({signal:options.signal});
  options.signal?.throwIfAborted();
  let probeFailure;
  const link = await connect({context:options.context,grant:options.grant,signal:options.signal,
    // The outer selector owns fresh TURN/WSS approval. Do not turn an initial
    // connectivity failure into an unapproved inner mixed-ICE request.
    policy:options.lanePolicy,initialRTCPath,probeFallback:false,
    onProbeError(error) { probeFailure = error; },
    async prepareCarrier(path) {
      if (path === 'websocket') return {url:options.url,deviceBind:options.deviceBind,getGrant:options.getGrant};
      // Never borrow ICE credentials from a different authorized path.
      if (path !== initialRTCPath) throw new TypeError('fresh lane carrier approval required');
      return {...options,enableMedia:false,mediaRecoveryProfile:'dependency2',
        carrierLane:{role:'interactive',generation:options.generation,capabilities:options.capabilities}};
    }});
  try {
    await link.background;
    options.signal?.throwIfAborted();
    if (link.path !== initialRTCPath) throw probeFailure ?? new Error('initial interactive RTC carrier unavailable');
    return link;
  } catch (error) { link.close();throw error; }
}
