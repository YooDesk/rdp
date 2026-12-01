import assert from 'node:assert/strict';
import test from 'node:test';
import {resumableMux} from '../packages/transport/resume-mux.js';

function clock(){
  let time=0,next=0;const jobs=new Map();
  return {now:()=>time,setTimer(fn,delay){jobs.set(++next,{fn,at:time+delay});return next;},
    clearTimer:id=>jobs.delete(id),get pending(){return jobs.size;},
    advance(ms){const end=time+ms;for(;;){
      const due=[...jobs].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!due)break;jobs.delete(due[0]);time=due[1].at;due[1].fn();
    }time=end;}};
}
class Channel extends EventTarget {
  readyState='open';bufferedAmount=0;sent=[];
  send(bytes){this.sent.push(bytes.slice());}
  close(){this.readyState='closed';}
  receive(bytes){this.dispatchEvent(new MessageEvent('message',{data:bytes.buffer}));}
  acknowledge(){
    const end=this.sent.filter(b=>b[0]===0).reduce((n,b)=>Math.max(n,Number(new DataView(b.buffer).getBigUint64(1))+b.length-11),0);
    const ack=new Uint8Array(11);ack[0]=1;new DataView(ack.buffer).setBigUint64(1,BigInt(end));this.receive(ack);
  }
}
function fixture(){
  const timer=clock(),lost=[],reasons=[],channel=new Channel();
  const session=resumableMux({...timer,onCarrierLost:(generation,reason)=>{lost.push(generation);reasons.push(reason);}});
  return {timer,lost,reasons,channel,session};
}

test('blackholed sent bytes retire only the carrier and leave the mux resumable',()=>{
  const f=fixture();try{
    f.session.activate(1,f.channel);f.session.mux.openStream();
    f.timer.advance(3249);assert.deepEqual(f.lost,[]);f.timer.advance(1);
    assert.deepEqual(f.lost,[1]);assert.equal(f.session.attached,false);
    assert.deepEqual(f.reasons,['ack-stalled']);
    assert.equal(f.session.mux.closed,false);assert.equal(f.channel.readyState,'closed');
    const replacement=new Channel();replacement.readyState=1;f.session.activate(2,replacement);
    assert.equal(f.session.attached,true);assert(replacement.sent.some(b=>b[0]===0),'unconfirmed bytes must replay');
    f.timer.advance(10000);assert.deepEqual(f.lost,[1]);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('idle and locally backpressured channels are not mistaken for blackholes',()=>{
  const f=fixture();try{
    f.channel.bufferedAmount=65536;f.session.activate(1,f.channel);
    f.timer.advance(20000);assert.deepEqual(f.lost,[]);
    f.session.mux.openStream();f.timer.advance(20000);assert.deepEqual(f.lost,[]);
    f.channel.bufferedAmount=0;f.channel.dispatchEvent(new Event('bufferedamountlow'));
    f.timer.advance(3250);assert.deepEqual(f.lost,[1]);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('acknowledgment progress keeps a slow but working carrier alive',()=>{
  const f=fixture();try{
    f.session.activate(1,f.channel);const stream=f.session.mux.openStream();
    for(let i=0;i<6;i++){
      f.timer.advance(2000);f.channel.acknowledge();f.timer.advance(250);stream.write(Uint8Array.of(i));
    }
    assert.deepEqual(f.lost,[]);assert.equal(f.session.attached,true);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('confirmed high-latency carriers retain four round trips of recovery time',async()=>{
  const f=fixture();try{
    const confirmed=f.session.confirm(1,f.channel);const preface=f.channel.sent[0];
    f.timer.advance(2000);f.channel.receive(preface);await confirmed;
    f.session.mux.openStream();f.timer.advance(8249);assert.deepEqual(f.lost,[]);
    f.timer.advance(1);assert.deepEqual(f.lost,[1]);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('duplicate acknowledgments do not postpone loss detection',()=>{
  const f=fixture();try{
    f.session.activate(1,f.channel);f.session.mux.openStream();
    const duplicate=new Uint8Array(11);duplicate[0]=1;
    for(let i=0;i<12;i++){f.timer.advance(250);f.channel.receive(duplicate);}
    f.timer.advance(250);assert.deepEqual(f.lost,[1]);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('replacing a carrier cancels its old watchdog',()=>{
  const f=fixture();try{
    f.session.activate(1,f.channel);f.session.mux.openStream();f.timer.advance(2000);
    const replacement=new Channel();f.session.activate(2,replacement);replacement.acknowledge();
    f.timer.advance(20000);assert.deepEqual(f.lost,[]);assert.equal(f.session.attached,true);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});

test('physical closure has a distinct bounded recovery reason',()=>{
  const f=fixture();try{
    f.session.activate(1,f.channel);f.channel.dispatchEvent(new Event('close'));
    assert.deepEqual(f.reasons,['carrier-closed']);assert.equal(f.session.mux.closed,false);
  }finally{f.session.close();}assert.equal(f.timer.pending,0);
});
