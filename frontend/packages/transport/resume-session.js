import { bindMux } from './channel.js';
import { RemoteHTTP, validateContext } from './http.js';
import { connectRelay } from './relay.js';
import { resumableMux } from './resume-mux.js';
import { connectRTC, ConnectivityError } from './rtc.js';
import { openMediaSocket } from './media-socket.js';
import { jitterDelay } from './drain-poller.js';

const turnRefreshLeadMs = 75000;
const turnRefreshRetryMs = 5000;

export async function connectResumableSession({ context, grant, getGrant, prepareCarrier, policy, onProbeError, signal,
  initialRTCPath = 'stun', probeFallback = true, autoProbe = true,
  relayConnector = connectRelay, rtcConnector = connectRTC, retryBootstrap = false, retryRecovery = false, onSessionClose,
  onRecoveryFailed, runRTCRecovery = attempt => attempt() }) {
  validateContext(context);
  if (typeof prepareCarrier !== 'function' || policy?.allowWSS !== true)
    throw new TypeError('authorized WSS bootstrap required');
  if (!['stun','turn'].includes(initialRTCPath) || (initialRTCPath === 'turn' && policy.allowTURN !== true))
    throw new TypeError('approved initial RTC path required');
  const lifetime = new AbortController();
  let active;
  let turnRefreshTimer;
  const session = resumableMux({ onCarrierLost: recover, onClose() {
    lifetime.abort();
    clearTimeout(turnRefreshTimer);
    active?.close();
    onSessionClose?.();
  } });
  const outerSignal = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
  let activePath, activeGeneration;
  const attempts = [];
  const probes = [];
  let pending;
  let recovering;
  let bindingStarted = false;
  let bound = false;
  let leaseVersion;
  let generation = 0;
  const http = new RemoteHTTP(session.mux, context);

  async function switchTo(path) {
    // Selecting the attached path is idempotent. A second WSS would compete
    // with this session's existing relay lease. Lost carriers still redial;
    // TURN credential replacement calls switchCarrier directly.
    if (!pending && !outerSignal.aborted && session.attached && path === activePath) return;
    return switchCarrier(path);
  }

  async function switchCarrier(path, previousTurnExpiry) {
    if (!['websocket', 'stun', 'turn', 'mixed'].includes(path) || (['turn', 'mixed'].includes(path) && policy.allowTURN !== true))
      throw new TypeError('unapproved carrier path');
    if (pending) throw new Error('carrier negotiation already running');
    pending = dialCarrier(path, previousTurnExpiry);
    try {
      await pending;
    } catch (error) {
      attempts.push({ path, outcome: 'failed', reason: error.name });
      if (attempts.length > 40) attempts.shift();
      throw error;
    } finally {
      pending = undefined;
    }
  }

  async function dialCarrier(path, previousTurnExpiry) {
    const deadline = AbortSignal.timeout(['turn', 'mixed'].includes(path) ? 35000 : 15000);
    const signal = AbortSignal.any([outerSignal, deadline]);
    signal.throwIfAborted();
    const next = ++generation;
    const dial = path === 'websocket' ? relayConnector : rtcConnector;
    let selectedPath = path;
    let turnExpiry;
    let preparedStage;
    const replacement = await Promise.resolve(prepareCarrier(path, { generation: next, context, signal })).then((approved) => {
      preparedStage=approved;
      signal.throwIfAborted();
      turnExpiry = approved.turnCredentialExpiresAt;
      if (previousTurnExpiry !== undefined && (!Number.isFinite(turnExpiry) || turnExpiry <= previousTurnExpiry))
        throw new ConnectivityError('replacement TURN credentials not yet available');
      return dial({
        ...approved,
        onDiagnostic(report) {
          probes.push(report);
          if (probes.length > 8) probes.shift();
        },
        signal,
        context,
        // The RTC handshake must share the authorized outer TURN budget;
        // its default 15s would otherwise expire a still-live 35s attempt.
        timeoutMs: ['turn', 'mixed'].includes(path) ? 35000 : undefined,
        async acceptCarrier(channel, selectedPair) {
          const pair = await selectedPair();
          const relayed = pair.local === 'relay' || pair.remote === 'relay';
          if (path === 'mixed') selectedPath = relayed ? 'turn' : 'stun';
          if ((path === 'stun' && relayed) || (path === 'turn' && (pair.local !== 'relay' || pair.remote !== 'relay')))
            throw new ConnectivityError('unexpected selected ICE path');
          await session.confirm(next, channel, signal);
        },
      });
    }).catch((error) => {
      if (path === 'stun' && deadline.aborted && !outerSignal.aborted && error === deadline.reason)
        throw new ConnectivityError('direct WebRTC probe deadline exceeded');
      throw error;
    }).finally(()=>preparedStage?.disposeCarrier?.());
    if (signal.aborted || session.carrierGeneration !== next) {
      replacement.close();
      signal.throwIfAborted();
      throw new ConnectivityError('confirmed carrier closed before activation');
    }
    active?.close();
    active = replacement;
    activePath = selectedPath;
    activeGeneration = next;
    clearTimeout(turnRefreshTimer);
    if (selectedPath === 'turn' && Number.isFinite(turnExpiry)) scheduleTURNRefresh(replacement, turnExpiry);
    attempts.push({ path: selectedPath, outcome: 'connected' });
    if (attempts.length > 40) attempts.shift();
  }

  function scheduleTURNRefresh(carrier, expiry, retry = false) {
    const remaining = expiry - Date.now();
    if (remaining <= 0 || outerSignal.aborted || active !== carrier || !session.attached) return;
    const delay = retry ? Math.min(jitterDelay(turnRefreshRetryMs), remaining) : Math.max(0, remaining - turnRefreshLeadMs);
    turnRefreshTimer = setTimeout(async () => {
      if (expiry <= Date.now() || outerSignal.aborted || active !== carrier || !session.attached) return;
      if (!pending && !recovering) {
        try {
          await switchCarrier('turn', expiry);
          return;
        } catch (error) {
          if (!outerSignal.aborted) onProbeError?.(error);
        }
      }
      scheduleTURNRefresh(carrier, expiry, true);
    }, delay);
  }

  function failRecovery(error) {
    session.close();
    onRecoveryFailed?.();
    if (error) onProbeError?.(error);
  }

  function recover(_generation, reason) {
    clearTimeout(turnRefreshTimer);
    active?.close();
    if ((!bound && !(retryBootstrap && bindingStarted)) || recovering || session.attached || outerSignal.aborted) return;
    attempts.push({path: activePath, outcome: 'lost',
      reason: reason === 'ack-stalled' ? 'ack-stalled' : 'carrier-closed'});
    if (attempts.length > 40) attempts.shift();
    recovering = Promise.resolve().then(async () => {
      await pending?.catch(() => {});
      if (!bound) {
        await bootstrap();
        return;
      }
      const paths = ['websocket', 'websocket', 'stun', ...(policy.allowTURN === true ? ['turn'] : [])];
      let failure;
      let delay = 250;
      while (!session.attached && !outerSignal.aborted) {
        await pending?.catch(() => {});
        for (const path of paths) {
          if (session.attached || outerSignal.aborted) return;
          try {
            if (path === 'websocket') await switchTo(path);
            else await runRTCRecovery(() => {
              if (!session.attached && !outerSignal.aborted) return switchTo(path);
            });
          } catch (error) {
            failure = error;
          }
        }
        if (session.attached || outerSignal.aborted) return;
        if (!retryRecovery) {
          failRecovery(failure);
          return;
        }
        await waitToRetry(delay);
        delay = Math.min(delay * 2, 5000);
      }
    }).catch(error => {
      if (!outerSignal.aborted) failRecovery(error);
    }).finally(() => {
      recovering = undefined;
      if (!session.attached && !outerSignal.aborted) recover();
    });
  }

  outerSignal.addEventListener('abort', session.close, { once: true });

  function waitToRetry(delay) {
    if (outerSignal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        outerSignal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, jitterDelay(delay));
      outerSignal.addEventListener('abort', finish, {once:true});
    });
  }

  async function bootstrap() {
    let delay = 250;
    while (!session.attached) {
      outerSignal.throwIfAborted();
      try {
        await switchTo('websocket');
      } catch (error) {
        if (!retryBootstrap) throw error;
        outerSignal.throwIfAborted();
        await waitToRetry(delay);
        delay = Math.min(delay * 2, 5000);
      }
    }
  }

  try {
    await bootstrap();
    bindingStarted = true;
    const bindingTimeout = retryBootstrap ? setInterval(session.dropCarrier, 30000) : setTimeout(session.close, 15000);
    try {
      const binding = bindMux(session.mux, getGrant ? await getGrant() : grant);
      if (!session.attached) recover();
      leaseVersion = await binding;
      bound = true;
      if (!session.attached) recover();
    } finally {
      if (retryBootstrap) clearInterval(bindingTimeout);
      else clearTimeout(bindingTimeout);
    }
  } catch (error) {
    session.close();
    throw error;
  }
  const probe = async () => {
    try {
      await switchTo(initialRTCPath);
    } catch (error) {
      if (recovering) await recovering;
      else if (probeFallback && !outerSignal.aborted && initialRTCPath === 'stun' && error instanceof ConnectivityError)
        await switchTo(policy.allowTURN === true ? 'mixed' : 'stun');
      else throw error;
    }
  };
  const background = (autoProbe ? probe() : Promise.resolve()).catch((error) => {
    if (!lifetime.signal.aborted) onProbeError?.(error);
  });
  return {
    resumable: true,
    mux: session.mux,
    leaseVersion,
    get path() { return activePath; },
    get attached() { return this.carrierGeneration !== undefined; },
    get carrierGeneration() { return session.carrierGeneration === activeGeneration ? activeGeneration : undefined; },
    attempts,
    http,
    get mediaAvailable() { return active?.mediaPeer?.available === true; },
    background,
    switchTo,
    async selectedPair() {
      const pair = await active.selectedPair();
      return { ...pair, diagnostics: { pairs: [], dataSent: 0, dataReceived: 0,
        ...pair.diagnostics, probes: probes.map(p => ({ ...p })) } };
    },
    openSocket: (url, protocols) => openMediaSocket(http, url, protocols, active?.mediaPeer),
    close: session.close,
  };
}
