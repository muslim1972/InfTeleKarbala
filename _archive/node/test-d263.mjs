// Real React, QueryClient, browser dialog and release styles. Only the data provider is simulated.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const seed=readFileSync('supabase/migrations/20261222114000_d263_startup_notice.sql','utf8');
const copy={title:seed.split("true, '")[1].split("'")[0],content:seed.split('$notice$')[1]};
const version=JSON.parse(readFileSync('dist/version.json')).version;
const sheet=readdirSync('dist/assets').find(f=>/^main-.*\.css$/.test(f));
const result=await build({bundle:true,write:false,jsx:'automatic',
 define:{__APP_VERSION__:JSON.stringify(version)},
 plugins:[{name:'fixture',setup(b){
   b.onResolve({filter:/(AuthContext|GovernorateContext|staticDataCache)$/},()=>({path:'state',namespace:'context'}));
   b.onLoad({filter:/.*/,namespace:'context'},()=>({contents:`
     export const useAuth=()=>({user:{id:'admin',role:'admin',governorate:'karbala'}});
     export const useGovernorate=()=>({activeGovernorate:'karbala'});
     export const invalidateStaticCache=()=>{},writeStaticCache=()=>{};
   `}));
   b.onResolve({filter:/TipsMarquee$/},()=>({path:'ticker',namespace:'mock'}));
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export default function Ticker(){return null}'}));
   b.onResolve({filter:/\/lib\/supabase$/},()=>({path:'fixture',namespace:'test'}));
   b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const supabase=window.db;'}));
 }}],
 stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
 import {createRoot} from 'react-dom/client';
 import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
 import {StartupFooter, NoticeDialog} from './src/components/layout/StartupNotice';
 import TipsEditor from './src/components/admin/TipsEditor';
 const root=createRoot(document.getElementById('app'));
 const client=new QueryClient();
 window.mount=user=>root.render(<QueryClientProvider client={client}>
   <StartupFooter key={user} gov="karbala" user={user} onDeveloperClick={()=>{}}/>
 </QueryClientProvider>);
 window.edit=()=>root.render(<QueryClientProvider client={client}><TipsEditor appName="InfTeleKarbala" /></QueryClientProvider>);
 window.preview=()=>root.render(<NoticeDialog preview notice={window.notice} onClose={()=>root.unmount()}/>);
 `}});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const page=await browser.newPage({viewport:{width:375,height:744}});
 page.setDefaultTimeout(4000);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>r.abort());
 const dialog=page.locator('dialog[open]');
 const check=page.getByRole('checkbox');
 const button=page.getByRole('button',{name:'اطّلعت'});
 const open=async({id='1',read=false,active=true,banner=false,preview=false}={})=>{
   await page.goto('about:blank');
   await page.setContent('<html dir="rtl" lang="ar"><body><main id="app"></main></body></html>');
   await page.addStyleTag({path:'dist/assets/'+sheet});
   await page.evaluate(({copy,id,read,active,banner})=>{
     window.notice={...copy,id,is_active:active,user_acknowledgments:read?[{user_id:'one'}]:[]};
     window.inserts=[]; window.filters={};
     if(banner){const a=document.createElement('aside');a.dataset.release='done';document.body.append(a);}
     window.db={from(table){return {
       select(){return this},order(){return this},limit(){return this},eq(k,v){window.filters[k]=v;return this},
       async maybeSingle(){return {data:table==='admin_tips'?null:window.notice}},
       insert(row){window.inserts.push({table,...row});if(table==='user_acknowledgments')return {error:window.failure?{code:window.failure}:null};
         window.notice={...row,id:'new',user_acknowledgments:[]};return this},
       update(row){window.notice={...window.notice,...row};return this},
       async single(){return {data:{id:window.notice.id}}}
     }}};
   },{copy,id,read,active,banner});
   await page.addScriptTag({content:result.outputFiles[0].text});
   await page.evaluate(preview=>preview?window.preview():window.mount('one'),preview);
 };
 const inserts=()=>page.evaluate(()=>window.inserts);
 await open({banner:true});
 await page.waitForTimeout(550);
 assert.equal(await dialog.count(),0);
 await page.locator('aside').evaluate(el=>el.remove());
 await dialog.waitFor();
 assert.equal(await page.locator('#startup-title').textContent(),copy.title);
 assert.deepEqual(await page.evaluate(()=>window.filters),{governorate:'karbala',type:'startup_notice','user_acknowledgments.user_id':'one'});
 assert.ok(await check.isChecked());
 assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight+1),true);
 await page.screenshot({path:'_archive/data/d263-phone.png'});
 await check.uncheck(); await button.click(); await dialog.waitFor({state:'hidden'});
 assert.equal((await inserts()).length,0);
 await page.getByRole('button',{name:/عرض آخر تنويه/}).click();
 await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
 assert.equal((await inserts()).length,0);
 await open();
 await button.click(); await dialog.waitFor({state:'hidden'});
 assert.deepEqual(await inserts(),[{table:'user_acknowledgments',user_id:'one',content_id:'1'}]);
 await open({read:true}); await page.waitForTimeout(600);
 assert.equal(await dialog.count(),0);
 await page.evaluate(()=>window.mount('two'));await dialog.waitFor();
 await button.click();
 assert.equal((await inserts())[0].user_id,'two');
 await page.setViewportSize({width:320,height:560});
 await open({id:'2'}); await dialog.waitFor();
 await page.evaluate(()=>{document.documentElement.classList.add('dark');window.failure='offline'});
 await page.screenshot({path:'_archive/data/d263-small.png'});
 assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth&&d.getBoundingClientRect().bottom<=innerHeight));
 await button.click(); await page.getByRole('alert').waitFor();
 await page.evaluate(()=>window.failure='23505');
 await button.click();await dialog.waitFor({state:'hidden'});
 assert.equal((await inserts())[0].content_id,'2');
 await open({active:false});await page.waitForTimeout(600);
 assert.equal(await dialog.count(),0);
 await open({preview:true});await dialog.waitFor();
 await page.getByRole('button',{name:'العودة للتحرير'}).click();
 assert.equal((await inserts()).length,0);
 await open({read:true});
 await page.evaluate(()=>window.edit());
 await page.getByLabel('عنوان التنويه الجديد').fill('اختبار المحرر');
 await page.getByLabel('نص التنويه').fill('محتوى مستقل');
 await page.getByRole('button',{name:'معاينة',exact:true}).click();
 await dialog.waitFor();
 assert.equal(await page.locator('#startup-title').textContent(),'اختبار المحرر');
 await page.getByRole('button',{name:'العودة للتحرير'}).click();
 assert.equal((await inserts()).length,0);
 page.on('dialog',d=>d.accept());
 await page.getByRole('button',{name:'نشر تنويه جديد'}).click();
 await page.locator('summary').filter({hasText:'اختبار المحرر'}).waitFor();
 assert.deepEqual(await inserts(),[{table:'media_content',title:'اختبار المحرر',content:'محتوى مستقل',type:'startup_notice',governorate:'karbala',updated_by:'admin',is_active:true}]);
 await page.getByRole('button',{name:'إيقاف العرض'}).click();
 await page.locator('summary').waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>window.notice.is_active),false);
 assert.deepEqual(errors,[]);
 console.log('PASS D263 '+version+' browser: delayed release, modal, mobile, temporary close, account/edition, acknowledgment failures, pause, preview and publication');
}finally{await browser.close()}
