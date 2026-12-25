// بطاقة «فعّل الإشعارات»: الحالات، وعدم إزاحة زر البصمة، والصور. node run.mjs <مجلد البناء>
import * as esbuild from 'esbuild'; import {chromium} from 'playwright-core'; import fs from 'fs'; import path from 'path';
const here=import.meta.dirname,dist=process.argv[2]; let good=0,bad=0; const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const css=fs.readFileSync(path.join(dist,'assets',fs.readdirSync(path.join(dist,'assets')).find(f=>/^main-.*\.css$/.test(f))),'utf8');
const js=(await esbuild.build({entryPoints:[path.join(here,'app.tsx')],bundle:true,write:false,format:'iife',jsx:'automatic',define:{'import.meta.env':'{}'},logLevel:'error',plugins:[{name:'m',setup(b){b.onResolve({filter:/services\/notifications$/},()=>({path:path.join(here,'mock.ts')}))}}]})).outputFiles[0].text;
const P=await (async()=>{const o=(await esbuild.build({entryPoints:[path.resolve(here,'../../../src/components/notifications/pushPromptPolicy.ts')],write:false,format:'esm'})).outputFiles[0].text;return import('data:text/javascript;base64,'+Buffer.from(o).toString('base64'))})();
// السياسة
const v=(permission,incomplete=false,platform='android',standalone=true)=>P.viewFor({permission,incomplete,platform,standalone});
ok(v('default')==='ask'&&v('denied')==='blocked'&&v('granted',true)==='finish'&&v('granted')===null,'الحالات الأساسية');
ok(v(null,false,'ios',false)==='install'&&v(null,false,'ios',true)===null&&v(null,false,'desktop',false)===null,'متصفح لا يدعم الإشعارات');
const mk=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,x)=>m.set(k,String(x)),removeItem:k=>m.delete(k)}},st=mk(),day=864e5;P.snooze(st,'a',0);
ok(P.isSnoozed(st,'a',6*day)&&!P.isSnoozed(st,'a',7*day),'أسبوع واحد');ok(!P.isSnoozed(st,'b',1),'لا يؤثر على حساب آخر');P.snooze(st,'c',100*day);ok(!P.isSnoozed(st,'c',1*day),'ساعة أُرجعت');
const br=await chromium.launch({channel:'msedge'}),IOS='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',AND='Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
async function page({perm='default',dark=false,ua=AND,width=390,store={},state='active',result={ok:true},after,online=true}={}){
 const c=await br.newContext({viewport:{width,height:420},userAgent:ua,deviceScaleFactor:2});const p=await c.newPage();p.on('pageerror',e=>ok(false,'خطأ صفحة',e.message));
 await p.route('http://t.localhost/**',r=>r.fulfill({contentType:'text/html',body:`<!doctype html><html dir="rtl" lang="ar" class="${dark?'dark':''}"><meta name="viewport" content="width=device-width"><style>${css}</style><body><div id="root"></div></body></html>`}));
 await p.clock.install();await p.goto('http://t.localhost/');await p.evaluate(o=>{for(const k in o.store)localStorage.setItem(k,o.store[k]);Object.assign(window,{state:o.state,result:o.result,after:o.after});if(o.perm===null)delete window.Notification;else Object.defineProperty(Notification,'permission',{configurable:true,get:()=>o.perm});if(!o.online)Object.defineProperty(navigator,'onLine',{get:()=>false})},{perm,store,state,result,after,online});
 await p.addScriptTag({content:js});await p.evaluate(()=>window.mount());await p.waitForSelector('#punch');
 return Object.assign(p,{view:()=>p.evaluate(()=>document.querySelector('[data-push-card]')?.dataset.pushCard??null),top:()=>p.evaluate(()=>document.querySelector('#punch').getBoundingClientRect().top),ls:k=>p.evaluate(k=>localStorage.getItem(k),k)})}
const shot=(p,n)=>p.locator('#root > div').screenshot({path:path.join(here,n+'.png')});
await Promise.all([
 async()=>{const p=await page();ok(await p.view()==='ask','لم يُسأل بعد');await shot(p,'ask');await p.getByText('فعّل الإشعارات').click();ok(await p.getByText('جارٍ التفعيل').isDisabled()===true,'لا ضغط مزدوج');await p.clock.runFor(400);await p.waitForSelector('[data-push-card=done]');await shot(p,'done');ok(await p.evaluate(()=>window.calls)===1&&await p.ls('push_incomplete:u1')===null,'نجاح');await p.getByText('حسناً').click();ok(await p.view()===null&&await p.ls('push_later:u1')===null,'الإغلاق بعد النجاح')},
 async()=>{const p=await page({after:'denied',result:{ok:false,reason:'x'}});await p.getByText('فعّل الإشعارات').click();await p.clock.runFor(400);await p.waitForSelector('[data-push-card=blocked]');ok(await p.getByRole('alert').count()===0&&await p.locator('li').count()===3,'الرفض يعرض الخطوات');await shot(p,'blocked')},
 async()=>{const p=await page({result:{ok:false,reason:'لم يُصدر المتصفح رمز الإشعارات. تأكد من الإنترنت وخدمات Google على الجهاز'}});await p.getByText('فعّل الإشعارات').click();await p.clock.runFor(400);await p.waitForSelector('[data-push-card=finish]');ok(await p.getByRole('alert').count()===1&&await p.ls('push_incomplete:u1')==='1','إذن بلا رمز');await shot(p,'error')},
 async()=>{const p=await page({perm:null,ua:IOS});ok(await p.view()==='install','آيفون في المتصفح');await shot(p,'install')},
 async()=>{const p=await page();await p.getByText('لاحقاً').click();ok(await p.view()===null&&Number(await p.ls('push_later:u1'))>0,'لاحقاً')},
 async()=>{const p=await page({store:{'push_later:u1':String(Date.now()+day)}});ok(await p.view()===null,'مؤجلة')},
 async()=>{const p=await page({online:false});ok(await p.view()===null,'بلا إنترنت لا تظهر')},
 // ما يُكتشف متأخراً لا يحرك زر البصمة
 async()=>{const p=await page({perm:'granted',state:'incomplete'});const t=await p.top();await p.clock.runFor(16000);await p.waitForTimeout(100);ok(await p.top()===t&&await p.view()===null,'لا إزاحة عند الاكتشاف المتأخر');ok(await p.ls('push_incomplete:u1')==='1','تُعرض عند الفتح التالي')},
 async()=>{const p=await page({perm:'granted',store:{'push_incomplete:u1':'1'}});ok(await p.view()==='finish','الفتح التالي');const t=await p.top();await shot(p,'finish');await p.clock.runFor(16000);await p.waitForSelector('[data-push-card=done]');ok(await p.view()==='done','اكتمل تلقائياً');const d=await p.top();ok(d===t,'لا إزاحة عند الاكتمال التلقائي',[t,d])},
 async()=>{const p=await page({dark:true});await shot(p,'ask-dark')},
 async()=>{const p=await page({width:320});ok(await p.evaluate(()=>document.documentElement.scrollWidth<=320)===true,'هاتف ضيق بلا تمرير أفقي');const b=await p.locator('[data-push-card] button').evaluateAll(x=>x.map(e=>Math.round(Math.min(e.offsetWidth,e.offsetHeight))));ok(b.every(x=>x>=40),'حجم اللمس',b);await shot(p,'narrow')},
].map(f=>f()));
const img=n=>`<figure style="margin:0"><img width=390 src="data:image/png;base64,${fs.readFileSync(path.join(here,n+'.png')).toString('base64')}"></figure>`;
const s=await br.newPage({viewport:{width:1230,height:900}});await s.setContent('<body style="margin:0;padding:12px;background:#cbd5e1;display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;direction:rtl;width:1206px">'+['ask','ask-dark','done','finish','blocked','install'].map(img).join(''));await s.locator('body').screenshot({path:path.join(here,'sheet.png')});await br.close();
console.log(`D281: ${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
