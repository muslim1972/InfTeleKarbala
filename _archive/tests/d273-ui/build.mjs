// معاينة بصرية بلا خادم: يستبدل العميل والجلسة ببيانات وهمية، ويصور الشاشات
import * as esbuild from 'esbuild'; import {chromium} from 'playwright-core'; import fs from 'fs'; import path from 'path';
const here=path.resolve('_archive/tests/d273-ui'); const css=fs.readdirSync('dist/assets').find(f=>/^main-.*\.css$/.test(f));
const mock=n=>path.join(here,n);
await esbuild.build({entryPoints:[mock('app.tsx')],bundle:true,outfile:mock('out.js'),format:'iife',jsx:'automatic',loader:{'.png':'dataurl','.svg':'dataurl'},
 define:{'import.meta.env':'{"VITE_SUPABASE_URL":"http://x","VITE_SUPABASE_ANON_KEY":"x"}'},logLevel:'error',
 plugins:[{name:'m',setup(b){
  b.onResolve({filter:/lib\/supabase$/},()=>({path:mock('mock-supabase.ts')}));
  b.onResolve({filter:/context\/AuthContext$/},()=>({path:mock('mock-auth.ts')}));
  b.onResolve({filter:/hooks\/useEmployeeData$/},()=>({path:mock('mock-emp.ts')}));}}]});
fs.writeFileSync(mock('index.html'),`<!doctype html><html dir="rtl" lang="ar"><meta charset="utf-8"><link rel="stylesheet" href="../../../dist/assets/${css}"><body><div id="root"></div><script src="out.js"></script></body></html>`);
const br=await chromium.launch({channel:'msedge'}); 
for(const [view,w,h] of [['morning',390,1500],['roster',900,1300],['return',390,900],['print',794,1123]]){
 const p=await br.newPage({viewport:{width:w,height:h}}); p.on('pageerror',e=>console.log(view,'ERR',e.message));
 await p.goto('file:///'+mock('index.html').replaceAll('\\','/')+'#'+view); await p.waitForTimeout(1200);
 if(view==='print')console.log('ارتفاع الصفحة',await p.evaluate(()=>{const c=document.querySelector('.page-container');return [c.scrollHeight,c.clientHeight]}));
 await p.screenshot({path:mock(view+'.png'),fullPage:view!=='print'});await p.close();}
await br.close();
