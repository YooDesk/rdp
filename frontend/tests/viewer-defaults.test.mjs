import test from 'node:test';
import assert from 'node:assert/strict';
import {viewerDefaults} from '../packages/transport/viewer-defaults.js';
test('Desk defaults to v2 expiry profile', () => {
  assert.deepEqual(viewerDefaults('desk'), {carrierLanes:true, mediaRecoveryProfile:'dependency2-expiry2000', requestedPath:undefined});
  assert.equal(viewerDefaults('desk','?transport=turn').requestedPath, 'turn');
});
test('historical and WSS selections remain available; other products keep their defaults', () => {
  for (const query of ['?carrier_lanes=0','?transport=wss','?transport=resume']) {
    assert.equal(viewerDefaults('desk',query).carrierLanes, false);
    assert.equal(viewerDefaults('desk',query).mediaRecoveryProfile, 'legacy200');
  }
  for (const product of ['ssh','vnc','rdp','webservice']) assert.equal(viewerDefaults(product).carrierLanes,false);
});
