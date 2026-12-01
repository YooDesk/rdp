import {MediaMemory} from './media-receiver.js';
import {decodeFragmentV2, validateDescriptionV2} from './media-wire-v2.js';
const MAX_MESSAGES = 64, MAX_RANGES = 256;
// Allow the reliable transport's 200/400/800ms recovery sequence before
// replacing a required reference chain. Disposable frames retain their TTL.
export const REQUIRED_RECOVERY_MS = 1600;

export class MediaReceiverV2 {
  constructor({flow, onMessage, onGap, onDrop, onRequiredProgress, memory = new MediaMemory(), now = () => performance.now(), waitMs = () => 300}) {
    if (!Number.isInteger(flow) || flow < 1 || flow > 0xffffffff || typeof onMessage !== 'function' || typeof onGap !== 'function' || typeof onDrop !== 'function')
      throw new TypeError('media receiver binding');
    if (onRequiredProgress !== undefined && typeof onRequiredProgress !== 'function') throw new TypeError('media progress callback');
    Object.assign(this, {flow, onMessage, onGap, onDrop, onRequiredProgress, memory, now, waitMs});
    this.epoch = 0; this.required = 0n; this.draining = false; this.decodedEpoch = 0;
    this.next = null;
    this.reset = null;
    this.frames = new Map();
    this.closed = false;
    this.paused = false;
    this.notified = false;
    this.pendingGap = false;
    this.missingSince = null;
    this.epochSince = 0;
    this.minimumEpoch = 0;
    this.progressing = false;
  }

  clear() {
    for (const frame of this.frames.values()) this.memory.release(frame.charged);
    this.frames.clear();
  }

  close() { this.closed = true; this.clear(); }

  fence(beforeEpoch) {
    if (!Number.isInteger(beforeEpoch) || beforeEpoch <= this.epoch || beforeEpoch < this.minimumEpoch || beforeEpoch > 0xffffffff)
      throw new TypeError('media reset fence epoch');
    this.minimumEpoch = beforeEpoch;
    this.clear(); this.paused = true; this.notified = true;
    this.pendingGap = false; this.missingSince = null;
  }

  decoded(epoch) {
    if (epoch !== this.epoch || !this.required || this.paused || this.closed) return false;
    this.decodedEpoch = epoch;
    return true;
  }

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
    try { this.accept(decodeFragmentV2(bytes), critical); }
    catch (error) { this.close(); throw error; }
  }

  announce(description) {
    try {
      validateDescriptionV2(description);
      this.accept(description, Boolean(description.flags & 1), true);
    } catch (error) { this.close(); throw error; }
  }

  accept(packet, critical, metadataOnly = false) {
    if (this.closed) return;
    if (this.draining || this.receipting || this.progressing) throw new TypeError('v2 receiver reentry');
    if (packet.flow !== this.flow || Boolean(packet.flags & 1) !== critical) throw new TypeError('media channel scope');
    if (packet.epoch < this.epoch || packet.epoch < this.minimumEpoch) return;
    const time = this.now();
    if (packet.epoch > this.epoch) {
      this.clear(); this.required = 0n; this.epoch = packet.epoch; this.epochSince = time; this.decodedEpoch = 0;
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
      frame = {total: packet.total, flags: packet.flags, required: packet.required, bytes: null, charged: 0, ranges: [], covered: 0, last: time, complete: false};
      this.frames.set(packet.message, frame);
    }
    if (frame.total !== packet.total || frame.flags !== packet.flags || frame.required !== packet.required) throw new TypeError('media fragment mismatch');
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
    if (progress && (frame.flags & 1) && this.onRequiredProgress) {
      this.progressing = true;
      try { this.onRequiredProgress(packet.epoch); }
      finally { this.progressing = false; }
      if (this.closed) return;
    }
    this.drain(time);
  }

  // Requires an authenticated, source-order-validated v2 flow.
  dropThrough(end) {
    const count = end - this.next;
    if (count < 0n || count > BigInt(MAX_MESSAGES)) { this.gap('skip-budget'); return false; }
    for (const [id, frame] of this.frames) {
      if (id >= this.next && id < end && (frame.flags !== 0 || frame.required !== this.required))
        throw new TypeError('v2 dependency contradiction');
    }
    while (this.next < end) {
      const messages = [];
      while (this.next < end && messages.length < 16) {
        const id = this.next++, frame = this.frames.get(id);
        if (frame) { this.frames.delete(id); this.memory.release(frame.charged); }
        messages.push(id.toString());
      }
      this.receipting = true;
      try { this.onDrop({type: 'media_drop', v: 2, media_epoch: this.epoch, messages}); }
      finally { this.receipting = false; }
      if (this.closed || this.paused) return false;
    }
    return true;
  }

  drain(time) {
    if (this.next === null || this.paused || this.draining || this.progressing) return;
    this.draining = true;
    try {
      while (!this.closed && !this.paused) {
        let id = this.next, frame = this.frames.get(id);
        if (!frame?.complete) {
          const candidates = [...this.frames].filter(([n, f]) => n >= this.next && f.complete && f.required === this.required)
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
          if (!candidates.length || !this.required) break;
          [id, frame] = candidates[0];
          if (!this.dropThrough(id)) return;
        }
        if (frame.flags !== 3 && frame.required !== this.required) break;
        this.frames.delete(id); this.memory.release(frame.charged);
        this.next = id + 1n;
        if (frame.flags & 1) this.required = id;
        this.missingSince = null;
        this.onMessage({epoch: this.epoch, message: id, required: frame.required, flags: frame.flags, bytes: frame.bytes});
        if (this.closed) return;
        if (this.pendingGap) { this.gap('budget-after-reset'); return; }
      }
      if (!this.frames.has(this.next) && this.frames.size && this.missingSince === null) this.missingSince = time;
    } finally { this.draining = false; }
  }

  tick() {
    if (this.closed || this.paused || this.draining || this.receipting || this.progressing) return;
    const time = this.now(), wait = Math.min(800, Math.max(60, this.waitMs()));
    if (this.next === null) {
      // Epoch starts are reliable; leave room for SCTP timeout recovery.
      if (this.frames.size && time - this.epochSince >= Math.max(wait, REQUIRED_RECOVERY_MS)) this.gap('missing-reset');
      return;
    }
    const frame = this.frames.get(this.next);
    if (frame?.flags === 0 && frame.required === this.required && time - frame.last >= wait) {
      try { if (this.dropThrough(this.next + 1n)) this.drain(time); }
      catch (error) { this.close(); throw error; }
      return;
    }
    // Required frames use reliable SCTP: actual decode readiness does not prove
    // that a later retransmission can finish inside the disposable-frame TTL.
    // Preserve transport recovery headroom for every required dependency.
    const deadline = Math.max(wait, REQUIRED_RECOVERY_MS);
    if ((frame && time - frame.last >= deadline) || (!frame && this.missingSince !== null && time - this.missingSince >= deadline)) this.gap('stalled');
  }
}

