-- مصفوفة الأدوار على قاعدة معزولة. 1 موظف كربلاء، 2 مطور كربلاء، 3 عام كربلاء، 4 عام بابل، 5 موارد كربلاء، 6 مالية كربلاء، 7 بصمة كربلاء، 8 إعلام كربلاء، 9 موظف بابل
\set ON_ERROR_STOP 0
\pset tuples_only on
\pset format unaligned
\set QUIET on
drop schema if exists tst cascade; create schema tst; create function tst.id(n int) returns uuid language sql immutable as $$ select ('d2850000-0000-4000-8000-00000000000'||n)::uuid $$;
begin; set local session_replication_role=replica;
insert into auth.users(instance_id,id,aud,role,email) select '00000000-0000-0000-0000-000000000000',('d2850000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated','d285-'||n||'@test.invalid' from generate_series(4,9) n on conflict do nothing;
insert into profiles(id,job_number,governorate,full_name,role) select ('d2850000-0000-4000-8000-00000000000'||n)::uuid,'d285-'||n,'karbala','اختبار '||n,'user' from generate_series(4,9) n on conflict do nothing;
update profiles set face_descriptor=null, governorate=case when right(id::text,1) in ('4','9') then 'babil' else 'karbala' end, role=case when right(id::text,1) in ('1','9') then 'user' else 'admin' end,
 admin_role=case right(id::text,1) when '2' then 'developer' when '3' then 'general' when '4' then 'general' when '5' then 'hr' when '6' then 'finance' when '7' then 'biometric' when '8' then 'media' end;
delete from financial_records; delete from yearly_records; delete from administrative_summary; delete from five_year_leaves; delete from thanks_details; delete from penalties_details; delete from committees_details; delete from field_change_logs; delete from activity_logs;
insert into financial_records(user_id,nominal_salary,governorate,full_name,remaining_leaves_balance) select id,500000,governorate,full_name,30 from profiles;
insert into yearly_records(user_id,year) select id,2026 from profiles; insert into administrative_summary(user_id) select id from profiles;
insert into field_change_logs(table_name,record_id,field_name,new_value) select 'profiles',id,'password_hash','$2a$x' from profiles union all select 'profiles',id,'full_name','x' from profiles union all select 'financial_records',id,'nominal_salary','5' from financial_records;
delete from departments where name like 'tst-%'; insert into departments(id,name,level,governorate,manager_id) values (tst.id(1),'tst-قسم',2,'karbala',tst.id(8)); insert into departments(id,name,level,governorate,parent_id) values (tst.id(2),'tst-شعبة',3,'karbala',tst.id(1));
update profiles set department_id=tst.id(2) where id=tst.id(1); update financial_records set certificate_text='بكالوريوس';
commit;
create function tst.u(n int) returns void language sql as $$ select set_config('request.jwt.claims', json_build_object('sub','d2850000-0000-4000-8000-00000000000'||n,'role','authenticated','aal','aal2')::text,false), set_config('request.jwt.claim.sub','d2850000-0000-4000-8000-00000000000'||n,false) $$;
create function tst.try(q text) returns text language plpgsql as $$ declare r text; begin execute q into r; return coalesce(r,'0'); exception when others then return 'ERR '||sqlstate||' '||sqlerrm; end $$;
create function tst.t(want text, got text, name text) returns text language sql as $$ select case when got ~ want then '✓ ' else '✗ ' end||name||case when got ~ want then '' else ' ⇐ '||coalesce(got,'فارغ')||' والمتوقع '||want end $$;
grant usage on schema tst to authenticated,anon; grant execute on all functions in schema tst to authenticated,anon;
\echo == موظف كربلاء
reset role; select tst.u(1) is null; set role authenticated;
select tst.t('^1/1/1$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(5) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('^0$',tst.try($$with x as (update financial_records set nominal_salary=9999999 where user_id=tst.id(1) returning 1) select count(*) from x$$),'لا يرفع راتبه');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^0/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('ERR 42501',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
select tst.t('ERR|^0$|^(user|biometric|media)$',tst.try($$update profiles set role=$q$admin$q$,admin_role=$q$developer$q$ where id=tst.id(1) returning admin_role$$),'لا يرقّي نفسه');
select tst.t('^لاشيء$',tst.try($$select coalesce(admin_role,$q$لاشيء$q$) from profiles where id=tst.id(1)$$),'دوره كما كان');
\echo == المطور
reset role; select tst.u(2) is null; set role authenticated;
select tst.t('^9/9/9$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^18/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('^1$',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
\echo == العام كربلاء
reset role; select tst.u(3) is null; set role authenticated;
select tst.t('^9/9/9$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^18/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('^1$',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
\echo == العام بابل
reset role; select tst.u(4) is null; set role authenticated;
select tst.t('^9/9/9$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^18/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('^1$',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
\echo == الموارد
reset role; select tst.u(5) is null; set role authenticated;
select tst.t('^7/7/7$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^14/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('^1$',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
\echo == المالية
reset role; select tst.u(6) is null; set role authenticated;
select tst.t('^7/7/7$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^1$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^14/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('^1$',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
\echo == البصمة
reset role; select tst.u(7) is null; set role authenticated;
select tst.t('^1/1/1$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('^0$',tst.try($$with x as (update financial_records set nominal_salary=9999999 where user_id=tst.id(7) returning 1) select count(*) from x$$),'لا يرفع راتبه');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^0/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('ERR 42501',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
select tst.t('ERR|^0$|^(user|biometric|media)$',tst.try($$update profiles set role=$q$admin$q$,admin_role=$q$developer$q$ where id=tst.id(7) returning admin_role$$),'لا يرقّي نفسه');
select tst.t('^biometric$',tst.try($$select coalesce(admin_role,$q$لاشيء$q$) from profiles where id=tst.id(7)$$),'دوره كما كان');
\echo == الإعلام
reset role; select tst.u(8) is null; set role authenticated;
select tst.t('^1/1/1$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(9) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('^0$',tst.try($$with x as (update financial_records set nominal_salary=9999999 where user_id=tst.id(8) returning 1) select count(*) from x$$),'لا يرفع راتبه');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^0/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('ERR 42501',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
select tst.t('ERR|^0$|^(user|biometric|media)$',tst.try($$update profiles set role=$q$admin$q$,admin_role=$q$developer$q$ where id=tst.id(8) returning admin_role$$),'لا يرقّي نفسه');
select tst.t('^media$',tst.try($$select coalesce(admin_role,$q$لاشيء$q$) from profiles where id=tst.id(8)$$),'دوره كما كان');
\echo == موظف بابل
reset role; select tst.u(9) is null; set role authenticated;
select tst.t('^1/1/1$',tst.try($$select (select count(*) from financial_records)||chr(47)||(select count(*) from yearly_records)||chr(47)||(select count(*) from administrative_summary)$$),'قراءة الرواتب والسنوي والإداري');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=29 where user_id=tst.id(1) returning 1) select count(*) from x$$),'تعديل راتب في كربلاء');
select tst.t('^0$',tst.try($$with x as (update financial_records set remaining_leaves_balance=28 where user_id=tst.id(4) returning 1) select count(*) from x$$),'تعديل راتب في بابل');
select tst.t('^0$',tst.try($$with x as (update financial_records set nominal_salary=9999999 where user_id=tst.id(9) returning 1) select count(*) from x$$),'لا يرفع راتبه');
select tst.t('ERR 42501',tst.try($$with x as (delete from financial_records returning 1) select count(*) from x$$),'حذف مباشر مرفوض');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'سجل النشاط مغلق');
select tst.t('^0/0$',tst.try($$select count(*) filter (where field_name in (chr(102)||$q$ull_name$q$,$q$nominal_salary$q$))||chr(47)||count(*) filter (where field_name=$q$password_hash$q$) from field_change_logs$$),'سجل التغييرات بلا أسرار');
select tst.t('ERR 42501',tst.try($$with x as (insert into penalties_details(user_id,year,penalty_type) values (tst.id(1),2026,$q$x$q$) returning 1) select count(*) from x$$),'إضافة عقوبة');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_financials$$),'monthly_snapshot_financials مغلق');
select tst.t('ERR 42501',tst.try($$select count(*) from monthly_snapshot_profiles$$),'monthly_snapshot_profiles مغلق');
select tst.t('ERR 42501',tst.try($$update app_settings set value=value returning 1$$),'إعدادات التطبيق');
select tst.t('ERR|^0$|^(user|biometric|media)$',tst.try($$update profiles set role=$q$admin$q$,admin_role=$q$developer$q$ where id=tst.id(9) returning admin_role$$),'لا يرقّي نفسه');
select tst.t('^لاشيء$',tst.try($$select coalesce(admin_role,$q$لاشيء$q$) from profiles where id=tst.id(9)$$),'دوره كما كان');
\echo == حفظ كما ترسله شاشة إدارة الموظفين
reset role; select tst.u(5) is null; set role authenticated;
select tst.t('^1$',tst.try($$with x as (insert into financial_records select (jsonb_populate_record(null::financial_records,to_jsonb(t)||jsonb_build_object($q$updated_at$q$,now()))).* from financial_records t where user_id=tst.id(1) on conflict (user_id) do update set updated_at=now() returning 1) select count(*) from x$$),'الموارد تحفظ financial_records');
select tst.t('^1$',tst.try($$with x as (insert into administrative_summary select (jsonb_populate_record(null::administrative_summary,to_jsonb(t)||jsonb_build_object($q$updated_at$q$,now()))).* from administrative_summary t where user_id=tst.id(1) on conflict (user_id) do update set updated_at=now() returning 1) select count(*) from x$$),'الموارد تحفظ administrative_summary');
select tst.t('^1$',tst.try($$with x as (insert into yearly_records select (jsonb_populate_record(null::yearly_records,to_jsonb(t)||jsonb_build_object($q$updated_at$q$,now()))).* from yearly_records t where user_id=tst.id(1) on conflict (user_id,year) do update set updated_at=now() returning 1) select count(*) from x$$),'الموارد تحفظ yearly_records');
\echo == موظف جديد في بابل بلا محافظة، كما ترسله شاشة الإضافة
reset role; delete from financial_records where user_id in (tst.id(9),tst.id(1)); select tst.u(4) is null; set role authenticated;
select tst.t('^babil$',tst.try($$insert into financial_records(user_id,nominal_salary) values (tst.id(9),0) returning governorate$$),'المحافظة من الملف لا من الافتراضي');
reset role; delete from financial_records where user_id=tst.id(9); select tst.u(6) is null; set role authenticated;
select tst.t('ERR 42501',tst.try($$insert into financial_records(user_id,nominal_salary,governorate) values (tst.id(9),0,$q$karbala$q$) returning governorate$$),'المالية لا تنتحل محافظة لتكتب لموظف بابل');
select tst.t('^karbala$',tst.try($$insert into financial_records(user_id,nominal_salary) values (tst.id(1),0) returning governorate$$),'المالية تضيف في محافظتها');
\echo == مزامنة الاسم
reset role; select tst.u(5) is null; set role authenticated;
select tst.t('^اسم جديد$',tst.try($$update profiles set full_name=$q$اسم جديد$q$ where id=tst.id(1) returning full_name$$),'الموارد تعدل الاسم');
reset role; select tst.t('^اسم جديد$',(select full_name from financial_records where user_id=tst.id(1)),'الاسم وصل السجل المالي');
\echo == السجلات الجديدة بلا أسرار
reset role; select set_config('request.jwt.claims','',false) is null, set_config('request.jwt.claim.sub','',false) is null; update profiles set password_hash='SECRET-H', two_factor_code='SECRET-2', face_descriptor='["SECRET-F"]' where id=tst.id(1);
select tst.t('^0/0$',(select count(*) from activity_logs where details::text like '%SECRET-%')||'/'||(select count(*) from field_change_logs where coalesce(new_value,'')||coalesce(old_value,'') like '%SECRET-%'),'لا سر في السجلين');
select tst.t('^[1-9]',(select count(*) from activity_logs where target_table='profiles' and action='UPDATE')::text,'التعديل ما زال يُسجَّل');
select tst.t('^\*\*\*$',(select new_value from field_change_logs where field_name='face_descriptor' and record_id=tst.id(1)),'يُسجَّل أن الحقل تغيّر');
\echo == شهادة الموظف 1 لمن يحتاجها
reset role; update financial_records set certificate_text='بكالوريوس';
reset role; select tst.u(1) is null; set role authenticated; select tst.t('بكالوريوس',tst.try('select staff_certificate(tst.id(1))'),'صاحبها');
reset role; select tst.u(8) is null; set role authenticated; select tst.t('بكالوريوس',tst.try('select staff_certificate(tst.id(1))'),'مديره الأعلى وهو مشرف إعلام');
reset role; select tst.u(5) is null; set role authenticated; select tst.t('بكالوريوس',tst.try('select staff_certificate(tst.id(1))'),'الموارد');
reset role; select tst.u(4) is null; set role authenticated; select tst.t('بكالوريوس',tst.try('select staff_certificate(tst.id(1))'),'العام');
reset role; select tst.u(7) is null; set role authenticated; select tst.t('^0$',tst.try('select staff_certificate(tst.id(1))'),'البصمة وليس مديره');
reset role; select tst.u(9) is null; set role authenticated; select tst.t('^0$',tst.try('select staff_certificate(tst.id(1))'),'موظف آخر');
\echo == زائر
reset role; select set_config('request.jwt.claims','{"role":"anon"}',false) is null, set_config('request.jwt.claim.sub','',false) is null; set role anon; select tst.t('ERR 42501',tst.try('select staff_certificate(tst.id(1))'),'زائر: الشهادة'); select tst.t('ERR 42501',tst.try('select my_staff_scope()'),'زائر: النطاق');
select tst.t('ERR 42501',tst.try($$select count(*) from financial_records$$),'زائر: financial_records');
select tst.t('ERR 42501',tst.try($$select count(*) from yearly_records$$),'زائر: yearly_records');
select tst.t('ERR 42501',tst.try($$select count(*) from administrative_summary$$),'زائر: administrative_summary');
select tst.t('ERR 42501',tst.try($$select count(*) from field_change_logs$$),'زائر: field_change_logs');
select tst.t('ERR 42501',tst.try($$select count(*) from activity_logs$$),'زائر: activity_logs');
select tst.t('ERR 42501',tst.try($$select count(*) from penalties_details$$),'زائر: penalties_details');
select tst.t('ERR 42501',tst.try($$select count(*) from thanks_details$$),'زائر: thanks_details');
reset role;
