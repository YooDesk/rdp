// Explicit carrier-lanes.v1 only. SDP/ICE values must never enter diagnostics.
import {CARRIER_LANES_PROTOCOL,encodeLaneBinding} from './carrier-lanes.js';
const SDP_PREFIX='a=x-raccess-lane:',CANDIDATE_PREFIX='raccess-lane-v1:';
const MAX_SDP=49152,MAX_LINES=256;

function identity(role,generation){
  encodeLaneBinding({protocol:CARRIER_LANES_PROTOCOL,kind:'bind',role,generation});
}
const marker=line=>line.slice(0,SDP_PREFIX.length).toLowerCase()===SDP_PREFIX;
function lines(text){
  if(typeof text!=='string'||!text.length||text.length>MAX_SDP||new TextEncoder().encode(text).length>MAX_SDP||!text.endsWith('\r\n'))
    throw new TypeError('carrier SDP size or framing');
  const result=text.slice(0,-2).split('\r\n');
  if(result.length>MAX_LINES||result[0]!=='v=0'||result.some(line=>/[\0\r\n]/.test(line)||/^[ \t]/.test(line)))
    throw new TypeError('carrier SDP lines');
  const media=result.filter(line=>line.startsWith('m='));
  if(media.length!==1||!media[0].startsWith('m=application '))throw new TypeError('carrier SDP media scope');
  return result;
}
export function encodeLaneSDP(text,role,generation){
  identity(role,generation);const result=lines(text);
  if(result.length>=MAX_LINES||result.some(marker))throw new TypeError('carrier SDP already tagged or full');
  result.splice(result.findIndex(line=>line.startsWith('m=')),0,`${SDP_PREFIX}1 ${role} ${generation}`);
  const output=result.join('\r\n')+'\r\n';
  if(new TextEncoder().encode(output).length>MAX_SDP)throw new TypeError('carrier SDP size');
  return output;
}
export function decodeLaneSDP(text){
  const result=lines(text),indices=result.flatMap((line,index)=>marker(line)?[index]:[]);
  if(indices.length!==1||indices[0]>=result.findIndex(line=>line.startsWith('m=')))throw new TypeError('carrier SDP role marker');
  const at=indices[0];
  if(!result[at].startsWith(SDP_PREFIX))throw new TypeError('carrier SDP role case');
  const parts=result[at].slice(SDP_PREFIX.length).split(' ');
  if(parts.length!==3||parts[0]!=='1')throw new TypeError('carrier SDP role version');
  const [,role,generation]=parts;identity(role,generation);result.splice(at,1);
  return {role,generation,sdp:result.join('\r\n')+'\r\n'};
}
function fragment(value){
  if(typeof value!=='string'||value.length>256||!/^[A-Za-z0-9+/]*$/.test(value))throw new TypeError('carrier ICE fragment');
}
export function encodeCandidateRoute(role,generation,usernameFragment){
  identity(role,generation);const raw=usernameFragment??'';fragment(raw);
  return `${CANDIDATE_PREFIX}${role}:${generation}:${raw}`;
}
export function decodeCandidateRoute(text){
  if(typeof text!=='string'||text.length>320||!text.startsWith(CANDIDATE_PREFIX))throw new TypeError('carrier candidate route');
  const parts=text.slice(CANDIDATE_PREFIX.length).split(':');
  if(parts.length!==3)throw new TypeError('carrier candidate route shape');
  const [role,generation,raw]=parts;identity(role,generation);fragment(raw);
  return {role,generation,usernameFragment:raw||null};
}
