-- D287: سجلا التدقيق كانا يحفظان بصمات كلمات المرور ورموز التحقق وبيانات الوجه وIBAN ورواتب الجميع، ويقرؤهما كل مشرف.
-- activity_logs لا تقرؤه أي شاشة: يُغلق. field_change_logs تقرؤه شاشة «سجل التغييرات» وحدها: يُحصر بالدور والمحافظة وبلا الحقول السرية.
begin;
set local lock_timeout = '3s';

-- نطاق إدارة الموظفين: '*' للمطور والمشرف العام، والمحافظة للموارد والمالية، وNULL لغيرهم.
-- get_my_admin_role تعيد it_supervisor مطوراً، وdirector مشرفاً عاماً.
create or replace function public.my_staff_scope() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.get_my_admin_role() in ('developer', 'general') then '*'
              when public.get_my_admin_role() in ('hr', 'finance') then p.governorate end
  from public.profiles p where p.id = auth.uid() and p.role = 'admin'
$$;
revoke all on function public.my_staff_scope() from public, anon;
grant execute on function public.my_staff_scope() to authenticated, service_role;

-- الأسرار لا تُكتب في السجلين بعد اليوم. يبقى أن الحقل تغيّر ومن غيّره ومتى.
create or replace function public.log_table_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  secret constant text[] := array['password','password_hash','two_factor_code','face_descriptor','iban','iban_encrypted'];
  v_user_id uuid := auth.uid();
begin
  if tg_op = 'UPDATE' then
    insert into public.activity_logs (user_id, action, target_table, details)
    values (v_user_id, 'UPDATE', tg_table_name, jsonb_build_object('old', to_jsonb(old) - secret, 'new', to_jsonb(new) - secret));
    return new;
  end if;
  insert into public.activity_logs (user_id, action, target_table, details)
  values (v_user_id, tg_op, tg_table_name, (case when tg_op = 'INSERT' then to_jsonb(new) else to_jsonb(old) end) - secret);
  return case when tg_op = 'INSERT' then new else old end;
end $$;

create or replace function public.log_field_changes() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  secret constant text[] := array['password_hash','two_factor_code','face_descriptor','iban','iban_encrypted'];
  o jsonb := to_jsonb(old); n jsonb := to_jsonb(new); col text;
  modifier_id uuid := coalesce(auth.uid(), new.last_modified_by);
begin
  for col in select jsonb_object_keys(n) loop
    continue when col in ('last_modified_by', 'last_modified_by_name', 'last_modified_at', 'updated_at', 'created_at', 'password');
    continue when (o ->> col) is not distinct from (n ->> col);
    insert into public.field_change_logs (table_name, record_id, field_name, old_value, new_value, changed_by, changed_at)
    values (tg_table_name, new.id, col,
      case when col = any (secret) and o ->> col is not null then '***' else o ->> col end,
      case when col = any (secret) and n ->> col is not null then '***' else n ->> col end, modifier_id, now());
  end loop;
  return new;
end $$;

drop policy if exists "Admins can view activity logs" on public.activity_logs;
revoke all on public.activity_logs from public, anon, authenticated;

drop policy if exists "Admins can view logs" on public.field_change_logs;
drop policy if exists field_change_logs_read on public.field_change_logs;
create policy field_change_logs_read on public.field_change_logs for select to authenticated using (
  field_name <> all (array['password','password_hash','two_factor_code','two_factor_expires_at','face_descriptor','iban','iban_encrypted'])
  and (select public.my_staff_scope()) is not null
  and ((select public.my_staff_scope()) = '*'
    or record_id in (select id from public.profiles where governorate = (select public.my_staff_scope()))
    or record_id in (select id from public.financial_records where governorate = (select public.my_staff_scope()))));
revoke all on public.field_change_logs from public, anon;
revoke update, delete, truncate on public.field_change_logs from authenticated;
commit;
notify pgrst, 'reload schema';
