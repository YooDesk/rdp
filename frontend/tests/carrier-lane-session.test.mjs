import test from 'node:test';
import assert from 'node:assert/strict';
import {connectLaneSession} from '../packages/transport/carrier-lane-session.js';

const options = {capabilities:['carrier-lanes.v1'],context:{sessionID:'original'},grant:'original-grant',signaling:{}};
function fixture() {
  const calls = [], requests = [], closed = [];
  const dial = async value => {
    const role = value.carrierLane.role;calls.push(value);
    return {http:{context:value.context,mux:{role},request(input,init) { requests.push({role,input,init});return Promise.resolve(role); }},
      mux:{role},mediaPeer:{available:true},leaseVersion:'1',
      selectedPair:async () => ({local:'host',remote:'host',role}),close() { closed.push(role); }};
  };
  return {calls,requests,closed,dial};
}

test('three connections share original authorization and route file requests without replay', async () => {
  const f = fixture(), group = await connectLaneSession(options,f.dial);
  try {
    assert.deepEqual(f.calls.map(call => call.carrierLane.role),['interactive','bulk','media']);
    for (const call of f.calls) {
      assert.equal(call.context,options.context);assert.equal(call.signaling,options.signaling);assert.equal(call.grant,options.grant);
      assert.equal(call.enableMedia,call.carrierLane.role === 'media');
    }
    assert.equal(await group.http.request('/input',{method:'POST'}),'interactive');
    const body = new ReadableStream();
    assert.equal(await group.http.request('/endpoint',{method:'POST',body,raccessLane:'bulk'}),'bulk');
    assert.equal(f.requests[1].init.body,body);
    assert.deepEqual(f.requests.map(request => request.role),['interactive','bulk']);
    assert.equal(group.mediaAvailable,true);
    assert.deepEqual(Object.keys(await group.selectedPairs()),['interactive','bulk','media']);
    await assert.rejects(group.http.request('/endpoint',{raccessLane:'media'}), /invalid/);
  } finally { group.close(); }
  assert.deepEqual(f.closed.sort(),['bulk','interactive','media']);
});

test('startup failure aborts and closes successful and late sibling connections', async () => {
  const f = fixture();
  await assert.rejects(connectLaneSession(options,async value => {
    if (value.carrierLane.role === 'bulk') throw new Error('bulk failed');
    await Promise.resolve();return f.dial(value);
  }));
  assert.deepEqual(f.closed.sort(),['interactive','media']);
});

test('startup deadline cannot close an established group; explicit close ends all lanes', async () => {
  const f = fixture(), controller = new AbortController();
  const group = await connectLaneSession({...options,signal:controller.signal},f.dial);
  controller.abort();assert.equal(f.closed.length,0);group.close();
  assert.equal(f.closed.length,3);
  await assert.rejects(group.http.request('/input'), /closed/);
  assert.equal(f.requests.length,0);
});

test('missing negotiated capability fails before creating any connection', async () => {
  const f = fixture();
  await assert.rejects(connectLaneSession({...options,capabilities:[]},f.dial), /negotiated/);
  assert.equal(f.calls.length,0);
});
