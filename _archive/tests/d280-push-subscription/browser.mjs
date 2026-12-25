// D280: مكتبة OneSignal الحقيقية (v16) في متصفح حقيقي أمام خادم وهمي محلي. لا يخرج أي طلب إلى api.onesignal.com.
// node browser.mjs <مجلد فيه OneSignalSDK.page.es6.js وOneSignalSDK.sw.js من cdn، وconfig.json من api.onesignal.com/sync/<app>/web> [old|upgrade]   — old: خدمة ما قبل D280 لإثبات العطل. upgrade: هاتف قائم على القديم يفتح الجديد
import * as esbuild from 'esbuild'; import {chromium} from 'playwright-core'; import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import {execSync} from 'child_process';
const sdk=process.argv[2],mode=process.argv[3]??'new',old=mode==='old',root=path.resolve(import.meta.dirname,'../../..'),APP='beae0757-7abe-46a8-b223-8f6c65e47fb5';
const F='src/services/notifications/';
async function bundle(before){const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'d280-')),svc=path.join(tmp,'services/notifications'); fs.mkdirSync(svc,{recursive:true}); fs.mkdirSync(path.join(tmp,'lib'));
 fs.writeFileSync(path.join(svc,'OneSignalService.ts'),before?execSync(`git show 22da295:${F}OneSignalService.ts`,{cwd:root}):fs.readFileSync(path.join(root,F+'OneSignalService.ts'))); fs.copyFileSync(path.join(root,F+'OneSignalConfig.ts'),path.join(svc,'OneSignalConfig.ts'));
 fs.writeFileSync(path.join(tmp,'lib/supabase.ts'),`export const supabase={functions:{invoke:async(_:string,o:any)=>({data:await (await fetch('/__check',{method:'POST',body:JSON.stringify(o.body)})).json(),error:null})}}`);
 fs.writeFileSync(path.join(tmp,'e.ts'),`import * as S from './services/notifications/OneSignalService';(window as any).S=S;S.initializeOneSignal();`);
 const t=(await esbuild.build({entryPoints:[path.join(tmp,'e.ts')],bundle:true,write:false,format:'iife',define:{'import.meta.env':'{}'},logLevel:'error'})).outputFiles[0].text; fs.rmSync(tmp,{recursive:true}); return t}
let js=await bundle(mode!=='new');
// ——— خادم وهمي
const st={subs:{},users:{},log:[],n:0,check:null}; const uid=()=>`00000000-0000-4000-8000-${String(++st.n).padStart(12,'0')}`;
const upd=(id,b,user)=>{const s=st.subs[id]??={id,type:'ChromePush'};Object.assign(s,b);s.id=id;if(user)s.user=user;return s};
const view=u=>({identity:{onesignal_id:u.id,...(u.ext?{external_id:u.ext}:{})},properties:{},subscriptions:Object.values(st.subs).filter(s=>s.user===u.id)});
function api(method,p,b){st.log.push([method,p,b]);let m;
 if(/features/.test(p))return [200,{features:[]}];
 if(method==='POST'&&/\/users$/.test(p)){const ext=b.identity?.external_id;let u=ext&&Object.values(st.users).find(x=>x.ext===ext);if(!u){u={id:uid(),ext};st.users[u.id]=u}/* الرمز الواحد جهاز واحد: ينتقل إلى الحساب الجديد */for(const s of b.subscriptions??[])upd(s.id&&st.subs[s.id]?s.id:(s.token&&Object.values(st.subs).find(x=>x.token===s.token)?.id)||uid(),{...s,id:undefined},u.id);return [201,view(u)]}
 if(m=p.match(/users\/by\/(\w+)\/([\w-]+)\/identity$/)){const u=Object.values(st.users).find(x=>m[1]==='onesignal_id'?x.id===m[2]:x.ext===m[2]);if(!u)return [404,{}];const ext=b.identity?.external_id;if(ext){if(Object.values(st.users).some(x=>x.ext===ext&&x!==u))return [409,{errors:[{code:'user-2',title:'claimed'}]}];u.ext=ext}return [200,{identity:view(u).identity}]}
 if(m=p.match(/users\/by\/(\w+)\/([\w-]+)\/subscriptions$/)){const u=Object.values(st.users).find(x=>m[1]==='onesignal_id'?x.id===m[2]:x.ext===m[2]);if(!u)return [404,{}];return [201,{subscription:upd(b.subscription.id&&st.subs[b.subscription.id]?b.subscription.id:uid(),{...b.subscription,id:undefined},u.id)}]}
 if(m=p.match(/subscriptions\/([\w-]+)\/owner$/)){const i=b.identity,u=Object.values(st.users).find(x=>x.id===i.onesignal_id||(i.external_id&&x.ext===i.external_id));if(!u||!st.subs[m[1]])return [404,{}];st.subs[m[1]].user=u.id;return [200,{identity:view(u).identity}]}
 if(m=p.match(/subscriptions\/([\w-]+)$/)){if(!st.subs[m[1]])return [404,{}];if(method==='PATCH')upd(m[1],b.subscription);return [200,{}]}
 if(m=p.match(/users\/by\/(\w+)\/([\w-]+)$/)){const u=Object.values(st.users).find(x=>m[1]==='onesignal_id'?x.id===m[2]:x.ext===m[2]);return u?[200,view(u)]:[404,{}]}
 return [200,{}]}
const T={'.js':'application/javascript'}; let origin;
// الإعداد العام للتطبيق كما ترده OneSignal، مع تبديل النطاق
const cfg=()=>{const c=JSON.parse(fs.readFileSync(path.join(sdk,'config.json')));c.config.origin=origin;c.config.siteInfo.origin=origin;c.config.siteInfo.defaultIconUrl=null;c.config.welcomeNotification.enable=false;c.features.metrics.enable=false;return c};
const srv=http.createServer(async(q,r)=>{let b='';for await(const c of q)b+=c;const send=(s,t,x)=>{r.writeHead(s,{'content-type':t,'service-worker-allowed':'/'});r.end(x)},p=q.url.split('?')[0];
 if(p==='/')return send(200,'text/html','<!doctype html><script src="/fake.js"></script><script src="/sdk.js" defer></script><script src="/app.js" defer></script><script>addEventListener("load",()=>navigator.serviceWorker.register("/sw.js",{scope:"/"}))</script>');
 if(p==='/app.js')return send(200,T['.js'],js); if(p==='/fake.js')return send(200,T['.js'],`(${fake})()`); if(p==='/sdk.js')return send(200,T['.js'],'{const n=document.createElement("script");n.src="/es6.js";n.defer=true;document.head.appendChild(n)}'); if(p==='/es6.js'){await new Promise(r=>setTimeout(r,150));return send(200,T['.js'],fs.readFileSync(path.join(sdk,'OneSignalSDK.page.es6.js')))}
 if(p==='/sw.js'||p==='/OneSignalSDKWorker.js')return send(200,T['.js'],(p==='/sw.js'?'self.skipWaiting();addEventListener("install",e=>e.waitUntil(caches.open("c").then(c=>c.addAll(["/","/fake.js","/sdk.js","/es6.js","/app.js"]))));addEventListener("fetch",e=>{if(new URL(e.request.url).origin===location.origin&&e.request.method==="GET")e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)))});':'')+'importScripts("/os-sw.js")'); if(p==='/os-sw.js')return send(200,T['.js'],fs.readFileSync(path.join(sdk,'OneSignalSDK.sw.js')));
 if(p==='/__check'){st.log.push(['CHECK',JSON.parse(b).check]);const s=st.subs[JSON.parse(b).check],u=s&&st.users[s.user];return send(200,'application/json',JSON.stringify({state:!s||u?.ext!==st.actor?'missing':s.enabled&&s.notification_types>0&&s.token?'active':'disabled'}))}
 send(404,'text/plain','')});
await new Promise(r=>srv.listen(0,r)); origin=`http://localhost:${srv.address().port}`;
// اشتراك وهمي لكل نطاق، يبقى بعد إعادة التحميل كما في المتصفح
function fake(){const key=s=>'fakepush:'+new URL(s).pathname,mk=(scope,e)=>e&&({endpoint:e,expirationTime:null,options:{userVisibleOnly:true},getKey:()=>new Uint8Array(16).buffer,unsubscribe:async()=>{localStorage.removeItem(key(scope));return true},toJSON(){return {endpoint:e}}});
 Object.defineProperty(ServiceWorkerRegistration.prototype,'pushManager',{get(){const s=this.scope;return {getSubscription:async()=>mk(s,localStorage.getItem(key(s)))||null,permissionState:async()=>'granted',subscribe:async()=>{let e=localStorage.getItem(key(s));if(!e){e='https://fcm.googleapis.com/fcm/send/'+crypto.randomUUID();localStorage.setItem(key(s),e)}return mk(s,e)}}}})}
let good=0,bad=0; const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const br=await chromium.launch({channel:'msedge'}),ctx=await br.newContext(); const blocked=[];
await ctx.route(/^https:\/\//,async r=>{const u=new URL(r.request().url()),h={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
 if(u.hostname!=='api.onesignal.com'){blocked.push(u.hostname);return r.abort()} if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers:h});
 if(u.pathname.startsWith('/sync/')){const cb=u.searchParams.get('callback');const x=JSON.stringify(cfg());return r.fulfill({status:200,headers:h,contentType:cb?T['.js']:'application/json',body:cb?`${cb}(${x})`:x})}
 await new Promise(r=>setTimeout(r,250));const [s,x]=api(r.request().method(),u.pathname,r.request().postDataJSON?.()??null);return r.fulfill({status:s,headers:h,contentType:'application/json',body:JSON.stringify(x)})});
const pg=await ctx.newPage(); pg.on('pageerror',e=>console.log('PAGE',e.message)); if(process.env.API)setInterval(()=>{while(st.log.length)console.log('API',JSON.stringify(st.log.shift()).slice(0,330))},100).unref(); if(process.env.V)pg.on('console',m=>console.log('LOG',m.text().slice(0,300)));
const S=(f,...a)=>pg.evaluate(([f,a])=>window.S[f](...a),[f,a]),tok=()=>pg.evaluate(()=>window.OneSignal?.User?.PushSubscription?.token??null),info=()=>pg.evaluate(async()=>({regs:(await navigator.serviceWorker.getRegistrations()).map(r=>new URL(r.scope).pathname+' '+new URL((r.active||r.waiting||r.installing).scriptURL).pathname).sort(),push:Object.keys(localStorage).filter(k=>k.startsWith('fakepush')).sort()}));
const until=async(f,ms=6000)=>{const t=Date.now();let v;while(Date.now()-t<ms){v=await f();if(v)return v;await pg.waitForTimeout(150)}return v}, mine=e=>Object.values(st.subs).filter(s=>st.users[s.user]?.ext===e&&s.enabled&&s.token);
const open=async()=>{await pg.goto(origin);await pg.waitForFunction(()=>window.S);await pg.waitForTimeout(1000)};
const A='aaaaaaaa-0000-4000-8000-000000000001',B='bbbbbbbb-0000-4000-8000-000000000002';
// المقارنة: كل سطر يُقاس على القديم والجديد. النجاح المطلوب من الجديد فقط
const M=[],row=(name,v,x)=>{M.push([name,v===true]);if(!old)ok(v,name,x)};
const auto=async u=>{await open();await pg.evaluate(a=>{Math.random=()=>0;window.S.initOneSignal(a)},u);await pg.waitForTimeout(7500)}; // فتح عادي بلا أي ضغطة
const out=async()=>{await pg.evaluate(o=>{const p=window.S.logoutOneSignal();const go=()=>setTimeout(()=>location.replace('/'),100);o?go():p.finally(go)},old);await pg.waitForTimeout(2500)};
if(mode==='upgrade'){st.actor=A;await ctx.grantPermissions(['notifications'],{origin});await auto(A);await auto(A);const b=mine(A),p0=(await info()).push;ok(p0.join()==='fakepush:/','الهاتف القائم مشترك على نطاق التطبيق',[p0,Object.values(st.subs).map(s=>[st.users[s.user]?.ext,s.enabled,!!s.token])]);console.log('القديم مرتبط بالحساب:',b.length===1);
 js=await bundle(false);await auto(A);await until(async()=>(await info()).push.join()==='fakepush:/push/onesignal/');const i2=await info(),e=await pg.evaluate(()=>localStorage.getItem('fakepush:/push/onesignal/')),a=mine(A);
 ok(i2.push.join()==='fakepush:/push/onesignal/','انتقل إلى النطاق الجديد وأُلغي القديم',i2);ok(a.length===1&&a[0].token===e&&(!b.length||a[0].id===b[0].id),'السجل نفسه برمزه الجديد، بلا تكرار',[a,e]);ok(i2.regs.join('|')==='/ /sw.js|/push/onesignal/ /OneSignalSDKWorker.js','عاملان منفصلان',i2.regs);
 console.log(`ترقية: ${good} نجح، ${bad} فشل`);await br.close();srv.close();process.exit(bad?1:0)}
st.actor=A; await open(); await pg.evaluate(a=>{window.S.initOneSignal(a)},A).catch(()=>{}); await pg.waitForTimeout(1500);
const noPerm=Object.values(st.subs).map(s=>({types:s.notification_types??0,token:!!s.token})); console.log('سجل من دخل ولم يمنح الإذن:',JSON.stringify(noPerm));
let r=await S('ensurePushSubscribed',A); ok(r.ok===false,'بلا إذن لا نجاح',r);
await ctx.grantPermissions(['notifications'],{origin}); r=await S('requestNotificationPermission',A);
row('منح الإذن من الإعدادات ينشئ رمزاً مرتبطاً بالحساب',await until(async()=>mine(A).length===1,4000),Object.values(st.subs));
await auto(A); const waiting=await pg.evaluate(async()=>{const g=(await navigator.serviceWorker.getRegistrations()).find(r=>new URL(r.scope).pathname==='/');return [g.active,g.waiting,g.installing].filter(Boolean).map(w=>new URL(w.scriptURL).pathname)});
row('نطاق التطبيق لعامل واحد',JSON.stringify(waiting)==='["/sw.js"]',waiting);
// إغلاق التطبيق ثم فتحه بلا إنترنت
await pg.goto('about:blank'); await pg.waitForTimeout(1500); await ctx.setOffline(true); let off=true; await pg.goto(origin,{timeout:5000}).catch(()=>{off=false}); off=off&&await pg.evaluate(()=>!!window.S).catch(()=>false); await ctx.setOffline(false); row('يفتح بلا إنترنت بعد إغلاقه',off);
await auto(A);
const s0=mine(A)[0],t0=s0?.token; if(s0){Object.assign(s0,{enabled:false,notification_types:-10,token:''});await pg.evaluate(()=>localStorage.removeItem('push_check'));await auto(A);row('اشتراك عطلته OneSignal يعود في اليوم التالي',await until(async()=>mine(A).length===1&&mine(A)[0].token!==t0)===true,Object.values(st.subs));}
if(!mine(A).length&&s0)Object.assign(s0,{enabled:true,notification_types:1,token:t0});
if(!old){const t1=mine(A)[0].token;await S('ensurePushSubscribed',A);await pg.waitForTimeout(500);ok(mine(A)[0].token===t1,'السليم لا يتغير');
 const n=st.log.filter(l=>l[0]==='CHECK').length;await auto(A);ok(st.log.filter(l=>l[0]==='CHECK').length===n,'لا نداء ثانٍ في اليوم نفسه');
 await pg.evaluate(()=>localStorage.setItem('fakepush:/','https://fcm.googleapis.com/fcm/send/old'));await S('ensurePushSubscribed',A);ok(!(await info()).push.includes('fakepush:/'),'أُلغي الاشتراك القديم على نطاق التطبيق');}
const ghost=uid(); st.users[ghost]={id:ghost}; mine(A)[0].user=ghost; await pg.evaluate(()=>localStorage.removeItem('push_check')); await auto(A); row('جهاز غير مرتبط بالحساب يُعاد ربطه في اليوم التالي',await until(async()=>mine(A).length===1)===true,Object.values(st.subs).map(s=>[st.users[s.user]?.ext,s.enabled]));
if(!mine(A).length&&mine(A).length!==undefined)(Object.values(st.subs).find(s=>s.user===ghost)??{}).user=Object.values(st.users).find(u=>u.ext===A).id;
await out(); row('الخروج يفصل الجهاز عن الحساب',await until(async()=>mine(A).length===0,2000)===true,Object.values(st.subs).map(s=>[st.users[s.user]?.ext,s.enabled]));
st.actor=B; await auto(B); row('دخول زميل على الجهاز ينقله إليه وحده',mine(B).length===1&&mine(A).length===0,Object.values(st.subs).map(s=>[st.users[s.user]?.ext,s.enabled]));
for(const [n,v] of M)console.log(v?'  ✓':'  ✗',n);
console.log(`${old?'قبل D280':'بعد D280'}: ${good} نجح، ${bad} فشل`,blocked.length?'| محجوب: '+[...new Set(blocked)]:''); await br.close(); srv.close(); process.exit(bad?1:0);
