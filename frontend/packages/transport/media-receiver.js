import {decodeMediaFragment, validateMediaDescription, MEDIA_FRAME} from './media-wire.js';

const MAX_MESSAGES = 64;
const MAX_RANGES = 256;

export class MediaMemory {
  constructor(limit = 2 * MEDIA_FRAME) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2 * MEDIA_FRAME) throw new RangeError('media memory limit');
    this.limit = limit; this.used = 0;
  }
  reserve(bytes) {
    if (bytes > this.limit - this.used) return false;
    this.used += bytes;
    return true;
  }
  release(bytes) {
    if (bytes > this.used) throw new Error('media memory accounting');
    this.used -= bytes;
  }
}

// 一条已绑定媒体 WS 对应一对 SCTP 通道。flow 只用于验证绑定，不能据它
// 路由到其他资源；会话多路复用与访问权威仍由原 yamux/HTTP 路径负责。
export class MediaReceiver {
  constructor({flow, onMessage, onGap, memory = new MediaMemory(), now = () => performance.now(), waitMs = () => 300}) {
    if (!Number.isInteger(flow) || flow < 1 || flow > 0xffffffff || typeof onMessage !== 'function' || typeof onGap !== 'function')
      throw new TypeError('media receiver binding');
    Object.assign(this, {flow, onMessage, onGap, memory, now, waitMs});
    this.epoch = 0;
    this.next = null;
    this.reset = null;
    this.frames = new Map();
    this.closed = false;
    this.paused = false;
    this.notified = false;
    this.pendingGap = false;
    this.missingSince = null;
    this.epochSince = 0;
  }

  clear() {
    for (const frame of this.frames.values()) this.memory.release(frame.charged);
    this.frames.clear();
  }

  close() { this.closed = true; this.clear(); }

  gap(reason) {
    this.clear(); this.paused = true; this.pendingGap = false; this.missingSince = null;
    if (!this.notified) {
      this.notified = true;
      this.onGap({epoch: this.epoch, after: this.next, reason});
    }
  }

  overflow() {
    const key = this.reset === null ? null : this.frames.get(this.reset);
    if (key && !key.complete) {
      // 不能在首个大关键帧仍持续到达时不断要求另一个关键帧，导致永远没有首图。
      for (const [id, frame] of this.frames) if (id !== this.reset) {
        this.memory.release(frame.charged); this.frames.delete(id);
      }
      this.pendingGap = true;
    } else this.gap('budget');
  }

  push(bytes, critical) {
    try { this.accept(decodeMediaFragment(bytes), critical); }
    catch (error) { this.close(); throw error; }
  }

  announce(description) {
    try {
      validateMediaDescription(description);
      this.accept(description, Boolean(description.flags & 1), true);
    } catch (error) { this.close(); throw error; }
  }

  accept(packet, critical, metadataOnly = false) {
    if (this.closed) return;
    if (packet.flow !== this.flow || Boolean(packet.flags & 1) !== critical) throw new TypeError('media channel scope');
    if (packet.epoch < this.epoch) return;
    const time = this.now();
    if (packet.epoch > this.epoch) {
      this.clear(); this.epoch = packet.epoch; this.epochSince = time;
      this.next = null; this.reset = null; this.paused = false; this.notified = false;
      this.pendingGap = false; this.missingSince = null;
    }
    if (packet.flags === 3) {
      if (this.reset !== null && this.reset !== packet.message) throw new TypeError('media reset reused epoch');
      if (this.reset === null) {
        this.reset = packet.message; this.next = packet.message; this.paused = false;
        for (const [id, frame] of this.frames) if (id < this.next) {
          this.memory.release(frame.charged); this.frames.delete(id);
        }
      }
    }
    if (this.next !== null && packet.message < this.next) return;
    if (this.paused || (this.pendingGap && packet.message !== this.reset)) return;
    let frame = this.frames.get(packet.message);
    if (!frame) {
      if (this.frames.size >= MAX_MESSAGES) { this.overflow(); return; }
      frame = {total: packet.total, flags: packet.flags, bytes: null, charged: 0, ranges: [], covered: 0, last: time, complete: false};
      this.frames.set(packet.message, frame);
    }
    if (frame.total !== packet.total || frame.flags !== packet.flags) throw new TypeError('media fragment mismatch');
    if (metadataOnly) { this.drain(time); return; }
    if (!frame.bytes) {
      if (!this.memory.reserve(frame.total)) { this.overflow(); return; }
      frame.charged = frame.total;
      frame.bytes = new Uint8Array(frame.total);
    }
    const begin = packet.offset, end = begin + packet.data.length;
    let duplicate = 0;
    for (const [left, right] of frame.ranges) {
      const overlapStart = Math.max(left, begin), overlapEnd = Math.min(right, end);
      for (let at = overlapStart; at < overlapEnd; at++) {
        if (frame.bytes[at] !== packet.data[at - begin]) throw new TypeError('media fragment overlap');
        duplicate++;
      }
    }
    frame.bytes.set(packet.data, begin);
    const ranges = [];
    let left = begin, right = end, added = false;
    for (const [a, b] of frame.ranges) {
      if (b < left) ranges.push([a, b]);
      else if (right < a) {
        if (!added) { ranges.push([left, right]); added = true; }
        ranges.push([a, b]);
      } else { left = Math.min(left, a); right = Math.max(right, b); }
    }
    if (!added) ranges.push([left, right]);
    if (ranges.length > MAX_RANGES) { this.gap('range-budget'); return; }
    frame.ranges = ranges;
    const progress = packet.data.length - duplicate;
    frame.covered += progress;
    if (progress) frame.last = time; // 重复片不延长停顿期限。
    frame.complete = frame.covered === frame.total;
    this.drain(time);
  }

  drain(time) {
    if (this.next === null || this.paused) return;
    while (this.frames.get(this.next)?.complete) {
      const id = this.next, frame = this.frames.get(id);
      this.frames.delete(id); this.memory.release(frame.charged);
      this.next++;
      this.missingSince = null;
      this.onMessage({epoch: this.epoch, message: id, flags: frame.flags, bytes: frame.bytes});
      if (this.closed) return;
      if (this.pendingGap) { this.gap('budget-after-reset'); return; }
    }
    if (!this.frames.has(this.next) && this.frames.size && this.missingSince === null) this.missingSince = time;
  }

  tick() {
    if (this.closed || this.paused) return;
    const time = this.now(), wait = Math.min(800, Math.max(60, this.waitMs()));
    if (this.next === null) {
      // Epoch starts are reliable; leave room for SCTP timeout recovery.
      if (this.frames.size && time - this.epochSince >= Math.max(wait, 800)) this.gap('missing-reset');
      return;
    }
    const frame = this.frames.get(this.next);
    const deadline = frame?.flags & 1 ? Math.max(wait, 800) : wait;
    if ((frame && time - frame.last >= deadline) || (!frame && this.missingSince !== null && time - this.missingSince >= wait)) this.gap('stalled');
  }
}

export function createMediaMemory() { return new MediaMemory(); }
