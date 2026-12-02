import test from 'node:test';
import assert from 'node:assert/strict';
import {viewerDefaults} from '../packages/transport/viewer-defaults.js';
test('Desk defaults to v2 expiry profile', () => {
  for (const productID of ['yoodesk', 'custom-host', 'ssh', 'desk']) {
    const pathname = `/${productID}/webclient/desk/`;
    assert.deepEqual(viewerDefaults(productID, '', pathname), {carrierLanes:true, mediaRecoveryProfile:'dependency2-expiry2000', requestedPath:undefined});
    assert.equal(viewerDefaults(productID,'?transport=turn',pathname).requestedPath, 'turn');
  }
});
test('historical and WSS selections remain available; other products keep their defaults', () => {
  for (const query of ['?carrier_lanes=0','?transport=wss','?transport=resume']) {
    assert.equal(viewerDefaults('yoodesk',query,'/yoodesk/webclient/desk/').carrierLanes, false);
    assert.equal(viewerDefaults('yoodesk',query,'/yoodesk/webclient/desk/').mediaRecoveryProfile, 'legacy200');
  }
  for (const productID of ['yoodesk','desk']) for (const business of ['ssh','vnc','rdp','webservice'])
    assert.equal(viewerDefaults(productID,'',`/${productID}/webclient/${business}/`).carrierLanes,false);
});

test('only the current branded Desk entry selects lanes by default', () => {
  for (const pathname of ['', '/other/webclient/desk/', '/yoodesk/webclient/assets/desk/', '/yoodesk/webclient/desk/extra'])
    assert.equal(viewerDefaults('yoodesk','',pathname).carrierLanes,false);
  assert.equal(viewerDefaults('yoodesk','?carrier_lanes=1','/yoodesk/webclient/desk/').carrierLanes,true);
});
