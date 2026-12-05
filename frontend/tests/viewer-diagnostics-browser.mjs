import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const source = await readFile(new URL('../packages/viewer/diagnostics.js', import.meta.url));
const server = createServer((request, response) => {
  response.setHeader(
    'Content-Type',
    request.url === '/diagnostics.js'
      ? 'text/javascript; charset=utf-8'
      : 'text/html; charset=utf-8',
  );
  if (request.url === '/diagnostics.js') return response.end(source);
  const mode = new URL(request.url, 'http://localhost').searchParams.get('mode') || 'lan';
  const deferred = new URL(request.url, 'http://localhost').searchParams.has('deferred');
  response.end(`<!doctype html><html data-product-id="yoodesk" data-capability="rdp"><body>
    <div class="terminal-tools"><span id="status" data-state="active"></span></div>
    <script type="module">
      import {viewerDiagnostics} from '/diagnostics.js';
      window.WebSocket=class extends EventTarget {send(){} };
      window.originalSocket=window.WebSocket;
      const mode=${JSON.stringify(mode)};
      const transport=mode==='lan'?null:{getTransportState:async()=>({path:mode,pair:{local:mode==='turn'?'relay':'host',remote:'host',rttMs:450,bytesSent:40,bytesReceived:80,address:'secret-address'},grant:'secret-grant'})};
      const ready=${deferred} ? new Promise(resolve=>{window.releaseReady=()=>resolve(transport);}) : Promise.resolve(transport);
      window.api=viewerDiagnostics({ready:()=>ready,product:'yoodesk',capability:'rdp'});
      window.openTraffic=()=>{
        const socket=new WebSocket('ws://'+location.host+'/yoodesk/webclient/rdp/api/v2/sessions/fixture/stream/');
        socket.send('中文');socket.dispatchEvent(new MessageEvent('message',{data:new Uint8Array(4).buffer}));
      };
    </script></body></html>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(
  process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {},
);
try {
  for (const mode of ['lan', 'stun', 'turn', 'websocket']) {
    const page = await browser.newPage();
    await page.goto(`${base}/?mode=${mode}`);
    await page.waitForFunction(() => window.api && window.WebSocket !== window.originalSocket);
    await page.evaluate(() => window.openTraffic());
    await page.locator('#connection-diagnostics').click();
    await page.locator('dialog[open]').waitFor();
    const text = await page.locator('.viewer-diagnostics-report').innerText();
    assert.ok(
      text.includes(
        mode === 'lan'
          ? '局域网'
          : mode === 'stun'
            ? 'STUN 直连'
            : mode === 'turn'
              ? 'TURN 中继'
              : 'WSS 中继',
      ),
    );
    assert.ok(!text.includes('FPS'));
    let snapshot = await page.evaluate(() => window.api.snapshot());
    assert.equal(snapshot.application.sent, 6);
    assert.equal(snapshot.application.received, 4);
    assert.ok(!JSON.stringify(snapshot).includes('secret-'));
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await page.evaluate((base) => {
      const frame = document.createElement('iframe');
      frame.src = base + '/?mode=lan';
      document.body.append(frame);
    }, base);
    await page.waitForFunction(() => document.querySelector('iframe').contentWindow.api);
    const child = page.frames().find((frame) => frame !== page.mainFrame());
    await child.waitForFunction(() => window.WebSocket !== window.originalSocket);
    assert.equal(await child.locator('#connection-diagnostics').count(), 0);
    await child.evaluate(() => window.openTraffic());
    snapshot = await page.evaluate(() => window.api.snapshot());
    assert.equal(snapshot.application.sent, 12);
    assert.equal(snapshot.application.received, 8);
    await page.evaluate(() => {
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      if (window.WebSocket !== window.originalSocket) throw Error('socket wrapper not restored');
      dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await page.waitForFunction(() => window.WebSocket !== window.originalSocket);
    await page.evaluate(() => window.openTraffic());
    assert.equal((await page.evaluate(() => window.api.snapshot())).application.sent, 18);
    await page.evaluate(() => {
      for (let index = 0; index < 150; index++) dispatchEvent(new Event('offline'));
    });
    assert.equal((await page.evaluate(() => window.api.snapshot())).events.length, 120);
    await page.close();
    console.log(`PASS viewer diagnostics ${mode}, child aggregation, scoped sockets and lifecycle`);
  }
  const page = await browser.newPage();
  await page.goto(`${base}/?mode=stun&deferred=1`);
  await page.waitForFunction(() => window.releaseReady);
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    window.releaseReady();
  });
  await page.waitForFunction(() => window.WebSocket !== window.originalSocket);
  await page.evaluate(() => window.openTraffic());
  const snapshot = await page.evaluate(() => window.api.snapshot());
  assert.equal(snapshot.application.sent, 6);
  assert.equal(snapshot.events.filter((entry) => entry.type === 'transport-ready').length, 1);
  await page.close();
  console.log('PASS pending transport startup cannot revive an old diagnostics generation');
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
