// Preferences never replace authenticated admission.
export function viewerDefaults(productID, search = '', pathname = '') {
  const query = new URLSearchParams(search);
  const transport = query.get('transport');
  const lanes = query.get('carrier_lanes');
  // productID is the deployment brand (e.g. yoodesk), not the business type.
  const deskEntry = pathname === `/${productID}/webclient/desk/`;
  const carrierLanes = lanes === '1' || (lanes !== '0' && deskEntry &&
    !['wss', 'websocket', 'resume'].includes(transport));
  return {
    carrierLanes,
    mediaRecoveryProfile: query.get('media_profile') || (carrierLanes ? 'dependency2-expiry2000' : 'legacy200'),
    requestedPath: transport === 'wss' ? 'websocket' : transport || (carrierLanes ? undefined : 'resume'),
  };
}
