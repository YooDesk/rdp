import { dataChannelMux, bindMux } from './channel.js';
import { RemoteHTTP, validateContext } from './http.js';
import { MediaPeer } from './media-peer.js';
import { MediaPeerV2 } from './media-peer-v2.js';
import { mediaProfile } from './media-profile.js';
import { openMediaSocket } from './media-socket.js';
import { createLaneSignaling } from './carrier-lane-signaling.js';
import { bindLaneChannel } from './carrier-lane-bootstrap.js';
import { CARRIER_LANES_PROTOCOL } from './carrier-lanes.js';

export class ConnectivityError extends Error {}

// signaling 由授权控制面提供：exchangeOffer 返回 answer，onCandidate 订阅对端候选。
// 业务 SDK 不接触账号 Cookie/刷新凭据，也不自行补公共 ICE 节点。
export async function connectRTC({
  configuration,
  signaling,
  context,
  grant,
  getGrant,
  acceptCarrier,
  validateLanePair,
  enableMedia = true,
  mediaRecoveryProfile = 'legacy200',
  timeoutMs = 15000,
  onDiagnostic,
  signal,
  carrierLane,
}) {
  validateContext(context);
  const selectedMedia = mediaProfile(mediaRecoveryProfile);
  if (carrierLane?.role === 'media' && (!enableMedia || selectedMedia.version !== 2))
    throw new TypeError('media lane requires dependency2');
  if (!configuration || !signaling || typeof signaling.onClose !== 'function' || timeoutMs <= 0)
    throw new TypeError('explicit RTC configuration and signaling required');
  const pc = new RTCPeerConnection(configuration);
  if (carrierLane) {
    try {
      if (acceptCarrier && (!carrierLane.capabilities?.includes('carrier-lanes.resume.v1') ||
          !(carrierLane.role === 'interactive' || carrierLane.role === 'bulk' && carrierLane.capabilities?.includes('carrier-lanes.switch.v1'))))
        throw new TypeError('negotiated interactive resume carrier required');
      signaling = createLaneSignaling(signaling, carrierLane);
    } catch (error) { pc.close(); throw error; }
  }
  const laneAbort = new AbortController();
  const bootstrap = carrierLane ? pc.createDataChannel(`${CARRIER_LANES_PROTOCOL}:${carrierLane.role}`,
    {ordered:true, protocol:CARRIER_LANES_PROTOCOL}) : null;
  const mediaPeer = enableMedia ? (selectedMedia.version === 2 ? new MediaPeerV2(pc, {profile:mediaRecoveryProfile}) : new MediaPeer(pc, {profile:mediaRecoveryProfile})) : null;
  const started = performance.now();
  const progress = { phase: 'created', local: 0, remote: 0, errors: 0 };
  const snapshot = async (phase) => {
    if (!onDiagnostic) return;
    const report = { phase, elapsed: Math.round(performance.now() - started),
      connection: pc.connectionState || 'unknown', ice: pc.iceConnectionState || 'unknown',
      dtls: pc.sctp?.transport?.state || 'unknown', sctp: pc.sctp?.state || 'unknown',
      channel: channel.readyState || 'unknown',
      local: progress.local, remote: progress.remote, errors: progress.errors, pairs: [] };
    try {
      const stats = await pc.getStats();
      report.pairs = [...stats.values()].filter(s => s.type === 'candidate-pair').slice(0, 32).map(s => ({
        local: stats.get(s.localCandidateId)?.candidateType || 'unknown',
        remote: stats.get(s.remoteCandidateId)?.candidateType || 'unknown',
        state: s.state, requests: s.requestsSent || 0, responses: s.responsesReceived || 0,
        incoming: s.requestsReceived || 0,
      }));
    } catch {}
    onDiagnostic(report);
  };
  pc.addEventListener('icecandidate', e => { if (e.candidate) progress.local++; });
  pc.addEventListener('icecandidateerror', () => { progress.errors++; });
  const label = acceptCarrier ? 'raccess.resume.v1' : 'raccess.data.v2';
  const channel = pc.createDataChannel(label, {
    ordered: true,
    protocol: label + (enableMedia ? mediaPeer.selected.request : ''),
  });
  let resolve;
  let reject;
  let done = false;
  let mux;
  let unsubscribe = () => {};
  let unsubscribeClosed = () => {};
  let unsubscribeLocal = () => {};
  const abort = () => fail(signal.reason);
  const ready = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const cleanup = () => {
    laneAbort.abort(new Error('RTC connection closed'));
    if (carrierLane) signaling.close();
    clearTimeout(timer);
    unsubscribe();
    unsubscribeClosed();
    unsubscribeLocal();
    signal?.removeEventListener('abort', abort);
  };
  const closePeer = () => {
    cleanup();
    mediaPeer?.close();
    pc.close();
  };
  const readSelectedPair = async () => {
    const stats = await pc.getStats();
    const transport = [...stats.values()].find(
      (entry) => entry.type === 'transport' && entry.selectedCandidatePairId,
    );
    const pair = transport && stats.get(transport.selectedCandidatePairId);
    const local = pair && stats.get(pair.localCandidateId);
    const remote = pair && stats.get(pair.remoteCandidateId);
    if (!pair || !local || !remote) return null;
    return {
      local: local.candidateType,
      remote: remote.candidateType,
      protocol: local.protocol || remote.protocol || null,
      relayProtocol: local.relayProtocol || remote.relayProtocol || null,
      rttMs: Number.isFinite(pair.currentRoundTripTime) ? pair.currentRoundTripTime * 1000 : null,
      bytesSent: pair.bytesSent,
      bytesReceived: pair.bytesReceived,
      diagnostics: {
        pairs: [...stats.values()].filter((s) => s.type === 'candidate-pair').slice(0, 64).map((s) => ({
          selected: s.id === pair.id, nominated: !!s.nominated, state: s.state,
          sent: s.bytesSent || 0, received: s.bytesReceived || 0,
          rttMs: Number.isFinite(s.currentRoundTripTime) ? s.currentRoundTripTime * 1000 : null,
        })),
        dataSent: [...stats.values()].filter((s) => s.type === 'data-channel').reduce((sum, s) => sum + (s.bytesSent || 0), 0),
        dataReceived: [...stats.values()].filter((s) => s.type === 'data-channel').reduce((sum, s) => sum + (s.bytesReceived || 0), 0),
      },
    };
  };
  const selectedPair = async () => {
    const deadline = performance.now() + 2500;
    do {
      laneAbort.signal.throwIfAborted();
      const pair = await readSelectedPair();
      laneAbort.signal.throwIfAborted();
      if (pair) return pair;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (performance.now() < deadline);
    throw new ConnectivityError('selected ICE candidate pair unavailable');
  };
  const fail = (error) => {
    if (done) {
      cleanup();
      mux?._close();
      mediaPeer?.close();
      pc.close();
      return;
    }
    void snapshot(progress.phase);
    done = true;
    cleanup();
    channel.close();
    mediaPeer?.close();
    pc.close();
    reject(error);
  };
  const timer = setTimeout(
    () => fail(new ConnectivityError('ICE connection deadline exceeded')),
    timeoutMs,
  );
  const laneReady = bootstrap ? bindLaneChannel(bootstrap, carrierLane, {
    signal:laneAbort.signal, timeoutMs,
    beforeBind:validateLanePair && (async()=>validateLanePair(await selectedPair())),
  }) : Promise.resolve();
  void laneReady.catch(fail);
  bootstrap?.addEventListener('close', () => fail(new ConnectivityError('carrier bootstrap closed')), {once:true});
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) {
    abort();
    return ready;
  }
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed') fail(new ConnectivityError('ICE connection failed'));
  });
  const closeUnsubscribe = signaling.onClose(fail);
  if (typeof closeUnsubscribe !== 'function') {
    fail(new TypeError('signaling close observation must support unsubscribe'));
    return ready;
  }
  unsubscribeClosed = closeUnsubscribe;
  if (done) return ready;
  let remoteSet = false;
  const pending = [];
  let candidateChain = Promise.resolve();
  let candidateCount = 0;
  const candidateUnsubscribe = signaling.onCandidate((candidate) => {
    if (candidate) progress.remote++;
    if (candidate?.candidate?.length > 4096 || ++candidateCount > 64) {
      fail(new RangeError('ICE candidate limit exceeded'));
      return;
    }
    if (!remoteSet) {
      pending.push(candidate);
      return;
    }
    candidateChain = candidateChain.then(() => pc.addIceCandidate(candidate)).catch(fail);
  });
  if (typeof candidateUnsubscribe !== 'function') {
    fail(new TypeError('signaling must support unsubscribe'));
    return ready;
  }
  unsubscribe = candidateUnsubscribe;
  channel.addEventListener(
    'open',
    () => {
      void (async () => {
        if (done) return;
        await laneReady;
        if (done) return;
        void snapshot('connected');
        if (carrierLane?.role === 'media') {
          await mediaPeer.whenAvailable({signal:laneAbort.signal});
          if (done) return;
          done = true;clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          channel.addEventListener('close', closePeer, {once:true});
          resolve({mediaPeer, selectedPair, close:closePeer});
          return;
        }
        if (acceptCarrier) {
          channel.addEventListener('close', closePeer, { once: true });
          await acceptCarrier(channel, selectedPair);
          if (done) return;
          done = true;
          unsubscribe();
          unsubscribeLocal();
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          resolve({ selectedPair, mediaPeer, close: closePeer });
          return;
        }
        mux = dataChannelMux(channel, () => {
          cleanup();
          mediaPeer?.close();
          pc.close();
        });
        // 握手期间可能已经续租；绑定前交接原续租维护，使用已确认的最新 grant。
        const leaseVersion = await bindMux(mux, getGrant ? await getGrant() : grant);
        if (done) {
          mux._close();
          return;
        }
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve({
          mux,
          http: new RemoteHTTP(mux, context),
          get mediaAvailable() { return mediaPeer?.available === true; },
          openSocket(url, protocols) {
            return openMediaSocket(this.http, url, protocols, mediaPeer);
          },
          leaseVersion,
          close() {
            cleanup();
            mux._close();
            mediaPeer?.close();
            pc.close();
          },
          selectedPair,
        });
      })().catch(fail);
    },
    { once: true },
  );
  const trickle = typeof signaling.sendCandidate === 'function';
  let offerSent = false;
  let localCount = 0;
  const localCandidates = [];
  if (trickle) {
    const gathered = ({ candidate }) => {
      if (done && pc.connectionState === 'closed') return;
      try {
        if (++localCount > 64) throw new RangeError('local ICE candidate limit exceeded');
        const value = candidate?.toJSON() ?? null;
        if (offerSent) signaling.sendCandidate(value);
        else localCandidates.push(value);
      } catch (error) {
        fail(error);
      }
    };
    pc.addEventListener('icecandidate', gathered);
    unsubscribeLocal = () => pc.removeEventListener('icecandidate', gathered);
  }
  void (async () => {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (!trickle && pc.iceGatheringState !== 'complete')
      await new Promise((yes, no) => {
        const change = () => {
          if (pc.iceGatheringState === 'complete') {
            remove();
            yes();
          }
        };
        const state = () => {
          if (pc.connectionState === 'closed') {
            remove();
            no(new ConnectivityError('ICE closed during gathering'));
          }
        };
        const remove = () => {
          pc.removeEventListener('icegatheringstatechange', change);
          pc.removeEventListener('connectionstatechange', state);
        };
        pc.addEventListener('icegatheringstatechange', change);
        pc.addEventListener('connectionstatechange', state);
        change();
      });
    if (done) return;
    progress.phase = 'answer-wait';
    const answering = signaling.exchangeOffer(trickle ? offer : pc.localDescription);
    // The offer is sent synchronously by the signaling adapter before candidates.
    offerSent = true;
    if (trickle) {
      try {
        for (const candidate of localCandidates.splice(0)) signaling.sendCandidate(candidate);
      } catch (error) {
        void answering.catch(() => {});
        throw error;
      }
    }
    const answer = await answering;
    if (done) return;
    await pc.setRemoteDescription(answer);
    progress.phase = 'checking';
    void snapshot('answer');
    for (const candidate of pending.splice(0)) {
      candidateChain = candidateChain.then(() => pc.addIceCandidate(candidate));
    }
    remoteSet = true;
    await candidateChain;
  })().catch(fail);
  return ready;
}
