// Exercise the compiled kiosk worker in a clean, disposable, loopback-only origin.
// --candidate previews a scoped cleanup in memory only. Never changes dist or the server.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const html = readFileSync('dist/kiosk/index.html', 'utf8');
const registration = html.match(/register\(['"](\/sw-kiosk\.js[^'"]*)['"],\s*\{\s*scope:\s*['"](\/kiosk)['"]/);
assert.ok(registration, 'review kiosk registration');
const candidate = process.argv.includes('--candidate');
const original = readFileSync('dist/sw-kiosk.js', 'utf8');
const worker = candidate ? original.replace('key !== KIOSK_CACHE',
  "key.startsWith('kiosk-cache-') && key !== KIOSK_CACHE") : original;
if (candidate) assert.notEqual(worker, original);
const current = worker.match(/const KIOSK_CACHE = ['"]([^'"]+)/)?.[1];
assert.ok(current);
const server = createServer((req, res) => {
  if (req.url === registration[1]) res.writeHead(200, {'Content-Type':'text/javascript'}).end(worker);
  else if (req.url === '/kiosk') res.writeHead(200, {'Content-Type':'text/html'}).end('<title>P1</title>');
  else res.writeHead(404).end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({channel:'chrome', headless:true});
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/kiosk');
  const keep = ['workbox-precache-main', 'band-assets', current];
  const saved = await page.evaluate(async ({keep, url, scope}) => {
    for (const name of [...keep, 'kiosk-cache-old']) await caches.open(name);
    const reg = await navigator.serviceWorker.register(url, {scope});
    await Promise.race([new Promise((resolve, reject) => {
      const worker = reg.installing || reg.waiting || reg.active;
      const check = () => {
        if (worker.state === 'activated') resolve();
        if (worker.state === 'redundant') reject(new Error('activation failed'));
      };
      worker.addEventListener('statechange', check);
      check();
    }), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000))]);
    return caches.keys();
  }, {keep, url:registration[1], scope:registration[2]});
  const lost = keep.filter(name => !saved.includes(name));
  const ok = !lost.length && !saved.includes('kiosk-cache-old');
  console.log(JSON.stringify({candidate, lost, saved, ok}));
  if (!ok) process.exitCode = 1;
} finally {
  await browser?.close();
  server.close();
}
