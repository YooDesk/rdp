import {RemoteSocket} from './socket.js';
import {REQUIRED_RECOVERY_MS} from './media-receiver-v2.js';
import {decodeMediaControl, decodeMediaEnvelope, MEDIA_WS_PROTOCOL, MEDIA_FRAME} from './media-wire.js';
import {decodeControlV2, decodeEnvelopeV2, decodeDropReceiptV2, decodeResetFenceV1, RESET_FENCE_PROTOCOL} from './media-wire-v2.js';

const V2_PROTOCOL = 'raccess.media-ws.v2';
const DECODE_RECOVERY_MS = 3000;
// Reserve reliable reopening time after a sustained decoded-output stall.
const DECODE_STALL_MS = 3500, MIN_FENCED_RECOVERY_MS = 500;
const MAX_DECODE_STALL_MS = 5000;
const MEDIA_FAILURE_REASONS = new Set(['media channel closed','media channel failed','media capability closed',
  'media capability failed','media peer closed','media ready peer mismatch','media announcement before binding',
  'unbound media payload','media envelope scope','media decoded progress deadline exceeded',
  'media ready deadline exceeded','media bind deadline exceeded']);

// 原可靠 Socket 只收可靠消息，完整媒体帧由独立 parser 验证后交付。
export class RemoteMediaSocket extends RemoteSocket {
  constructor(http, input, protocols, peer) {
    const protocol = peer.selected.version === 2 ? V2_PROTOCOL : MEDIA_WS_PROTOCOL;
    super(http, input, [protocol, ...protocols.filter(p => p !== MEDIA_WS_PROTOCOL && p !== V2_PROTOCOL)], {maxLength: MEDIA_FRAME});
    this.mediaProtocol = protocol;
    this.mediaPeer = peer;
    this.mediaCarrierGeneration = peer.carrierGeneration || 0;
    this.mediaEpoch = 0;
    this._recoveryEpoch = 0;
    this.media = true;
    this._resetFenceOffered = protocol === V2_PROTOCOL && protocols.includes(RESET_FENCE_PROTOCOL);
    this._lastResetFence = 0;
    this._mediaDeadline = setTimeout(() => this._fail(new Error('media ready deadline exceeded')), 6000);
  }

  _opened() {
    if (this.protocol !== this.mediaProtocol) { this._fail(new Error('media websocket not accepted')); return; }
    this.readyState = 0;
  }

  _receive(message, origin) {
    try {
      if (!this._mediaBinding) {
        if (typeof message !== 'string') throw new TypeError('media ready required');
        const ready = this.mediaProtocol === V2_PROTOCOL ? decodeControlV2(message) : decodeMediaControl(message);
        this._mediaBinding = this.mediaPeer.attach(ready, {
          onBound: () => {
            clearTimeout(this._mediaDeadline);
            this.readyState = 1;
            this.dispatchEvent(new Event('open'));
          },
          onFailure: error => this._fail(error),
          onGap: gap => this._mediaGap(gap),
          onRequiredProgress: epoch => this._mediaProgress(epoch),
          onDrop: receipt => {
            // send() queues synchronously on this socket's ordered reliable stream.
            // Later decoder ACKs therefore cannot overtake the receipt.
            if (this.readyState !== 1 || this._finished) throw new Error('media receipt socket closed');
            const text = JSON.stringify(receipt);
            decodeDropReceiptV2(text);
            this.send(text);
            if (this.readyState !== 1 || this._finished) throw new Error('media receipt enqueue failed');
          },
          onMessage: frame => {
            if (frame.flags === 3) {
              this._watchRecovery();
              clearTimeout(this._gapTimer); this._gapTimer = undefined; this._pendingGap = null;
              this.mediaEpoch = frame.epoch;
              this._recoveryEpoch = frame.epoch;
              this._awaitingImage = true;
              this.dispatchEvent(new CustomEvent('mediareset', {detail: {epoch: frame.epoch}}));
            }
            super._receive(frame.bytes, origin);
          },
        });
        if (this._finished) this._mediaBinding.close();
        return;
      }
      if (typeof message === 'string' && JSON.parse(message)?.type === 'video_reset_fence') {
        const fence = decodeResetFenceV1(message);
        if (!this._resetFenceOffered || fence.fence <= this._lastResetFence || fence.media_epoch <= this.mediaEpoch)
          throw new TypeError('media reset fence scope');
        this._mediaBinding.fence(fence.media_epoch);
        this._recoveryEpoch = fence.media_epoch;
        const sinceDecoded = this._lastDecodedAt === undefined ? 0 : performance.now() - this._lastDecodedAt;
        this._watchRecovery(Math.min(DECODE_RECOVERY_MS,
          Math.max(MIN_FENCED_RECOVERY_MS, DECODE_STALL_MS - sinceDecoded)));
        this._lastResetFence = fence.fence;
        clearTimeout(this._gapTimer); this._gapTimer = undefined; this._pendingGap = null;
        this._awaitingImage = true;
        // The application must synchronously invalidate the old decoder before
        // consenting. An old application cannot accidentally acknowledge this.
        const event = new Event('mediafence', {cancelable:true});
        this.dispatchEvent(event);
        if (!event.defaultPrevented || this._finished || this.readyState !== 1)
          throw new Error('media decoder fence unavailable');
        this.send(JSON.stringify({type:'video_reset_fence_ack',v:1,fence:fence.fence}));
        if (this._finished || this.readyState !== 1) throw new Error('media reset fence enqueue failed');
      } else if (typeof message === 'string') super._receive(message, origin);
      else {
        const decoded = this.mediaProtocol === V2_PROTOCOL ? decodeEnvelopeV2(new Uint8Array(message)) : decodeMediaEnvelope(new Uint8Array(message));
        if (decoded.flags !== 4) throw new TypeError('video on reliable media socket');
        super._receive(decoded.data, origin);
      }
    } catch (error) { this._fail(error); }
  }

  _watchRecovery(budgetMs = DECODE_RECOVERY_MS) {
    if (this.mediaProtocol !== V2_PROTOCOL || !this._resetFenceOffered ||
        this._finished || this.readyState !== 1) return;
    const now = performance.now();
    if (!this._decodeRecoveryTimer) {
      const outputLimit = this._lastDecodedAt === undefined ? Infinity : this._lastDecodedAt + MAX_DECODE_STALL_MS;
      this._decodeRecoveryHardDeadline = Math.max(now + MIN_FENCED_RECOVERY_MS,
        Math.min(now + DECODE_RECOVERY_MS, outputLimit));
    }
    const deadline = Math.min(now + budgetMs, this._decodeRecoveryHardDeadline);
    if (this._decodeRecoveryTimer && deadline >= this._decodeRecoveryDeadline) return;
    this._armRecovery(deadline, now);
  }

  _mediaProgress(epoch) {
    if (!this._decodeRecoveryTimer || this._finished || this.readyState !== 1 ||
        !Number.isInteger(epoch) || epoch < 1 || epoch < this._recoveryEpoch) return;
    const now = performance.now();
    const deadline = Math.min(now + REQUIRED_RECOVERY_MS, this._decodeRecoveryHardDeadline);
    if (deadline > this._decodeRecoveryDeadline) this._armRecovery(deadline, now);
  }

  _armRecovery(deadline, now) {
    clearTimeout(this._decodeRecoveryTimer);
    this._decodeRecoveryDeadline = deadline;
    // A fence or assembled key is not decoded progress. Keep one recovery
    // budget across repeated resets; a healthy static image has no timer.
    this._decodeRecoveryTimer = setTimeout(() => {
      if (this._finished || this.readyState !== 1) return;
      this.mediaPeer.disable?.();
      this._fail(new Error('media decoded progress deadline exceeded'));
    }, Math.max(0, deadline - now));
  }

  _mediaGap(gap) {
    this._watchRecovery();
    if (this._awaitingImage) {
      this._pendingGap = gap;
      this._gapTimer ??= setTimeout(() => this.mediaDecoded(false), 800);
    } else this.dispatchEvent(new CustomEvent('mediagap', {detail: gap}));
  }

  // 应用完成首图绘制后调用；不能在重组完成时假称解码成功。
  mediaDecoded(decoded = true) {
    if (decoded) {
      this._lastDecodedAt = performance.now();
      this._mediaBinding?.decoded?.(this.mediaEpoch);
      clearTimeout(this._decodeRecoveryTimer); this._decodeRecoveryTimer = undefined;
      this._decodeRecoveryHardDeadline = undefined;
    }
    this._awaitingImage = false;
    clearTimeout(this._gapTimer); this._gapTimer = undefined;
    const gap = this._pendingGap; this._pendingGap = null;
    if (gap && !this._finished && gap.epoch === this._mediaBinding?.epoch())
      this.dispatchEvent(new CustomEvent('mediagap', {detail: gap}));
  }

  discardMedia(beforeEpoch) { this._mediaBinding?.discard(beforeEpoch); }

  _fail(error) {
    this.mediaFailureReason ||= MEDIA_FAILURE_REASONS.has(error?.message) ? error.message :
      error?.name === 'TypeError' ? 'media_protocol_error' : 'media_transport_error';
    super._fail(error);
  }

  _finish(code, reason, wasClean) {
    if (!this._finished) this.mediaFailureReason ||= 'reliable_stream_closed';
    clearTimeout(this._mediaDeadline); clearTimeout(this._gapTimer);
    clearTimeout(this._decodeRecoveryTimer); this._decodeRecoveryTimer = undefined;
    this._decodeRecoveryHardDeadline = undefined;
    this._mediaBinding?.close();
    super._finish(code, reason, wasClean);
  }
}

export function openMediaSocket(http, input, protocols = [], peer) {
  const offered = typeof protocols === 'string' ? [protocols] : protocols;
  if (offered.includes(V2_PROTOCOL) && offered.includes(MEDIA_WS_PROTOCOL)) throw new TypeError('mixed media websocket versions');
  if (offered.includes(V2_PROTOCOL) && peer?.selected.version !== 2) throw new TypeError('media v2 peer required');
  if (offered.includes(MEDIA_WS_PROTOCOL) && peer?.selected.version === 2) throw new TypeError('media v1 requires a v1 peer');
  if (offered.includes(V2_PROTOCOL)) {
    if (!peer.available) throw new Error('media v2 peer unavailable');
    return new RemoteMediaSocket(http, input, offered, peer);
  }
  if (offered.includes(MEDIA_WS_PROTOCOL) && peer?.available) return new RemoteMediaSocket(http, input, offered, peer);
  return new RemoteSocket(http, input, offered.filter(p => p !== MEDIA_WS_PROTOCOL));
}
