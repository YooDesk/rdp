// Retain only the authorized device selector so a top-level reload can obtain
// fresh page authority instead of reusing a released page generation.
export function rememberViewerDevice(productID, deviceID, context = window) {
  const prefix = `/${productID}/webclient/`;
  if (context.parent !== context || typeof deviceID !== 'string' || !deviceID ||
      !context.location.pathname.startsWith(prefix) ||
      !['desk/', 'vnc/', 'ssh/', 'rdp/'].includes(context.location.pathname.slice(prefix.length))) return;
  const entry = new URL(context.location.href);
  entry.searchParams.set('device_id', deviceID);
  context.history.replaceState(context.history.state, '', entry.pathname + entry.search + entry.hash);
}
