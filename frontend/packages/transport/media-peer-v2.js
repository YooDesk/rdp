import {decodeControlV2, encodeControlV2, decodeWsFrameV2} from './media-wire-v2.js';
import {MediaMemory} from './media-receiver.js';
import {MediaReceiverV2} from './media-receiver-v2.js';
import {mediaProfile} from './media-profile.js';
const MEDIA_CAP_PROTOCOL = 'raccess.media-cap.v2';
// 一台 Native PC 的能力与流绑定。这里只管理 Native 已授权的消息流；资源
// 请求仍走原 HTTP/yamux。浏览器不主动创建未知通道，也不重放业务请求。
export class MediaPeerV2 {
  constructor(pc, {profile = 'dependency2', now = () => performance.now(), waitMs = () => 300, tickMs = 30} = {}) {
    const selected = mediaProfile(profile);
    if (selected.version !== 2) throw new TypeError('v2 media profile required');
    Object.assign(this, {pc, now, selected, waitMs: () => Math.max(waitMs(), selected.waitMs)});
    this.profile = profile;
    this.memory = new MediaMemory();
    this.flows = new Map();
    this.hello = null;
    this.cap = null;
    this.closed = false;
    this.suspended = false;
    this.readyWaiters = new Set();
    this._channel = ({channel}) => {
      try { this.accept(channel); } catch (error) { channel.close(); this.close(error); }
    };
    pc.addEventListener('datachannel', this._channel);
    this.timer = setInterval(() => this.tick(), tickMs);
  }

  get available() { return !this.closed && !this.suspended && this.hello !== null && this.cap?.readyState === 'open'; }

  // Keep live flows and signaling intact. A fresh physical peer starts with a
  // fresh capability; do not repeatedly reopen video on a failed carrier.
  disable() {
    if (this.closed || this.suspended) return;
    this.suspended = true;
    for (const finish of [...this.readyWaiters]) finish(new Error('media peer suspended'));
  }

  whenAvailable({signal} = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.closed) return Promise.reject(new Error('media peer closed'));
    if (this.suspended) return Promise.reject(new Error('media peer suspended'));
    if (this.available) return Promise.resolve();
    if (this.readyWaiters.size >= 8) return Promise.reject(new RangeError('media ready waiter limit'));
    return new Promise((resolve, reject) => {
      const finish = error => {
        this.readyWaiters.delete(finish);signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(signal.reason ?? new Error('media ready aborted'));
      this.readyWaiters.add(finish);
      signal?.addEventListener('abort', abort, {once:true});
    });
  }

  notifyReady() {
    if (this.available) for (const finish of [...this.readyWaiters]) finish();
  }

  entry(id) {
    let entry = this.flows.get(id);
    if (!entry) {
      if (this.flows.size >= 4) throw new RangeError('media flow limit');
      entry = {id, critical: null, normal: null, receiver: null, listener: null, ready: null,
        bound: false, closed: false, since: this.now()};
      this.flows.set(id, entry);
    }
    return entry;
  }

  accept(channel) {
    if (this.closed || this.suspended) { channel.close(); return; }
    channel.binaryType = 'arraybuffer';
    if (channel.label === MEDIA_CAP_PROTOCOL + this.selected.suffix) {
      if (this.cap || channel.protocol !== MEDIA_CAP_PROTOCOL + this.selected.suffix || !channel.ordered ||
          channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) throw new TypeError('media capability channel');
      this.cap = channel;
      channel.addEventListener('message', ({data}) => {
        try {
          const control = decodeControlV2(data);
          if (control.kind === 'hello') {
            if (this.hello) throw new TypeError('media hello replay');
            this.hello = control;
            this.notifyReady();
            for (const entry of this.flows.values()) this.bind(entry);
          } else if (control.kind === 'frame' && this.hello && control.peer === this.hello.peer) {
            const entry = this.flows.get(control.flow);
            // 已关闭流的迟到公告不能恢复它，也不能破坏其他活跃流。
            if (!entry) return;
            if (!entry.bound) throw new TypeError('media announcement before binding');
            entry.receiver.announce({...control, message: BigInt(control.message), required: BigInt(control.required)});
          } else throw new TypeError('media capability message');
        } catch (error) { this.close(error); }
      });
      channel.addEventListener('open', () => { this.notifyReady(); for (const entry of this.flows.values()) this.bind(entry); });
      channel.addEventListener('close', () => this.close(new Error('media capability closed')));
      channel.addEventListener('error', () => this.close(new Error('media capability failed')));
      return;
    }
    const match = /^raccess\.media-(critical|normal)\.v2(?:\.expiry2000)?:([1-9][0-9]{0,9})$/.exec(channel.label);
    if (!match || Number(match[2]) > 0xffffffff) throw new TypeError('unknown media channel');
    const critical = match[1] === 'critical';
    const expected = `raccess.media-${match[1]}.v2${this.selected.suffix}`;
    if (channel.protocol !== expected || channel.label !== `${expected}:${match[2]}` || channel.ordered || channel.maxRetransmits !== null ||
        (critical ? channel.maxPacketLifeTime !== this.selected.criticalTtlMs : channel.maxPacketLifeTime !== this.selected.ttlMs)) throw new TypeError('media channel reliability');
    const entry = this.entry(Number(match[2]));
    if (entry[match[1]]) throw new TypeError('media channel duplicate');
    entry[match[1]] = channel;
    channel.addEventListener('open', () => this.bind(entry));
    channel.addEventListener('message', ({data}) => {
      if (entry.closed) return;
      try {
        if (!entry.bound || !(data instanceof ArrayBuffer)) throw new TypeError('unbound media payload');
        entry.receiver.push(new Uint8Array(data), critical);
      } catch (error) { this.release(entry, error); }
    });
    channel.addEventListener('close', () => this.release(entry, new Error('media channel closed')));
    channel.addEventListener('error', () => this.release(entry, new Error('media channel failed')));
    this.bind(entry);
  }

  attach(ready, listener) {
    if (typeof listener?.onDrop !== 'function') throw new TypeError('v2 receipt listener required');
    if (this.closed || !this.hello || ready.kind !== 'ready' || ready.peer !== this.hello.peer)
      throw new TypeError('media ready peer mismatch');
    // 复用控制 codec 检查精确字段、nonce 和 flow 范围。
    decodeControlV2(encodeControlV2(ready));
    const entry = this.entry(ready.flow);
    if (entry.ready || entry.bound) throw new TypeError('media ready replay');
    entry.ready = ready; entry.listener = listener;
    entry.receiver = new MediaReceiverV2({flow: ready.flow, memory: this.memory, now: this.now, waitMs: this.waitMs,
      onRequiredProgress: (epoch) => listener.onRequiredProgress?.(epoch),
      onDrop: (receipt) => {
        // Must enqueue on the same authenticated reliable stream synchronously.
        const result = listener.onDrop(receipt);
        if (result && typeof result.then === 'function') throw new TypeError('v2 asynchronous receipt callback');
      },
      onGap: (gap) => listener.onGap(gap), onMessage: (frame) => {
        const decoded = decodeWsFrameV2(frame.bytes);
        if (decoded.epoch !== frame.epoch || decoded.flags !== frame.flags ||
            decoded.message !== frame.message || decoded.required !== frame.required) throw new TypeError('media envelope scope');
        listener.onMessage({...frame, bytes: decoded.data});
      }});
    this.bind(entry);
    return {
      close: () => this.release(entry),
      epoch: () => entry.receiver.epoch,
      decoded: (epoch) => entry.receiver.decoded(epoch),
      fence: (beforeEpoch) => entry.receiver.fence(beforeEpoch),
      discard: (beforeEpoch) => {
        // 可靠的旧重置通知可能在新起点已开始重组后到达；保护新代次进展。
        if (Number.isInteger(beforeEpoch) && entry.receiver.epoch >= beforeEpoch) return;
        entry.receiver.clear(); entry.receiver.paused = true; entry.receiver.notified = true;
      },
    };
  }

  bind(entry) {
    if (entry.closed || entry.bound || !entry.ready || !this.available ||
        entry.critical?.readyState !== 'open' || entry.normal?.readyState !== 'open') return;
    if (entry.ready.peer !== this.hello.peer) { this.release(entry, new Error('media ready peer mismatch')); return; }
    try {
      this.cap.send(encodeControlV2({...entry.ready, kind: 'bind'}));
      entry.bound = true;
      entry.listener.onBound();
    } catch (error) { this.release(entry, error); }
  }

  tick() {
    if (this.closed) return;
    for (const entry of [...this.flows.values()]) {
      try {
        if (!entry.bound && this.now() - entry.since > 5000) this.release(entry, new Error('media bind deadline exceeded'));
        else entry.receiver?.tick();
      } catch (error) { this.release(entry, error); }
    }
  }

  release(entry, error) {
    if (entry.closed) return;
    entry.closed = true;
    entry.receiver?.close();
    this.flows.delete(entry.id);
    entry.critical?.close(); entry.normal?.close();
    if (error) entry.listener?.onFailure(error);
  }

  close(error = new Error('media peer closed')) {
    if (this.closed) return;
    this.closed = true;
    for (const finish of [...this.readyWaiters]) finish(error);
    clearInterval(this.timer);
    this.pc.removeEventListener('datachannel', this._channel);
    for (const entry of [...this.flows.values()]) this.release(entry, error);
    this.cap?.close();
  }
}
