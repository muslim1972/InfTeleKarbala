-- كل سطر يطبع ناتجه وما يُتوقع منه. بيانات وهمية: 1 موظف كربلاء، 2 مطور، 3 مشرف عام كربلاء، 4 مشرف عام بابل، 5 موظف بابل، 6 مشرف موارد
\set ON_ERROR_STOP 0
\pset tuples_only on
\pset format unaligned
drop schema if exists tst cascade; create schema tst;
begin; set local session_replication_role=replica;
insert into auth.users(instance_id,id,aud,role,email) select '00000000-0000-0000-0000-000000000000',('d2850000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated','d285-'||n||'@test.invalid' from generate_series(4,6) n on conflict do nothing;
insert into auth.sessions(id,user_id,created_at,updated_at,aal) select ('d2850000-0000-4000-9000-00000000000'||n)::uuid,('d2850000-0000-4000-8000-00000000000'||n)::uuid,now(),now(),'aal2' from generate_series(4,6) n on conflict do nothing;
insert into profiles(id,job_number,governorate,full_name,role) select ('d2850000-0000-4000-8000-00000000000'||n)::uuid,'d285-'||n,'babil','اختبار '||n,'user' from generate_series(4,6) n on conflict do nothing;
update profiles set role='admin',admin_role=case right(id::text,1) when '2' then 'developer' when '6' then 'hr' else 'general' end where right(id::text,1) in ('2','3','4','6');
commit;
create or replace function tst.u(n int) returns void language sql as $$ select set_config('request.jwt.claims', json_build_object('sub','d2850000-0000-4000-8000-00000000000'||n,'role','authenticated','aal','aal2','session_id','d2850000-0000-4000-9000-00000000000'||n)::text,false), set_config('request.jwt.claim.sub','d2850000-0000-4000-8000-00000000000'||n,false) $$;
create or replace function tst.t(want text, got text, name text) returns text language sql as $$ select case when got ~ want then '✓ ' else '✗ ' end||name||case when got ~ want then '' else ' ⇐ '||coalesce(got,'فارغ') end $$;
create or replace function tst.try(q text) returns text language plpgsql as $$ declare r text; begin execute q into r; return r; exception when others then return 'ERR '||sqlstate||' '||sqlerrm; end $$;
create table tst.v as select jsonb_agg(x) d from (select (select jsonb_agg(0.1*g+k*0) from generate_series(1,128) k) x from generate_series(1,3) g) q; 
delete from public.system_notifications; delete from attendance_private.face_attempts; delete from attendance_private.face_requests; delete from attendance_private.face_gate;
select attendance_private.set_face_password('karbala','Test-Pass-9',true); select attendance_private.set_face_password('babil','Babil-Pass-9',true);
create table tst.rq(id uuid); create table tst.c(code text); grant usage on schema tst to authenticated,anon; grant execute on all functions in schema tst to authenticated,anon; grant all on all tables in schema tst to authenticated;
\echo == التسجيل
select tst.u(1); set role authenticated;
select tst.t('password',face_enroll('nope')::text,'كلمة خاطئة');
select tst.t('password',face_enroll('Babil-Pass-9')::text,'كلمة بابل لا تعمل في كربلاء');
select tst.t('"ok": true',face_enroll(' test-pass-9 ')::text,'الموروثة بحالة أحرف أخرى');
select tst.t('22023',tst.try($$select face_enroll('test-pass-9','[[1,2]]')$$),'بصمة فاسدة');
select tst.t('"ok": true',face_enroll('test-pass-9',(select d from tst.v),'dev-A')::text,'حفظ البصمة');
select tst.t('true.*dev-A',face_enroll('test-pass-9',(select d from tst.v),'dev-B')::text||(select primary_device_id from profiles where id=auth.uid()),'التجديد لا يغير الجهاز');
select tst.t('42501',tst.try($$update profiles set face_descriptor='[[9]]' where id=auth.uid() returning 'x'$$),'كتابة مباشرة مرفوضة');
select tst.t('^ok',tst.try($$update profiles set avatar_url='x' where id=auth.uid() returning 'ok'$$),'عمود آخر مسموح');
\echo == حدود الموظف
select tst.t('42501',tst.try('select count(*) from attendance_private.face_requests'),'لا يقرأ الطلبات');
select tst.t('42501',tst.try($$select attendance_private.set_face_password('karbala','Hack@123')$$),'لا يضبط الكلمة');
select tst.t('42501',tst.try($$select face_password_change('karbala','test-pass-9','Hack@1234')$$),'لا يغيّر ولو عرف القديمة');
select tst.t('42501',tst.try($$select face_password_forgot('karbala')$$),'لا يطلب');
select tst.t('"areas": \[\]',face_password_status()::text,'لا يرى محافظة');
reset role; select tst.u(6); set role authenticated;
select tst.t('42501',tst.try($$select face_password_change('babil','Babil-Pass-9','Hack@1234')$$),'مشرف الموارد لا يغيّر');
\echo == التغيير
reset role; select tst.u(3); set role authenticated;
select tst.t('^karbala$',(select string_agg(a->>'governorate',',') from jsonb_array_elements(face_password_status()->'areas') a),'العام يرى محافظته وحدها');
select tst.t('42501',tst.try($$select face_password_change('babil','Babil-Pass-9','Hack@1234')$$),'العام لا يغيّر محافظة أخرى');
select tst.t('password',face_password_change('karbala','bad','New@12345')::text,'قديمة خاطئة');
select tst.t('weak',face_password_change('karbala','test-pass-9','abcd1234')::text,'بلا رمز: ضعيفة');
select tst.t('weak',face_password_change('karbala','test-pass-9','Ab@1')::text,'قصيرة');
select tst.t('same',face_password_change('karbala','test-pass-9','TEST-pass-9')::text,'نفس الحالية');
select tst.t('"ok": true',face_password_change('karbala','test-pass-9','New@12345')::text,'تغيير ناجح');
reset role; delete from attendance_private.face_attempts; select tst.u(1); set role authenticated;
select tst.t('password',face_enroll('test-pass-9')::text,'السابقة توقفت');
select tst.t('password',face_enroll('new@12345')::text,'حالة الأحرف صارت محسوبة');
select tst.t('"ok": true',face_enroll('New@12345')::text,'الجديدة تعمل');
\echo == نسيان العام: يصل إلى المطور
reset role; select tst.u(3); set role authenticated;
select tst.t('"ok": true.*"sent": 1',face_password_forgot('karbala')::text,'أُرسل');
select tst.t('wait',face_password_forgot('karbala')::text,'تكرار خلال 5 دقائق');
reset role; insert into tst.rq select id from attendance_private.face_requests where issued_at is null;
select tst.t('^2$',(select string_agg(right(recipient_id::text,1),',') from system_notifications where type='face_password' and metadata->>'step'='issue'),'المستلم هو المطور وحده');
select tst.u(3); set role authenticated; select tst.t('42501',tst.try('select face_password_issue((select id from tst.rq))'),'الطالب لا يولّد لنفسه');
reset role; select tst.u(4); set role authenticated; select tst.t('42501',tst.try('select face_password_issue((select id from tst.rq))'),'عام بابل لا يولّد');
select tst.t('42501',tst.try('select face_password_open((select id from tst.rq))'),'ولا يفتح');
reset role; select tst.u(2); set role authenticated;
select tst.t('^1$',jsonb_array_length(face_password_status()->'requests')::text,'المطور يراه في البطاقة');
select tst.t('^\{"ok": true\}$',face_password_issue((select id from tst.rq))::text,'المطور يولّد، ولا تُعرض له');
select tst.t('issued',face_password_issue((select id from tst.rq))::text,'لا توليد ثانٍ');
select tst.t('42501',tst.try('select face_password_open((select id from tst.rq))'),'المطور لا يفتحها');
reset role; select tst.t('^0$',(select count(*)::text from system_notifications n join attendance_private.face_requests r on n.content like '%'||r.code||'%' or n.metadata::text like '%'||r.code||'%'),'الكلمة ليست في الإشعار');
select tst.t('^0$',(select count(*)::text from activity_logs l join attendance_private.face_requests r on l.details::text like '%'||r.code||'%'),'ولا في السجل');
select tst.u(3); set role authenticated; insert into tst.c select face_password_open((select id from tst.rq))->>'code' code; 
select tst.t('^.{10}$',(select code from tst.c),'الطالب يفتحها'); select tst.t('^.{10}$',face_password_open((select id from tst.rq))->>'code','ويعيد فتحها قبل التأكيد');
reset role; select tst.u(1); set role authenticated;
select tst.t('"ok": true',face_enroll((select code from tst.c))::text,'المولّدة سارية'); select tst.t('password',face_enroll('New@12345')::text,'وما قبلها توقف');
reset role; select tst.u(3); set role authenticated; select face_password_open((select id from tst.rq),true) is null; select tst.t('gone',face_password_open((select id from tst.rq))::text,'بعد التأكيد مُحيت');
reset role; select tst.t('^0$',(select count(*)::text from attendance_private.face_requests where code is not null),'لا نص مقروء في القاعدة');
\echo == نسيان المطور: يصل إلى عام المحافظة نفسها
select tst.u(2); set role authenticated; select tst.t('"sent": 1',face_password_forgot('babil')::text,'أُرسل'); 
reset role; truncate tst.rq; insert into tst.rq select id from attendance_private.face_requests where issued_at is null;
select tst.t('^4$',(select string_agg(right(recipient_id::text,1),',') from system_notifications where type='face_password' and metadata->>'face_request'=(select id::text from tst.rq)),'المستلم عام بابل');
select tst.u(3); set role authenticated; select tst.t('42501',tst.try('select face_password_issue((select id from tst.rq))'),'عام كربلاء لا يولّد');
reset role; select tst.u(4); set role authenticated; select tst.t('"ok": true',face_password_issue((select id from tst.rq))::text,'عام بابل يولّد');
reset role; select tst.u(2); set role authenticated; select tst.t('^.{10}$',face_password_open((select id from tst.rq))->>'code','المطور يفتحها');
\echo == كلمة لم تُفتح ثم تغيّرت، والمحاولات، والزائر
reset role; select tst.u(5); delete from attendance_private.face_attempts; set role authenticated;
select tst.t('password.*wait',face_enroll('a')::text||face_enroll('b')::text||face_enroll('c')::text||face_enroll('d')::text||face_enroll('e')::text||face_enroll('f')::text,'السادسة تُوقف');
reset role; select tst.u(1); set role authenticated; select tst.t('"ok": true',face_enroll((select code from tst.c))::text,'الزميل غير متأثر');
reset role; set role anon; select tst.t('42501',tst.try($$select face_enroll('x')$$),'زائر: التسجيل'); select tst.t('42501',tst.try('select face_password_status()'),'زائر: الحالة'); reset role;
do $$ declare i int; v text; bad int:=0; r uuid; begin perform tst.u(2);
 for i in 1..200 loop insert into attendance_private.face_requests(governorate,requester,requester_role) values('karbala','d2850000-0000-4000-8000-000000000003','general') returning id into r; perform public.face_password_issue(r);
 select code into v from attendance_private.face_requests where id=r; begin perform public.core_validate_strong_password(v); exception when others then bad:=bad+1; end; if length(v)<>10 or v !~ '[A-Z]' or v !~ '[a-z]' then bad:=bad+1; end if; end loop; raise notice '% 200 كلمة مولّدة، غير مطابقة: %',case when bad=0 then '✓' else '✗' end,bad; end $$;
