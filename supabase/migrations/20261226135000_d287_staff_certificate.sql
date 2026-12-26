-- D287: شاشة الحوافز تحتاج شهادة الموظف، وكانت تقرؤها من الجدول المالي. المدير غير المشرف كان يرى «بدون شهادة» دائماً.
begin;
set local lock_timeout = '3s';
create or replace function public.staff_certificate(p_user uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  with recursive me as (select id, governorate, admin_role from public.profiles where id = auth.uid()),
  up as (
    select d.id, d.parent_id, d.manager_id, 1 as n from public.departments d join public.profiles p on p.department_id = d.id where p.id = p_user
    union all select d.id, d.parent_id, d.manager_id, up.n + 1 from public.departments d join up on d.id = up.parent_id where up.n < 10
  )
  select f.certificate_text from public.financial_records f join public.profiles p on p.id = f.user_id
  where f.user_id = p_user and auth.uid() is not null and (
    p_user = auth.uid()
    or public.get_my_admin_role() in ('developer', 'general')
    or (public.get_my_admin_role() in ('hr', 'finance') and p.governorate = (select governorate from me))
    or exists (select from up where manager_id = auth.uid()))
$$;
revoke all on function public.staff_certificate(uuid) from public, anon;
grant execute on function public.staff_certificate(uuid) to authenticated;
commit;
notify pgrst, 'reload schema';
