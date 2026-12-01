// Unadvertised dependency-v2 candidate. Do not reinterpret v1 ordinary pictures.
const MAX=32*1024*1024, U64=0xffffffffffffffffn;
const uint=(n,min=0,max=0xffffffff)=>Number.isInteger(n)&&n>=min&&n<=max;
function description(d) {
  if(!uint(d.epoch,1)||typeof d.message!=='bigint'||d.message<1n||d.message>U64||
    typeof d.required!=='bigint'||d.required<0n||d.required>U64||
    !(d.flags===3?d.required===0n:(d.flags===0||d.flags===1)&&d.required>0n&&d.required<d.message))
    throw new TypeError('v2 picture dependency');
}
function fragment(f) {
  description(f);
  if(!uint(f.flow,1)||!uint(f.total,1,MAX)||!uint(f.offset)||!(f.data instanceof Uint8Array)||
    !f.data.length||f.data.length>4096||f.offset+f.data.length>f.total)throw new TypeError('v2 fragment range');
}
export function decodeFragmentV2(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<=40||bytes.length>4136||
    bytes[0]!==89||bytes[1]!==68||bytes[2]!==77||bytes[3]!==50||bytes[37]||bytes[38]||bytes[39])
    throw new TypeError('v2 fragment header');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const f={flow:v.getUint32(4),epoch:v.getUint32(8),message:v.getBigUint64(12),required:v.getBigUint64(20),
    total:v.getUint32(28),offset:v.getUint32(32),flags:bytes[36],data:bytes.subarray(40)};
  fragment(f);return f;
}
export function encodeFragmentV2(f) {
  fragment(f);
  const bytes=new Uint8Array(40+f.data.length),v=new DataView(bytes.buffer);
  bytes.set([89,68,77,50]);v.setUint32(4,f.flow);v.setUint32(8,f.epoch);
  v.setBigUint64(12,f.message);v.setBigUint64(20,f.required);v.setUint32(28,f.total);v.setUint32(32,f.offset);
  bytes[36]=f.flags;bytes.set(f.data,40);return bytes;
}
export function decodeEnvelopeV2(bytes) {
  if(!(bytes instanceof Uint8Array)||bytes.length<=36||bytes.length>MAX-10||
    bytes[0]!==89||bytes[1]!==77||bytes[2]!==87||bytes[3]!==50||bytes[5]||bytes[6]||bytes[7])
    throw new TypeError('v2 envelope header');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const f={flags:bytes[4],epoch:v.getUint32(8),message:v.getBigUint64(12),required:v.getBigUint64(20),
    createdAtMs:v.getBigUint64(28),data:bytes.subarray(36)};
  if(f.flags===4){
    if(f.epoch||f.message||f.required||f.createdAtMs)throw new TypeError('v2 reliable metadata');
  }else{description(f);if(f.createdAtMs===0n)throw new TypeError('v2 creation time');}
  return f;
}
export class SenderV2 {
  constructor(){this.epoch=0;this.message=0n;this.required=0n;}
  accept(d){
    description(d);
    if(d.message!==this.message+1n||(d.flags===3?d.epoch!==this.epoch+1:
      !this.epoch||d.epoch!==this.epoch||d.required!==this.required))throw new TypeError('v2 required chain');
    this.epoch=d.epoch;this.message=d.message;if(d.flags&1)this.required=d.message;
  }
}
function decimal(text) {
  if(typeof text!=='string'||!/^[1-9][0-9]{0,19}$/.test(text)||BigInt(text)>U64)throw new TypeError('v2 positive decimal');
  return BigInt(text);
}
export function decodeDropReceiptV2(text) {
  if(typeof text!=='string'||new TextEncoder().encode(text).length>1024)throw new TypeError('v2 receipt size');
  JSON.parse(text); // Validate JSON grammar before lexing exact top-level keys.
  let at=0;
  const values=Object.create(null),string=/"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const scalar=/(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;
  const ws=()=>{while(at<text.length&&/\s/.test(text[at]))at++;};
  const take=c=>{ws();if(text[at++]!==c)throw new TypeError('v2 receipt syntax');};
  const token=pattern=>{ws();pattern.lastIndex=at;const m=pattern.exec(text);if(!m)throw new TypeError('v2 receipt token');at=pattern.lastIndex;return JSON.parse(m[0]);};
  const value=()=>{
    ws();if(text[at]==='"')return token(string);
    if(text[at]!=='[')return token(scalar);
    at++;ws();const result=[];
    while(text[at]!==']'){result.push(token(string));ws();if(text[at]===']')break;take(',');}
    at++;return result;
  };
  take('{');ws();
  while(text[at]!=='}'){
    const key=token(string);if(Object.hasOwn(values,key))throw new TypeError('v2 duplicate receipt field');
    take(':');values[key]=value();ws();if(text[at]==='}')break;take(',');
  }
  take('}');ws();
  if(at!==text.length||Object.keys(values).length!==4||!['type','v','media_epoch','messages'].every(k=>Object.hasOwn(values,k))||
    values.type!=='media_drop'||values.v!==2||!uint(values.media_epoch,1)||!Array.isArray(values.messages)||
    !values.messages.length||values.messages.length>16)throw new TypeError('v2 receipt shape');
  let previous=0n;for(const id of values.messages){const n=decimal(id);if(n<=previous)throw new TypeError('v2 receipt order');previous=n;}
  return values;
}

export function validateDescriptionV2(d) {
  description(d);
  if (!uint(d.flow,1) || !uint(d.total,1,MAX)) throw new TypeError('v2 description range');
  return d;
}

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

export const RESET_FENCE_PROTOCOL = 'raccess.media-reset-fence.v1';
export function decodeResetFenceV1(text) {
  const c = flatControl(text), keys = ['type','v','fence','media_epoch'];
  if (Object.keys(c).length !== keys.length || !keys.every(k => Object.hasOwn(c,k)) ||
      c.type !== 'video_reset_fence' || c.v !== 1 || !uint(c.fence,1) || !uint(c.media_epoch,1))
    throw new TypeError('media reset fence fields');
  return c;
}

export function decodeControlV2(text) {
  const c = flatControl(text);
  const keys = c.kind === 'hello' ? ['kind','v','peer','fragmentBytes','frameBytes','flows','ttlMs']
    : c.kind === 'frame' ? ['kind','v','peer','flow','epoch','message','required','total','flags']
    : ['kind','v','peer','flow','nonce'];
  const nonce = n => typeof n === 'string' && /^[0-9a-f]{32}$/.test(n) && !/^0+$/.test(n);
  if (Object.keys(c).length !== keys.length || !keys.every(k => Object.hasOwn(c,k)) || c.v !== 2 || !nonce(c.peer))
    throw new TypeError('v2 control fields');
  if (c.kind === 'hello') {
    if (c.fragmentBytes !== 4096 || c.frameBytes !== MAX || c.flows !== 4 || c.ttlMs !== 200)
      throw new TypeError('v2 control profile');
  } else if (c.kind === 'frame') {
    const message = decimal(c.message);
    if (typeof c.required !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(c.required))
      throw new TypeError('v2 required decimal');
    validateDescriptionV2({...c,message,required:BigInt(c.required)});
  } else if (!['bind','ready'].includes(c.kind) || !uint(c.flow,1) || !nonce(c.nonce))
    throw new TypeError('v2 binding');
  return c;
}
export function encodeControlV2(value) {
  const text = JSON.stringify(value);
  decodeControlV2(text);
  return text;
}

export function decodeWsFrameV2(bytes) {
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
    if (wide < 65536n || wide > BigInt(MAX - header)) throw new TypeError('media websocket length budget');
    length = Number(wide);
  }
  if (length <= 36 || header + length > MAX || bytes.length !== header + length)
    throw new TypeError('media websocket frame boundary');
  return decodeEnvelopeV2(bytes.subarray(header));
}
