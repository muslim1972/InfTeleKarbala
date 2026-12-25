import {PGlite} from '@electric-sql/pglite'; import fs from 'node:fs'; const db=new PGlite(); let good=0,bad=0; const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,JSON.stringify(x))}};
const mig=n=>fs.readFileSync(new URL('../../../supabase/migrations/'+n,import.meta.url),'utf8').replace(/\r/g,''); const q=async s=>{try{return (await db.query(s)).rows}catch(e){return 'ERR '+e.code}};
await db.exec(`create role anon; create role authenticated; create role service_role;`+mig('20261225050000_d275_chat_calls_push.sql').match(/create table if not exists public\.push_log[\s\S]*?to service_role;/)[0]);
const m=mig('20261225090000_d280_push_result.sql');await db.exec(m);await db.exec(m);ok(true,'قابل للإعادة');
const A='a0000000-0000-4000-8000-000000000001',B='b0000000-0000-4000-8000-000000000002';await db.exec(`insert into push_log(kind,ref,recipient_id,actor_id,sent_at) values('chat','1','${B}','${A}',now()),('chat','2','${B}','${B}',now()),('chat','3','${B}','${A}',null)`);
const row=(ref,result)=>({kind:'chat',ref,recipient_id:B,result}),call=(a,r)=>q(`select push_result('${a}','${JSON.stringify(r)}'::jsonb) n`);
await db.exec('set role service_role');ok((await call(A,[row('1','timeout'),row('2','timeout'),row('3','timeout')]))[0].n===1,'يسجل للفاعل وللمرسل فعلاً فقط');ok((await call(A,[row('1','<script>'),row('1','نص حر')]))[0].n===0,'لا نص حر');ok((await call(A,{}))[0].n===0&&(await call(A,null))[0]?.n!==1,'مدخل شاذ');
await db.exec('reset role');const got=await q('select ref,result from push_log order by ref');ok(JSON.stringify(got.map(r=>r.result))==='["timeout",null,null]','النتيجة',got);
for(const r of ['anon','authenticated']){await db.exec('reset role;set role '+r);ok(await call(A,[row('1','accepted')])==='ERR 42501',r+' ممنوع');ok(await q('select * from push_log')==='ERR 42501',r+' لا يقرأ')}
console.log(`db D280: ${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
