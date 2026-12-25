// السبلاش أول ما يُرسم وبلا انقطاع. node run.mjs <مجلد بناء برقم إصدار>
import {chromium} from 'playwright-core'; import http from 'http'; import fs from 'fs'; import path from 'path';
const here=import.meta.dirname,root=path.resolve(here,'../../..'),dist=process.argv[2]; let good=0,bad=0; const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const m=JSON.parse(fs.readFileSync(path.join(dist,'manifest.json'),'utf8'));
for(const i of m.icons){const p=fs.readFileSync(path.join(dist,i.src.split('?')[0]));ok(p.readUInt32BE(16)+'x'+p.readUInt32BE(20)===i.sizes,'قياس '+i.src)}
ok(m.id==='/'&&m.background_color==='#ffffff'&&m.icons.every(i=>/^\/app-icon/.test(i.src)),'ملف التعريف',m);
const html=fs.readFileSync(path.join(dist,'index.html'),'utf8');ok(!/moc-emblem-->|\{\/\*/.test(html)&&/id="boot-splash"[^>]*>\s*<svg/.test(html),'الشعار داخل الصفحة');
ok(!/boot-splash/.test(fs.readFileSync(path.join(dist,'kiosk/index.html'),'utf8')),'الطرفية دون إطار السبلاش');
ok(m.icons.filter(i=>i.purpose==='maskable').length===2&&m.icons.filter(i=>i.purpose==='any').length===2,'أيقونتا أندرويد وأيقونتا بقية الأجهزة');ok((html.match(/app-icon-/g)||[]).length===4&&!/"\/icon-/.test(html),'المتصفح والآيفون على شعار الوزارة');
ok(!fs.readdirSync(dist).some(f=>/^(manifest-android|splash-|icon-launcher)/.test(f)),'لا ملفات من الحلول السابقة');
const types={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',png:'image/png',woff2:'font/woff2'},CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:";
let jsDelay=0,breakMain=false;
const srv=http.createServer((q,r)=>{const u=decodeURIComponent(q.url.split('?')[0]);let f=path.join(dist,u);if(!f.startsWith(path.resolve(dist))||!fs.existsSync(f)||fs.statSync(f).isDirectory())f=/\.\w+$/.test(f)?null:path.join(dist,'index.html');if(!f||(breakMain&&/assets\/main-.*js$/.test(u))){r.writeHead(404);return r.end()}
 setTimeout(()=>{r.writeHead(200,{'content-type':types[f.split('.').pop()]||'application/octet-stream','content-security-policy':CSP});fs.createReadStream(f).pipe(r)},/assets\/main-.*js$/.test(u)?jsDelay:0)}).listen(0);
await new Promise(r=>srv.on('listening',r));const base=`http://localhost:${srv.address().port}`,br=await chromium.launch({channel:'msedge'});
async function open(url,vp={width:360,height:732},store){const c=await br.newContext({viewport:vp,deviceScaleFactor:2,isMobile:vp.width<700,hasTouch:true,serviceWorkers:'block',userAgent:'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36'});
 await c.addInitScript(s=>{if(s)sessionStorage.setItem('splashShown','true');window.F=[];const f=()=>{if(document.body){const vis=e=>{if(!e)return null;const b=e.getBoundingClientRect();return b.width?[b.x+b.width/2,b.y+b.height/2,b.width].map(n=>Math.round(n*10)/10):null};const boot=vis(document.querySelector('#boot-splash svg')),sp=vis(document.querySelector('[data-splash] svg')),t=document.getElementById('root')?.innerText.trim().slice(0,30);window.F.push({k:sp?'splash':boot?'boot':t?'page:'+t:'blank',b:sp||boot})}requestAnimationFrame(f)};requestAnimationFrame(f)},store);
 const p=await c.newPage();p.setDefaultTimeout(15000);await p.route('**/*',r=>{const u=r.request().url();return u.startsWith(base)&&!/\/(rest|auth|functions|storage|realtime)\//.test(u)?r.continue():r.abort()});await p.goto(base+url,{waitUntil:'commit'});return p}
const seq=F=>F.map(f=>f.k).filter((k,i,a)=>k!==a[i-1]);
jsDelay=700;
await Promise.all([['هاتف',{width:360,height:732}],['هاتف صغير',{width:320,height:568}],['حاسوب',{width:1366,height:768}]].map(async([n,vp],i)=>{const p=await open('/',vp);await p.waitForSelector('#boot-splash svg',{state:'visible'});
 await p.waitForSelector('[data-splash]');await p.waitForTimeout(2600);const F=await p.evaluate(()=>window.F),s=seq(F).filter((k,j)=>!(j===0&&k==='blank'));ok(s.join()==='boot,splash',n+': إطار الصفحة ثم السبلاش مباشرة',s);
 const a=F.filter(f=>f.k==='boot').at(-1).b,b=F.find(f=>f.k==='splash').b;ok(Math.abs(a[0]-b[0])<=3&&Math.abs(a[1]-b[1])<=14&&b[2]-a[2]<=40&&b[2]>=a[2]-2,n+': الشعار يكمل من موضعه وحجمه',[a,b]);
 const w=F.filter(f=>f.k==='splash').map(f=>f.b[2]);ok(w.every((x,j)=>!j||x>=w[j-1]-.2),n+': الشعار يكبر ولا يرجع');
 if(!i){await p.screenshot({path:path.join(here,'2-splash.png')});ok(await p.evaluate(()=>getComputedStyle(document.getElementById('boot-splash')).display==='none'),'إطار البداية أُزيل')}
 await p.waitForSelector('[data-splash]',{state:'detached'});ok((await p.evaluate(()=>window.F.at(-1).k)).startsWith('page:'),n+': ثم صفحة التطبيق')}));
jsDelay=0;
await Promise.all([async()=>{const p=await open('/',undefined,true);await p.waitForFunction(()=>window.F.at(-1)?.k.startsWith('page:'));ok(!(await p.evaluate(()=>window.F.some(f=>f.k==='boot'||f.k==='splash'))),'إعادة التحميل في الجلسة بلا سبلاش')},
 async()=>{const p=await open('/verify/continuity/x');await p.waitForTimeout(2500);ok(!(await p.evaluate(()=>window.F.some(f=>f.k==='boot'))),'الروابط الأخرى بلا سبلاش')}].map(f=>f()));
breakMain=true;{const p=await open('/');await p.waitForSelector('#root button');ok(await p.evaluate(()=>getComputedStyle(document.getElementById('boot-splash')).display==='none'),'رسالة الفشل ظاهرة لا يحجبها السبلاش')}
await br.close();srv.close();console.log(`d283: ${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
