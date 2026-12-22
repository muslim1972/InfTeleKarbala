// Local-only browser test using the generated worker, real React notice and simulated releases.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const built=JSON.parse(readFileSync('dist/version.json'));
const version=n=>Math.floor(n/100)+'.'+String(n%100).padStart(2,'0');
let n=built.sequence;
const bundle=buildSync({bundle:true,write:false,jsx:'automatic',define:{__APP_VERSION__:'window.running'},
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:
    "import {createRoot} from 'react-dom/client'; import {ReleaseNotice,releaseNumber} from './src/components/layout/ReleaseNotice';window.num=releaseNumber;createRoot(document.getElementById('app')).render(<ReleaseNotice/>);"}}).outputFiles[0].text;
const sw=readFileSync('dist/sw.js','utf8').replace(/https:\/\/cdn.onesignal.com[^"]+/,'/local-stub.js');
const server=createServer((req,res)=>{
  const p=new URL(req.url,'http://localhost').pathname;
  res.setHeader('cache-control','no-store');
  res.setHeader('content-type',p.endsWith('.js')?'application/javascript':p.endsWith('.css')?'text/css':p.endsWith('json')?'application/json':'text/html; charset=utf-8');
  if(p==='/sw.js') return res.end(sw.replace(/"revision":"\w+","url":"index.html"/,'"revision":"test'+n+'","url":"index.html"'));
  if(p==='/version.json') return res.end(JSON.stringify({sequence:n,version:version(n)}));
  if(p==='/local-stub.js') return res.end('');
  if(p==='/notice.js') return res.end(bundle);
  if(p==='/'||p==='/index.html') return res.end('<meta name="app-release" content="'+version(n)+'"><div id="app"></div><script>window.running="'+version(n)+'";navigator.serviceWorker.register("/sw.js")</script><script src="/notice.js"></script>');
  if(/^\/[A-Za-z0-9_./-]+$/.test(p)&&!p.includes('..')&&existsSync('dist'+p))return res.end(readFileSync('dist'+p));
  res.writeHead(404);res.end();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:375,height:760},locale:'ar-IQ'});
  const origin='http://127.0.0.1:'+server.address().port;
  page.setDefaultTimeout(16000);
  await page.goto(origin);
  const success=()=>page.getByText('تم تنزيل التحديث '+version(n)+' بنجاح').waitFor();
  await success();
  assert.deepEqual(await page.evaluate(()=>['0.01','0.09','0.10','0.99','1.00','bad'].map(window.num)),[1,9,10,99,100,-1]);
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.reload();
  await page.waitForTimeout(2300);
  assert.equal(await page.locator('aside').count(),0);
  n++;
  await page.reload();
  await page.evaluate(()=>{document.body.insertAdjacentHTML('beforeend','<input value="draft">');});
  await page.getByText(/يرجى إعادة تشغيل التطبيق/).waitFor();
  assert.equal(await page.locator('input').inputValue(),'draft');
  await page.getByRole('button',{name:'إعادة التشغيل الآن'}).click();
  await success();
  assert.equal(await page.evaluate(()=>window.running),version(n));
  n++;
  await page.reload();
  await success();
  assert.equal(await page.evaluate(()=>window.running),version(n));
  console.log('PASS installed, repeat suppressed, preserves form, restart, automatic activation, decimal rollover');
} finally { await browser?.close();server.close(); }
