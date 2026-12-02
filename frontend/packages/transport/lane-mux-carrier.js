import {encodeStreamHeader} from './http.js';

// A bounded carrier inside the already authenticated canonical yamux. It is
// only transport framing: HTTP operations and their replies are never replayed.
export async function connectMuxCarrier({parent,context,acceptCarrier,signal}) {
  signal?.throwIfAborted();
  const stream=parent.mux.openStream();
  const channel=new EventTarget();
  channel.readyState=1;channel.binaryType='arraybuffer';
  Object.defineProperty(channel,'bufferedAmount',{get:()=>stream.sendBufferLen});
  channel.send=bytes=>{
    if(channel.readyState!==1)throw new Error('nested carrier closed');
    stream.write(bytes instanceof Uint8Array?bytes:new Uint8Array(bytes));
  };
  const close=()=>{
    if(channel.readyState===3)return;
    channel.readyState=3;stream.reset();channel.dispatchEvent(new Event('close'));
  };
  channel.close=close;
  stream.onClose=close;
  stream.onData=bytes=>{
    const copy=bytes.slice();stream.consume(bytes.length);
    channel.dispatchEvent(new MessageEvent('message',{data:copy.buffer}));
  };
  stream.onDrain=()=>channel.dispatchEvent(new Event('bufferedamountlow'));
  const pair=()=>parent.selectedPair();
  signal?.addEventListener('abort',close,{once:true});
  try {
    await stream.writeAsync(encodeStreamHeader({kind:'carrier_lane_v1',session_id:context.sessionID,
      negotiation_generation:context.generation,role:'bulk'}));
    signal?.throwIfAborted();
    await acceptCarrier(channel,pair);
    return {selectedPair:pair,close};
  }catch(error){close();throw error;}
  finally{signal?.removeEventListener('abort',close);}
}
