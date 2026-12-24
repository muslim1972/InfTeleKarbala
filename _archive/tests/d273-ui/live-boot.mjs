// إقلاع الموقع المنشور بلا تسجيل دخول
import {chromium} from 'playwright-core';
const b=await chromium.launch({channel:'msedge'});
await Promise.all(['/','/kiosk/'].map(async u=>{const p=await b.newPage({viewport:{width:390,height:844}});const e=[];
 p.on('pageerror',x=>e.push(x.message));p.on('response',r=>{if(r.status()>=400)e.push(r.status()+' '+r.url().split('?')[0])});
 await p.goto('http://10.56.3.3'+u,{waitUntil:'load',timeout:40000});await p.waitForTimeout(5000);
 console.log(u,'| نص:',(await p.locator('body').innerText()).replace(/\s+/g,' ').slice(0,140),'| أخطاء:',JSON.stringify(e));}));
await b.close();
