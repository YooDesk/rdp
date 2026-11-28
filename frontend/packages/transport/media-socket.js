import {RemoteSocket} from './socket.js';
import {decodeMediaControl, decodeMediaEnvelope, MEDIA_WS_PROTOCOL, MEDIA_FRAME} from './media-wire.js';

// 原可靠 Socket 只收可靠消息，完整媒体帧由独立 parser 验证后交付。
export class RemoteMediaSocket extends RemoteSocket {
  constructor(http, input, protocols, peer) {
    super(http, input, [MEDIA_WS_PROTOCOL, ...protocols.filter(p => p !== MEDIA_WS_PROTOCOL)], {maxLength: MEDIA_FRAME});
    this.mediaPeer = peer;
    this.mediaEpoch = 0;
    this.media = true;
    this._mediaDeadline = setTimeout(() => this._fail(new Error('media ready deadline exceeded')), 6000);
  }

  _opened() {
    if (this.protocol !== MEDIA_WS_PROTOCOL) { this._fail(new Error('media websocket not accepted')); return; }
    this.readyState = 0;
  }

  _receive(message, origin) {
    try {
      if (!this._mediaBinding) {
        if (typeof message !== 'string') throw new TypeError('media ready required');
        const ready = decodeMediaControl(message);
        this._mediaBinding = this.mediaPeer.attach(ready, {
          onBound: () => {
            clearTimeout(this._mediaDeadline);
            this.readyState = 1;
            this.dispatchEvent(new Event('open'));
          },
          onFailure: error => this._fail(error),
          onGap: gap => this._mediaGap(gap),
          onMessage: frame => {
            if (frame.flags === 3) {
              clearTimeout(this._gapTimer); this._gapTimer = undefined; this._pendingGap = null;
              this.mediaEpoch = frame.epoch;
              this._awaitingImage = true;
              this.dispatchEvent(new CustomEvent('mediareset', {detail: {epoch: frame.epoch}}));
            }
            super._receive(frame.bytes, origin);
          },
        });
        if (this._finished) this._mediaBinding.close();
        return;
      }
      if (typeof message === 'string') super._receive(message, origin);
      else {
        const decoded = decodeMediaEnvelope(new Uint8Array(message));
        if (decoded.flags !== 4) throw new TypeError('video on reliable media socket');
        super._receive(decoded.data, origin);
      }
    } catch (error) { this._fail(error); }
  }

  _mediaGap(gap) {
    if (this._awaitingImage) {
      this._pendingGap = gap;
      this._gapTimer ??= setTimeout(() => this.mediaDecoded(), 800);
    } else this.dispatchEvent(new CustomEvent('mediagap', {detail: gap}));
  }

  // 应用完成首图绘制后调用；不能在重组完成时假称解码成功。
  mediaDecoded() {
    this._awaitingImage = false;
    clearTimeout(this._gapTimer); this._gapTimer = undefined;
    const gap = this._pendingGap; this._pendingGap = null;
    if (gap && !this._finished && gap.epoch === this._mediaBinding?.epoch())
      this.dispatchEvent(new CustomEvent('mediagap', {detail: gap}));
  }

  discardMedia(beforeEpoch) { this._mediaBinding?.discard(beforeEpoch); }

  _finish(code, reason, wasClean) {
    clearTimeout(this._mediaDeadline); clearTimeout(this._gapTimer);
    this._mediaBinding?.close();
    super._finish(code, reason, wasClean);
  }
}

export function openMediaSocket(http, input, protocols = [], peer) {
  const offered = typeof protocols === 'string' ? [protocols] : protocols;
  if (offered.includes(MEDIA_WS_PROTOCOL) && peer?.available) return new RemoteMediaSocket(http, input, offered, peer);
  return new RemoteSocket(http, input, offered.filter(p => p !== MEDIA_WS_PROTOCOL));
}
