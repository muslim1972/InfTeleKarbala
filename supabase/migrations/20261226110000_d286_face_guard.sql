-- D286: يُطبق بعد نشر الواجهة الجديدة، لأن الواجهة السابقة تكتب العمود مباشرة.
-- قبله كان أي موظف يستطيع استبدال بصمة وجهه من خارج التطبيق دون كلمة مرور.
begin;
set local lock_timeout = '3s';
create or replace function attendance_private.guard_face_descriptor()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.face_descriptor is not distinct from old.face_descriptor
     or auth.uid() is null
     or coalesce(auth.jwt()->>'role', '') = 'service_role'
     or coalesce(current_setting('app.trusted_face_rpc', true), '') = 'true'
     or exists (select from public.profiles a where a.id = auth.uid() and a.id <> new.id
                and a.admin_role in ('developer', 'it_supervisor', 'general', 'director', 'biometric', 'hr_supervisor', 'attendance_supervisor'))
  then return new; end if;
  raise exception 'تسجيل الوجه يتطلب كلمة مرور المسؤول' using errcode = '42501';
end $$;
revoke all on function attendance_private.guard_face_descriptor() from public, anon, authenticated;
drop trigger if exists ab_guard_face_descriptor on public.profiles;
create trigger ab_guard_face_descriptor before update of face_descriptor on public.profiles
  for each row execute function attendance_private.guard_face_descriptor();
commit;
