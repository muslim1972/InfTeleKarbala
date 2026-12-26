-- D287: يُطبق قبل 20261226150000، ولا يغيّر صلاحية أحد.
begin;
set local lock_timeout = '3s';

-- تعمل بصلاحية القاعدة لا بصلاحية من عدّل الاسم، فلا يتخلف الاسم في السجل المالي بصمت
create or replace function public.sync_financial_fullname() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.financial_records set full_name = new.full_name where user_id = new.id;
  return new;
end $$;
revoke all on function public.sync_financial_fullname() from public, anon, authenticated;

-- المحافظة في السجل المالي تتبع ملف الموظف لا ما يرسله المتصفح، لأن الصلاحية تُبنى عليها
create or replace function public.set_pay_governorate() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user = 'authenticated' then
    -- من لا يرى ملف الموظف تصير المحافظة عنده فارغة فترفضه السياسة
    new.governorate := (select governorate from public.profiles where id = new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists aa_set_pay_governorate on public.financial_records;
create trigger aa_set_pay_governorate before insert or update of user_id, governorate on public.financial_records
  for each row execute function public.set_pay_governorate();
commit;
