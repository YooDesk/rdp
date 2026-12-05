const paths = new Set(['stun', 'turn', 'websocket']);
const candidates = new Set(['host', 'srflx', 'prflx', 'relay', 'websocket']);
const number = (value) => (Number.isFinite(value) && value >= 0 ? value : null);

export function transportSummary(info) {
  if (!info || !paths.has(info.path)) return null;
  const pair = info.pair || {};
  return {
    path: info.path,
    local: candidates.has(pair.local) ? pair.local : null,
    remote: candidates.has(pair.remote) ? pair.remote : null,
    rttMs: number(pair.rttMs),
    iceSent: number(pair.bytesSent),
    iceReceived: number(pair.bytesReceived),
  };
}

export function payloadSize(value) {
  if (typeof value === 'string') return new TextEncoder().encode(value).byteLength;
  if (value instanceof Blob) return value.size;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
  return 0;
}

export function observeViewerSockets(scope, { product, capability, traffic, record }) {
  const Original = scope.WebSocket;
  const prefix = `/${product}/webclient/${capability}/api/v2/sessions/`;
  const Wrapped = new Proxy(Original, {
    construct(Target, args, NewTarget) {
      const socket = Reflect.construct(Target, args, NewTarget);
      let url;
      try {
        url = new URL(args[0], scope.location.href);
      } catch {
        return socket;
      }
      const origin = scope.location.protocol === 'https:' ? 'wss:' : 'ws:';
      if (
        url.protocol !== origin ||
        url.host !== scope.location.host ||
        !url.pathname.startsWith(prefix) ||
        !/^[A-Za-z0-9_-]+\/(stream|events)\/$/.test(url.pathname.slice(prefix.length))
      )
        return socket;
      const send = socket.send;
      socket.send = function (...values) {
        const result = Reflect.apply(send, this, values);
        if (this === socket) traffic(payloadSize(values[0]), 0);
        return result;
      };
      socket.addEventListener('message', (event) => traffic(0, payloadSize(event.data)));
      socket.addEventListener('open', () => record('socket-open'));
      socket.addEventListener('close', (event) => record('socket-close', number(event.code)));
      socket.addEventListener('error', () => record('socket-error'));
      return socket;
    },
  });
  scope.WebSocket = Wrapped;
  return () => {
    if (scope.WebSocket === Wrapped) scope.WebSocket = Original;
  };
}

export function viewerDiagnostics({ ready, product, capability }) {
  let parentDiagnostics;
  try {
    if (
      window.parent !== window &&
      window.parent.location.origin === location.origin &&
      window.parent.document.documentElement.dataset.productId === product &&
      window.parent.document.documentElement.dataset.capability === capability
    )
      parentDiagnostics = window.parent.__yoodeskViewerDiagnostics;
  } catch (error) {
    if (error.name !== 'SecurityError') throw error;
  }
  let sent = 0,
    received = 0,
    stopped = false,
    pending = null,
    generation = 0,
    timer,
    restore;
  let transport = null,
    summary = null,
    lastSample = null,
    upload = null,
    download = null;
  const events = [];
  const started = performance.now();
  function record(type, code = null) {
    const entry = { ms: Math.round(performance.now() - started), type };
    if (number(code) !== null) entry.code = code;
    events.push(entry);
    if (events.length > 120) events.shift();
  }
  function traffic(up, down) {
    if (number(up) === null || number(down) === null) return;
    sent += up;
    received += down;
    parentDiagnostics?.traffic(up, down);
  }
  const snapshot = () => ({
    version: 1,
    protocol: capability,
    online: navigator.onLine,
    transport: summary,
    application: { sent, received, uploadBytesPerSecond: upload, downloadBytesPerSecond: download },
    events: events.map((entry) => ({ ...entry })),
  });
  const api = { traffic, snapshot };
  if (!parentDiagnostics) window.__yoodeskViewerDiagnostics = api;
  let button, dialog, report;
  const labels = { stun: 'STUN 直连', turn: 'TURN 中继', websocket: 'WSS 中继' };
  const bytes = (value) => (value === null ? '不可用' : `${(value / 1024).toFixed(1)} KiB`);
  function render() {
    if (!button) return;
    const path = summary ? labels[summary.path] : transport === null ? '局域网' : '连接检测中';
    button.textContent = path;
    const state =
      { active: '已连接', failed: '连接失败', connecting: '连接中', closed: '已关闭' }[
        document.getElementById('status')?.dataset.state
      ] || '未连接';
    const lines = [
      `连接方式：${path}`,
      `业务状态：${state}`,
      `浏览器网络：${navigator.onLine ? '在线' : '离线'}`,
      `ICE RTT：${summary?.rttMs === null || !summary ? '不可用' : `${Math.round(summary.rttMs)} ms`}`,
      `业务上行 / 下行：${bytes(sent)} / ${bytes(received)}`,
      `业务速率：↑ ${bytes(upload)}/s  ↓ ${bytes(download)}/s`,
      '业务流量仅统计本页面及其子 Viewer 的 stream/events 消息，不含 HTTP、协议开销或其他页面。',
      `共享 ICE 链路上行 / 下行：${bytes(summary?.iceSent ?? null)} / ${bytes(summary?.iceReceived ?? null)}`,
      'ICE 统计可能包含共享链路的其他通道，不是云服务器计费流量。WSS 无 ICE 字节统计。',
    ];
    if (summary?.rttMs > 300)
      lines.push(
        '诊断：网络 RTT 较高，多轮认证和交互可能受影响；仅凭 RTT 不能判定带宽或代码故障。',
      );
    report.textContent = lines.join('\n');
  }
  if (!parentDiagnostics) {
    button = document.createElement('button');
    button.type = 'button';
    button.title = '连接方式、网络流量与故障诊断';
    button.id = 'connection-diagnostics';
    dialog = document.createElement('dialog');
    dialog.className = 'connection-dialog';
    dialog.setAttribute('aria-label', '连接诊断');
    const heading = document.createElement('h2');
    heading.textContent = '连接诊断';
    report = document.createElement('pre');
    report.className = 'viewer-diagnostics-report';
    const exportButton = document.createElement('button');
    exportButton.type = 'button';
    exportButton.textContent = '导出诊断';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    dialog.append(heading, report, exportButton, close);
    (
      document.querySelector('.terminal-tools') ||
      document.getElementById('toolbar') ||
      document.body
    ).append(button);
    document.body.append(dialog);
    button.onclick = () => {
      render();
      dialog.showModal();
    };
    close.onclick = () => dialog.close();
    exportButton.onclick = () => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(snapshot(), null, 2)], { type: 'application/json' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `yoodesk-${capability}-diagnostics.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  }
  async function sample() {
    if (pending === generation || stopped) return;
    const current = generation;
    pending = current;
    try {
      const owner = window.__yoodeskTransportReady
        ? await window.__yoodeskTransportReady
        : transport;
      if (owner) {
        const next = transportSummary(await owner.getTransportState());
        if (stopped || current !== generation) return;
        if (next?.path !== summary?.path) record('transport-changed');
        summary = next;
      }
      const now = performance.now();
      if (lastSample) {
        const seconds = (now - lastSample.at) / 1000;
        if (seconds > 0) {
          upload = (sent - lastSample.sent) / seconds;
          download = (received - lastSample.received) / seconds;
        }
      }
      lastSample = { at: now, sent, received };
      render();
    } catch {
      if (!stopped && current === generation) record('transport-unavailable');
    } finally {
      if (pending === current) pending = null;
    }
  }
  const online = () => record(navigator.onLine ? 'online' : 'offline');
  const expired = () => record('access-expired');
  window.addEventListener('online', online);
  window.addEventListener('offline', online);
  document.addEventListener('access-expired', expired);
  const status = document.getElementById('status');
  const observer =
    status &&
    new MutationObserver(() => {
      const state = status.dataset.state;
      if (['active', 'failed', 'connecting', 'closed'].includes(state)) record(`state-${state}`);
    });
  observer?.observe(status, { attributes: true, attributeFilter: ['data-state'] });
  async function start() {
    stopped = false;
    const current = ++generation;
    try {
      transport = await ready();
      if (stopped || current !== generation) return;
      record('transport-ready');
      restore = observeViewerSockets(window, { product, capability, traffic, record });
      void sample();
      timer = setInterval(sample, 1000);
    } catch {
      if (!stopped && current === generation) {
        record('transport-unavailable');
        if (button) button.textContent = '连接检测失败';
      }
    }
  }
  window.addEventListener('pagehide', (event) => {
    stopped = true;
    generation++;
    clearInterval(timer);
    restore?.();
    if (!event.persisted) {
      observer?.disconnect();
      window.removeEventListener('online', online);
      window.removeEventListener('offline', online);
      document.removeEventListener('access-expired', expired);
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void start();
  });
  void start();
  return api;
}
