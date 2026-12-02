import { YamuxConnection, DC_MAX_FRAME_BODY } from './yamux.js';
import { bindMux } from './channel.js';
import { RemoteHTTP, validateContext } from './http.js';
import { RemoteSocket } from './socket.js';
import { relaySubprotocols } from './protocols.js';
import { DrainPoller, jitterDelay } from './drain-poller.js';

// 原生 WebSocket 没有 bufferedamountlow 事件。仅在缓冲超过水位时采样
// bufferedAmount，确认真实排空后恢复 yamux；不重发帧、不更换业务请求路径。
export async function connectRelay({
  url,
  deviceBind,
  context,
  grant,
  getGrant,
  acceptCarrier,
  timeoutMs = 15000,
  signal,
}) {
  validateContext(context);
  const base = new URL(context.origin);
  base.protocol = 'wss:';
  const address = new URL(url, base);
  if (
    address.protocol !== 'wss:' ||
    address.origin.replace('wss:', 'https:') !== new URL(context.origin).origin ||
    address.username ||
    address.password ||
    address.search
  )
    throw new TypeError('trusted relay WSS origin required');
  if (getGrant) {
    grant = await getGrant();
    deviceBind = { ...deviceBind, token: grant };
  }
  signal?.throwIfAborted();
  let ws;
  let attemptTimer;
  let attempts = 0;
  let mux;
  let timer;
  let drainPoller;
  let completed = false;
  const opened = new Promise((resolve, reject) => {
    const fail = (error) => {
      if (completed) return;
      completed = true;
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      clearTimeout(attemptTimer);
      drainPoller?.reset();
      mux?._close();
      ws?.close();
      reject(error);
    };
    const abort = () => fail(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => fail(new Error('relay binding deadline exceeded')), timeoutMs);
    const dial = () => {
      let current;
      try {
        current = new WebSocket(address.href, relaySubprotocols(context.generation));
      } catch (error) {
        fail(error);
        return;
      }
      ws = current;
      current.binaryType = 'arraybuffer';
      attempts++;
      // A stalled TCP handshake has sent no authentication or business data.
      // Retire only CONNECTING attempts; the original total deadline still applies.
      if (attempts < 3)
        attemptTimer = setTimeout(() => {
          if (completed || ws !== current || current.readyState !== WebSocket.CONNECTING) return;
          ws = undefined;
          current.close();
          dial();
        }, jitterDelay(5000));
      current.addEventListener('error', () => {
        if (ws === current) fail(new Error('relay connection failed'));
      });
      current.addEventListener('close', () => {
        if (ws !== current) return;
        clearTimeout(attemptTimer);
        mux?._close();
        if (!completed) fail(new Error('relay connection closed'));
      });
      current.addEventListener(
        'open',
        () => {
          if (completed || ws !== current) {
            current.close();
            return;
          }
          clearTimeout(attemptTimer);
          try {
            ws.send(JSON.stringify(deviceBind));
          } catch (error) {
            fail(error);
            return;
          }
          if (acceptCarrier) {
            const selectedPair = async () => ({ local: 'websocket', remote: 'websocket' });
            void Promise.resolve()
              .then(() => {
                if (!completed) return acceptCarrier(ws, selectedPair);
              })
              .then(() => {
                if (completed) return;
                completed = true;
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                resolve({ selectedPair, close: () => ws.close(1000, 'done') });
              })
              .catch(fail);
            return;
          }
          const sample = () => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (ws.bufferedAmount > 32768) { drainPoller.wait(); return; }
            drainPoller.reset();
            mux.resumeWrites();
          };
          drainPoller = new DrainPoller(sample);
          mux = new YamuxConnection(
            (frame) => {
              if (ws.readyState !== WebSocket.OPEN) return false;
              ws.send(frame);
              return true;
            },
            {
              maxFrameBody: DC_MAX_FRAME_BODY,
              autoConsume: false,
              maxStreams: 256,
              maxSendQueue: 262144,
              canSendFrame(size, tag) {
                if (ws.readyState !== WebSocket.OPEN) return false;
                const limit = 65536 + (size === 12 || tag !== 0 ? 16384 : 0);
                if (ws.bufferedAmount + size <= limit) return true;
                drainPoller.wait();
                return false;
              },
            },
          );
          mux.onClose = () => {
            drainPoller.reset();
            ws.close();
          };
          ws.addEventListener('message', (event) => {
            if (!(event.data instanceof ArrayBuffer)) {
              fail(new TypeError('binary relay required'));
              return;
            }
            mux.feed(new Uint8Array(event.data));
          });
          void bindMux(mux, grant)
            .then((leaseVersion) => {
              if (completed) {
                mux._close();
                return;
              }
              completed = true;
              signal?.removeEventListener('abort', abort);
              clearTimeout(timer);
              resolve({
                mux,
                http: new RemoteHTTP(mux, context),
                leaseVersion,
                openSocket(url, protocols) {
                  return new RemoteSocket(this.http, url, protocols);
                },
                close() {
                  drainPoller.reset();
                  mux._close();
                  ws.close(1000, 'done');
                },
                async selectedPair() {
                  return { local: 'websocket', remote: 'websocket' };
                },
              });
            })
            .catch(fail);
        },
        { once: true },
      );
    };
    dial();
  });
  return opened;
}
