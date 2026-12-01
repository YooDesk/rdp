// Preferences never replace authenticated admission.
export function viewerDefaults(productID, search = '') {
  const query = new URLSearchParams(search);
  const transport = query.get('transport');
  const lanes = query.get('carrier_lanes');
  const carrierLanes = lanes === '1' || (lanes !== '0' && productID === 'desk' &&
    !['wss', 'websocket', 'resume'].includes(transport));
  return {
    carrierLanes,
    mediaRecoveryProfile: query.get('media_profile') || (carrierLanes ? 'dependency2-expiry2000' : 'legacy200'),
    requestedPath: transport === 'wss' ? 'websocket' : transport || (carrierLanes ? undefined : 'resume'),
  };
}
