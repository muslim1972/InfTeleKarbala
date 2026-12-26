-- D287: النسخ الشهرية تحوي رواتب كل الموظفين وملفاتهم. كانت سياستها using(true) لكل مسجل دخول.
-- الواجهة لا تقرأ الجدولين مباشرة: الاستعراض عبر get_historical_user_data، والحفظ والتفعيل عبر دوال SECURITY DEFINER.
begin;
set local lock_timeout = '3s';
drop policy if exists snapshot_financials_select_authenticated on public.monthly_snapshot_financials;
drop policy if exists snapshot_profiles_select_authenticated on public.monthly_snapshot_profiles;
revoke all on public.monthly_snapshot_financials, public.monthly_snapshot_profiles from public, anon, authenticated;
do $$
declare me uuid; other uuid; snap uuid; r jsonb; boss uuid;
begin
  if has_table_privilege('authenticated','public.monthly_snapshot_financials','select')
     or has_table_privilege('authenticated','public.monthly_snapshot_profiles','select') then raise exception 'بقيت صلاحية قراءة'; end if;
  select s.snapshot_id, s.user_id into snap, me from public.monthly_snapshot_financials s join public.profiles p on p.id = s.user_id
    where p.role = 'user' and p.is_retired is not true limit 1;
  if me is null then return; end if; -- قاعدة فارغة (اختبار)
  select user_id into other from public.monthly_snapshot_financials where snapshot_id = snap and user_id <> me limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', me, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', me::text, true);
  r := public.get_historical_user_data(snap, me);
  if r->'financial' is null or r->'financial' = 'null' then raise exception 'تعذر على الموظف عرض سجله السابق'; end if;
  begin
    perform public.get_historical_user_data(snap, other); raise exception 'موظف قرأ سجل غيره' using errcode = 'P0001';
  exception when insufficient_privilege then null; end;
  select id into boss from public.profiles where admin_role = 'finance' limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', boss, 'role', 'authenticated')::text, true), set_config('request.jwt.claim.sub', boss::text, true);
  r := public.get_historical_user_data(snap, other);
  if r->'financial' is null or r->'financial' = 'null' then raise exception 'تعذر على المالية عرض سجل'; end if;
end $$;
commit;
notify pgrst, 'reload schema';

-- إعدادات التطبيق كانت قابلة للكتابة من أي زائر. الكتابة المشروعة عبر toggle_requests_tab_all وsave_special_work_presets وحدهما.
begin;
set local lock_timeout = '3s';
drop policy if exists "Allow write app_settings" on public.app_settings;
revoke insert, update, delete, truncate on public.app_settings from public, anon, authenticated;
do $$ begin
  if exists (select from pg_proc where pronamespace = 'public'::regnamespace and proname in ('toggle_requests_tab_all', 'save_special_work_presets')
             and (not prosecdef or proowner <> (select relowner from pg_class where oid = 'public.app_settings'::regclass) and not (select rolbypassrls from pg_roles where oid = proowner)))
  then raise exception 'دالة كتابة ستتعطل'; end if;
  if not has_table_privilege('authenticated', 'public.app_settings', 'select') then raise exception 'القراءة لازمة للواجهة'; end if;
end $$;
commit;
