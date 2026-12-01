import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mediaProfile} from '../packages/transport/media-profile.js';
import {MediaPeerV2} from '../packages/transport/media-peer-v2.js';
import {encodeControlV2} from '../packages/transport/media-wire-v2.js';
const vectors=JSON.parse(readFileSync(new URL('../../protocol/media-expiry-profile-v1-vectors.json',import.meta.url),'utf8'));
class Channel extends EventTarget{
  constructor(protocol,{flow,ordered=true,ttl=null,retries=null}={}){
    super();Object.assign(this,{protocol,label:protocol+(flow?':'+flow:''),ordered,
      maxPacketLifeTime:ttl,maxRetransmits:retries,readyState:'open'});
  }
  send(){}
  close(){if(this.readyState==='closed')return;this.readyState='closed';this.dispatchEvent(new Event('close'));}
}
test('shared expiry profiles retain exact requests and explicit channel reliability',()=>{
  for(const vector of vectors.profiles){
    const selected=mediaProfile(vector.name);
    assert.equal(selected.request,vector.request);assert.equal(selected.suffix,vector.suffix);
    assert.equal(selected.criticalTtlMs,vector.criticalLifetimeMs);
    const peer=new MediaPeerV2(new EventTarget(),{profile:vector.name});
    try{
      const cap=new Channel('raccess.media-cap.v2'+vector.suffix);peer.accept(cap);
      cap.dispatchEvent(new MessageEvent('message',{data:encodeControlV2({kind:'hello',v:2,
        peer:'1'.repeat(32),fragmentBytes:4096,frameBytes:33554432,flows:4,ttlMs:200})}));
      assert(peer.available);
      for(const kind of ['critical','normal']){
        const ttl=kind==='critical'?vector.criticalLifetimeMs:vector.normalLifetimeMs;
        peer.accept(new Channel('raccess.media-'+kind+'.v2'+vector.suffix,{flow:7,ordered:false,ttl}));
      }
      assert.equal(peer.flows.size,1);
    }finally{peer.close();}
  }
});
test('cross-profile channels and mismatched critical lifetimes are rejected',()=>{
  for(const vector of vectors.profiles){
    const peer=new MediaPeerV2(new EventTarget(),{profile:vector.name});
    try{
      const other=vectors.profiles.find(p=>p.name!==vector.name);
      assert.throws(()=>peer.accept(new Channel('raccess.media-cap.v2'+other.suffix)));
      assert.throws(()=>peer.accept(new Channel('raccess.media-critical.v2'+other.suffix,
        {flow:7,ordered:false,ttl:other.criticalLifetimeMs})));
      assert.throws(()=>peer.accept(new Channel('raccess.media-critical.v2'+vector.suffix,
        {flow:7,ordered:false,ttl:vector.criticalLifetimeMs===null?2000:null})));
      assert.throws(()=>peer.accept(new Channel('raccess.media-critical.v2'+vector.suffix,
        {flow:7,ordered:false,ttl:vector.criticalLifetimeMs,retries:1})));
      assert.equal(peer.flows.size,0);
    }finally{peer.close();}
  }
  assert.throws(()=>mediaProfile('dependency2.expiry2000'));
  assert.throws(()=>new MediaPeerV2(new EventTarget(),{profile:'legacy200'}));
});
