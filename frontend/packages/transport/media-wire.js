// 媒体 v1 边界；payload 保持不透明，不能作为 yamux 的可丢弃字节流。
export const MEDIA_HEADER = 32;
export const MEDIA_FRAGMENT = 4096;
export const MEDIA_FRAME = 32 * 1024 * 1024;
export const MEDIA_FLOWS = 4;
export const MEDIA_TTL = 200;
export const MEDIA_ENVELOPE = 20;
export const MEDIA_WS_PROTOCOL = 'raccess.media-ws.v1';
export const MEDIA_CAP_PROTOCOL = 'raccess.media-cap.v1';

// 恢复配置单独协商，不改变历史 v1 的默认值或二进制布局。
export function mediaProfile(name = 'legacy200') {
  if (name === 'legacy200') return {suffix:'', ttlMs:200, waitMs:0, request:'+media1'};
  if (name === 'recovery400') return {suffix:'.recovery400', ttlMs:400, waitMs:600, request:'+media1.recovery400'};
  throw new TypeError('unknown media recovery profile');
}

const uint = (value, minimum = 0, maximum = 0xffffffff) => Number.isInteger(value) && value >= minimum && value <= maximum;
const nonce = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) && !/^0+$/.test(value);
const flagsValid = (flags) => flags === 0 || flags === 1 || flags === 3;

// 控制协议只用平面对象。先验证 JSON 语法，再保留字段词元，以拒绝重复键
// （含转义后的重复键）；普通 JSON.parse 会静默覆盖它们。
function flatControl(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 1024)
    throw new TypeError('media control size');
  JSON.parse(text);
  let at = 0;
  const values = Object.create(null);
  const string = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const scalar = /(?:"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;
  const whitespace = () => { while (/\s/.test(text[at] || '') && at < text.length) at++; };
  const take = (character) => { whitespace(); if (text[at++] !== character) throw new TypeError('media control syntax'); };
  const token = (pattern) => {
    whitespace(); pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) throw new TypeError('media control scalar');
    at = pattern.lastIndex;
    return JSON.parse(match[0]);
  };
  take('{');
  whitespace();
  while (text[at] !== '}') {
    const key = token(string);
    if (Object.hasOwn(values, key)) throw new TypeError('media control duplicate');
    take(':'); values[key] = token(scalar); whitespace();
    if (text[at] === '}') break;
    take(',');
  }
  take('}'); whitespace();
  if (at !== text.length) throw new TypeError('media control suffix');
  return values;
}

export function decodeMediaControl(text, profile = 'legacy200') {
  const selected = mediaProfile(profile);
  const control = flatControl(text);
  const keys = control.kind === 'hello'
    ? ['kind', 'v', 'peer', 'fragmentBytes', 'frameBytes', 'flows', 'ttlMs']
    : control.kind === 'frame' ? ['kind', 'v', 'peer', 'flow', 'epoch', 'message', 'total', 'flags']
      : ['kind', 'v', 'peer', 'flow', 'nonce'];
  if (Object.keys(control).length !== keys.length || !keys.every((key) => Object.hasOwn(control, key)) ||
      control.v !== 1 || !nonce(control.peer)) throw new TypeError('media control fields');
  if (control.kind === 'hello') {
    if (control.fragmentBytes !== MEDIA_FRAGMENT || control.frameBytes !== MEDIA_FRAME ||
        control.flows !== MEDIA_FLOWS || control.ttlMs !== selected.ttlMs) throw new TypeError('media profile invalid');
  } else if (control.kind === 'frame') {
    if (!uint(control.flow, 1) || !uint(control.epoch, 1) || !uint(control.total, 1, MEDIA_FRAME) ||
        !flagsValid(control.flags) || typeof control.message !== 'string' || !/^[1-9][0-9]{0,19}$/.test(control.message) ||
        BigInt(control.message) > 0xffffffffffffffffn) throw new TypeError('media announcement invalid');
  } else if (!['bind', 'ready'].includes(control.kind) || !uint(control.flow, 1) || !nonce(control.nonce)) {
    throw new TypeError('media binding invalid');
  }
  return control;
}

export function encodeMediaControl(value, profile = 'legacy200') {
  const text = JSON.stringify(value);
  decodeMediaControl(text, profile);
  return text;
}

export function validateMediaDescription(frame) {
  if (!uint(frame.flow, 1) || !uint(frame.epoch, 1) || typeof frame.message !== 'bigint' || frame.message < 1n ||
      frame.message > 0xffffffffffffffffn || !uint(frame.total, 1, MEDIA_FRAME) || !flagsValid(frame.flags))
    throw new TypeError('media message invalid');
}

function validateFragment(frame) {
  validateMediaDescription(frame);
  if (!uint(frame.offset) || !(frame.data instanceof Uint8Array) || frame.data.length === 0 ||
      frame.data.length > MEDIA_FRAGMENT || frame.offset + frame.data.length > frame.total) {
    throw new TypeError('media fragment invalid');
  }
}

export function decodeMediaFragment(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length <= MEDIA_HEADER || bytes.length > MEDIA_HEADER + MEDIA_FRAGMENT ||
      bytes[0] !== 89 || bytes[1] !== 68 || bytes[2] !== 77 || bytes[3] !== 49 || bytes[29] || bytes[30] || bytes[31])
    throw new TypeError('media fragment header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frame = { flow: view.getUint32(4), epoch: view.getUint32(8), message: view.getBigUint64(12),
    total: view.getUint32(20), offset: view.getUint32(24), flags: bytes[28], data: bytes.subarray(MEDIA_HEADER) };
  validateFragment(frame);
  return frame;
}

export function encodeMediaFragment(frame) {
  validateFragment(frame);
  const bytes = new Uint8Array(MEDIA_HEADER + frame.data.length);
  const view = new DataView(bytes.buffer);
  bytes.set([89, 68, 77, 49]);
  view.setUint32(4, frame.flow); view.setUint32(8, frame.epoch); view.setBigUint64(12, frame.message);
  view.setUint32(20, frame.total); view.setUint32(24, frame.offset); bytes[28] = frame.flags;
  bytes.set(frame.data, MEDIA_HEADER);
  return bytes;
}

export function decodeMediaEnvelope(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length <= MEDIA_ENVELOPE || bytes.length > MEDIA_FRAME ||
      bytes[0] !== 89 || bytes[1] !== 77 || bytes[2] !== 87 || bytes[3] !== 49 || bytes[5] || bytes[6] || bytes[7])
    throw new TypeError('media envelope header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = bytes[4], epoch = view.getUint32(8), createdAtMs = view.getBigUint64(12);
  if (!((flags === 4 && epoch === 0 && createdAtMs === 0n) ||
        (flagsValid(flags) && epoch !== 0 && createdAtMs !== 0n))) throw new TypeError('media envelope class');
  return { flags, epoch, createdAtMs, data: bytes.subarray(MEDIA_ENVELOPE) };
}

// 完整媒体 WS 使用独立边界校验，不能喂给仍有半帧状态的可靠 WS parser。
export function decodeMediaWsFrame(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2 || bytes[0] !== 0x82 || bytes[1] & 0x80)
    throw new TypeError('media websocket profile');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let header = 2, length = bytes[1];
  if (length === 126) {
    if (bytes.length < 4) throw new TypeError('media websocket header truncated');
    header = 4; length = view.getUint16(2);
    if (length < 126) throw new TypeError('media websocket noncanonical length');
  } else if (length === 127) {
    if (bytes.length < 10) throw new TypeError('media websocket header truncated');
    header = 10;
    const wide = view.getBigUint64(2);
    if (wide < 65536n || wide > BigInt(MEDIA_FRAME - header)) throw new TypeError('media websocket length budget');
    length = Number(wide);
  }
  if (length <= MEDIA_ENVELOPE || header + length > MEDIA_FRAME || bytes.length !== header + length)
    throw new TypeError('media websocket frame boundary');
  return decodeMediaEnvelope(bytes.subarray(header));
}
