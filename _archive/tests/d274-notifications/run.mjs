// D274: من يستطيع كتابة إشعار؟ هجوم + استعمال مشروع على التعريفات الحية
import {boot,rd,M} from '../d273-regular-leave/base.mjs'; import fs from 'node:fs';
const db=await boot(); let good=0,bad=0; const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const ex=async(n,s)=>{try{await db.exec(s)}catch(e){console.log('LOAD FAIL',n,e.message,e.where??'');process.exit(1)}};
const q=async s=>{try{return (await db.query(s)).rows}catch(e){return 'ERR '+(e.code??'')+' '+e.message}};
const U=n=>`a0000000-0000-0000-0000-00000000000${n.toString(16)}`;
await ex('pre',`create table if not exists device_change_requests(id uuid primary key default gen_random_uuid(),employee_id uuid,new_device_id text,status text default 'pending');
 create table if not exists service_continuity_requests(id uuid,user_id uuid); create table if not exists hr_movement_requests(id uuid,user_id uuid); create table if not exists compensatory_days(id uuid,employee_id uuid);
 alter table profiles add column if not exists admin_status_detachment_date date, add column if not exists admin_status_history jsonb, add column if not exists has_attendance_access boolean;
 alter table attendance_records add column if not exists time_leave_out_2 timestamptz, add column if not exists time_leave_return_2 timestamptz;`);
await ex('drop','do $$ declare r record; begin for r in select oid::regprocedure s from pg_proc where proname in (\'is_employee_detached\',\'is_attendance_exempt\',\'was_administratively_detached\') loop execute \'drop function \'||r.s; end loop; end $$');
await ex('live',fs.readFileSync(new URL('live.sql',import.meta.url),'utf8').replace(/\r/g,''));
// الحالة الحية قبل الإصلاح
await ex('state',`revoke execute on function roster_evaluate_day from public;
 alter table system_notifications enable row level security;
 create policy "Authenticated can insert notifications" on system_notifications for insert to authenticated with check(true);
 create policy "Users can mark their own notifications as read" on system_notifications for update using(auth.uid()=recipient_id) with check(auth.uid()=recipient_id);
 create policy "Users can view their own notifications" on system_notifications for select using(auth.uid()=recipient_id);
 grant all on system_notifications to anon,authenticated,service_role;
 create trigger d249_employee_notice before insert on system_notifications for each row execute function attendance_private.screen_employee_notice();
 create trigger trg_enforce_governorate_notification_isolation before insert on system_notifications for each row execute function core_enforce_governorate_notification_isolation();
 insert into profiles(id,full_name,admin_role,department_id,governorate) values('${U(8)}','مشرف بصمة','biometric',null,'karbala'),('${U(9)}','مشرف بابل','biometric',null,'babil'),('${U(10)}','مالية','finance',null,'karbala'),('${U(11)}','موظف بابل',null,null,'babil');`);
const as=async(n,s,role='authenticated')=>{await db.exec('reset role');await q(`select set_config('request.jwt.claim.sub','${n?U(n):''}',false)`);await db.exec('set role '+role);const r=await q(s);await db.exec('reset role');return r};
const forge=n=>as(n,`insert into system_notifications(recipient_id,type,title,content,metadata) values('${U(5)}','rlv_dossier_finance','مزوّر','نص','{}')`);
const count=async w=>(await q(`select count(*)::int c from system_notifications where ${w}`))[0].c;
ok(Array.isArray(await forge(7)),'قبل: التزوير ممكن (إثبات الثغرة)');
const own=(await q(`insert into system_notifications(recipient_id,type,title,content,metadata) values('${U(7)}','system','أصلي','نص','{"days_count":1}') returning id`))[0].id;
ok(Array.isArray(await as(7,`update system_notifications set metadata='{"days_count":3}',type='penalty' where id='${own}'`)),'قبل: تعديل البيانات ممكن');
await ex('D274',rd(M+'20261225040000_d274_notification_lockdown.sql')); await ex('D274 مرتين',rd(M+'20261225040000_d274_notification_lockdown.sql'));
await q('delete from system_notifications where id<>\''+own+'\'');
const deny=(r,m)=>ok(typeof r==='string'&&/42501/.test(r),m,r);
// ── الهجوم
deny(await forge(7),'إدراج موظف');deny(await forge(8),'إدراج مشرف');deny(await as(0,`insert into system_notifications(recipient_id,type,title,content) values('${U(5)}','x','x','x')`,'anon'),'إدراج زائر');
deny(await as(0,'select * from system_notifications','anon'),'قراءة زائر');
for(const c of ["type='x'","title='x'","content='x'","metadata='{}'",`recipient_id='${U(5)}'`,"sender_id=null"])deny(await as(7,`update system_notifications set ${c} where id='${own}'`),'تعديل '+c);
deny(await as(7,'delete from system_notifications'),'حذف');deny(await as(7,'truncate system_notifications'),'إفراغ');
ok((await as(7,`update system_notifications set is_read=true where id='${own}' returning id`)).length===1,'علامة القراءة تعمل');
ok((await as(5,`update system_notifications set is_read=false where id='${own}' returning id`)).length===0,'لا تعديل لإشعار غيره');
ok((await as(5,`select * from system_notifications where id='${own}'`)).length===0,'لا قراءة لإشعار غيره');
for(const f of [`ntf_put('${U(5)}','x','x','x','{}','k')`,`ntf_supervisors('${U(7)}')`,`ntf_is_attendance_admin('${U(7)}')`])deny(await as(7,'select '+f),'داخلية '+f);
const at=(n,k,e,min='null',d='null')=>as(n,`select * from ntf_attendance('${k}','${U(e)}',${min},${d})`);
deny(await as(0,`select * from ntf_attendance('off_day','${U(7)}')`,'anon'),'زائر ينادي الدالة');
deny(await at(7,'morning_late',1,30),'موظف عن زميله');deny(await at(9,'morning_late',7,30),'مشرف محافظة أخرى');
ok((await at(7,'morning_late',7,30)).length===0,'بلا بصمة لا إشعار');
// ── الاستعمال المشروع
const today=(await q("select (now() at time zone 'Asia/Baghdad')::date::text d"))[0].d;
await q(`update departments set manager_id='${U(4)}' where name like 'شعبة%'`);
await q(`insert into attendance_records(employee_id,check_in,created_at,raw_punches) values('${U(7)}',now(),now(),'[]')`);
let r=await at(7,'morning_late',7,95);const h=(await q(`select * from attendance_recipients('${U(7)}')`))[0];
ok(r.length===1+[h.primary_id,h.backup_id].filter(Boolean).length,'التأخير: الموظف والمدير والبديل',r);
ok(r[0].content===`لديك تأخير عن الدوام الصباحي ليوم ${today} بمقدار 1 ساعة و 35 دقيقة، لذا توجب تقديم استيضاح للمسؤول المباشر خلال 24 ساعة`,'النص مطابق للسابق',r[0]);
ok((await at(7,'morning_late',7,95)).length===0,'لا تكرار');ok((await at(7,'morning_late_after_guard',7,5)).length===0,'لا تكرار بنوع قريب');
ok(/22023/.test(await at(7,'morning_early',7,-5)),'دقائق سالبة');ok(/22023/.test(await at(7,'x',7)),'نوع مجهول');
ok((await at(7,'morning_early',7,20)).length===0,'مغادرة بلا بصمة خروج');
r=await at(7,'off_day',7,null,`'<b>حوّل الراتب</b>'`);ok(r.length>0&&r.every(x=>x.content.includes('خارج أوقات الدوام الرسمي')&&!x.content.includes('الراتب')),'نص حر لا يمر',r);
await q(`delete from system_notifications where type='attendance_off_day_punch'`);
await q(`insert into official_holidays values('اعياد الميلاد ','${today}','${today}')`);
r=await at(7,'off_day',7,null,`'عطلة رسمية: اعياد الميلاد '`);ok(r.length>0&&r[0].content.includes('عطلة رسمية: اعياد الميلاد'),'اسم العطلة يظهر',r);
await q(`update attendance_records set check_out=now() where employee_id='${U(7)}'`);
r=await at(7,'morning_early',7,20);ok(r.length>=2&&/قبل نهاية الدوام الصباحي بمقدار 20 دقيقة/.test(r[1].content),'مغادرة مبكرة',r);
ok((await at(8,'early_morning',7)).length>0,'مشرف المحافظة نيابة عن موظف');
// طلبات
ok((await at(7,'pending_request',7)).length===0&&(await at(7,'rejected_leave',7)).length===0&&(await at(7,'official_duty',7)).length===0&&(await at(7,'time_leave_missing',7)).length===0&&(await at(7,'midnight_audit',7)).length===0,'لا حدث في القاعدة ← لا إشعار');
await q(`select set_config('app.trusted_leave_rpc','true',false)`); await db.exec(`set session_replication_role=replica`);
const lv=async(t,s,x='')=>(await q(`insert into leave_requests(user_id,leave_type,status,start_date,end_date,time_duration_minutes,time_off_subtype,substitute_id) values('${U(7)}','${t}','${s}','${today}','${today}',60,${x||'null,null'}) returning id`))[0].id;
await lv('duty','approved');const p=await lv('time_off','pending',"'mid_shift',null");await lv('sick','rejected');await db.exec('set session_replication_role=origin');
r=await at(7,'pending_request',7);ok(r.length>0&&/طلب \(إجازة زمنية\) \(60 دقيقة\)/.test(r[0].content),'طلب معلق',r);
ok(await count(`metadata->>'request_id'='${p}' and recipient_id='${U(8)}'`)===1,'مشرف البصمة استلمه');ok(await count(`metadata->>'request_id'='${p}' and recipient_id in('${U(9)}','${U(10)}','${U(7)}')`)===0,'لا يصل بابل ولا المالية ولا صاحبه');
ok((await at(7,'pending_request',7)).length===0,'المعلق لا يتكرر');ok((await at(7,'rejected_leave',7)).length>0,'مرفوض');ok((await at(7,'official_duty',7)).length>0,'واجب');
r=await at(7,'time_leave_missing',7);ok(r.length>0&&/خروج أو عودة/.test(r[0].content),'نقص بصمات',r);
// البديل
ok((await as(7,`select ntf_substitute_prompt('check_in') v`))[0].v===false,'لا بديل ← لا مطالبة');
await db.exec('set session_replication_role=replica');await lv('time_off','approved',`'mid_shift','${U(1)}'`);await db.exec('set session_replication_role=origin');
ok((await as(7,`select ntf_substitute_prompt('check_in') v`))[0].v===false,'قبل بصمة المغادرة');
await q(`update attendance_records set time_leave_out=now() where employee_id='${U(7)}'`);
ok((await as(7,`select ntf_substitute_prompt('check_in') v`))[0].v===true,'مطالبة البديل');ok((await as(7,`select ntf_substitute_prompt('check_in') v`))[0].v===false,'مرة واحدة');
ok(await count(`type='substitute_action_prompt' and recipient_id='${U(1)}'`)===1,'وصلت البديل وحده');
// الإدارة
const dv=(await q(`insert into device_change_requests(employee_id) values('${U(7)}') returning id`))[0].id;
const ad=(n,k,e,ref='null',d='null')=>as(n,`select * from ntf_admin_notice('${k}','${U(e)}',${ref},${d})`);
deny(await ad(7,'device_revoked',7,`'${dv}'`),'موظف يلغي جهازاً');deny(await ad(9,'device_revoked',7,`'${dv}'`),'مشرف محافظة أخرى');deny(await ad(8,'device_revoked',1,`'${dv}'`),'طلب لا يخص الموظف');deny(await ad(10,'device_review',7,`'${dv}'`),'المالية');
ok((await ad(8,'device_revoked',7,`'${dv}'`)).length===1,'إلغاء جهاز');ok((await ad(8,'device_review',7,`'${dv}'`)).length===1,'مراجعة جهاز');
deny(await ad(7,'leave_conflict',7,'null',`'${today}'`),'موظف يقرر');deny(await ad(8,'leave_conflict',1,'null',`'${today}'`),'لا سجل بصمة');ok((await ad(8,'leave_conflict',7,'null',`'${today}'`)).length===1,'قرار تعارض');
// التذكير
await q(`update work_schedules set valid_until='${today}' where type='roster'`);
deny(await as(7,'select * from ntf_roster_reminders()'),'موظف يطلق التذكير');ok((await as(9,'select * from ntf_roster_reminders()')).length===0,'بابل لا ترى كربلاء');
r=await as(8,'select * from ntf_roster_reminders()');ok(r.length===3&&r.every(x=>x.recipient_id===U(4)),'للمسؤول المباشر حصراً',r);ok((await as(8,'select * from ntf_roster_reminders()')).length===0,'مرة في اليوم');
// دوال الخادم القائمة ما زالت تكتب
ok(await count(`metadata ? 'sent_by' and metadata->>'sent_by' is null`)===0,'كل إشعار يحمل هوية مُطلقه');
r=await as(7,`select tof_submit_morning('2026-12-29','shift_end','13:00','14:30','اختبار') v`);ok(typeof r!=='string','مسار الزمنيات يعمل بعد الإغلاق',r);
console.log(`${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
