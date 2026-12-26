-- D286: كلمة مرور المسؤول لتسجيل الوجه تُفحص هنا، لا في المتصفح، ولكل محافظة كلمتها.
-- تُدار من التطبيق: المشرف العام لمحافظته، والمطور لكل المحافظات. لا قيمة لها في هذا الملف:
-- القيمة الابتدائية بعد التطبيق بـ select attendance_private.set_face_password('karbala', '...', true);
begin;
set local lock_timeout = '3s';

create table if not exists attendance_private.face_gate (
  governorate text primary key,
  password_hash text not null,
  -- الكلمة الموروثة كانت تُقبل بأي حالة أحرف. تسقط هذه الرخصة عند أول تغيير.
  any_case boolean not null default false,
  changed_at timestamptz not null default now(),
  changed_by uuid
);
create table if not exists attendance_private.face_attempts (
  user_id uuid not null,
  at timestamptz not null default clock_timestamp()
);
create index if not exists face_attempts_user_at on attendance_private.face_attempts (user_id, at);
create table if not exists attendance_private.face_requests (
  id uuid primary key default gen_random_uuid(),
  governorate text not null,
  requester uuid not null,
  requester_role text not null check (requester_role in ('developer', 'general')),
  requested_at timestamptz not null default clock_timestamp(),
  issued_by uuid,
  issued_at timestamptz,
  -- تبقى حتى يفتحها الطالب ويؤكد حفظها، أو يوماً واحداً، ثم تُمحى.
  code text
);
create index if not exists face_requests_requester on attendance_private.face_requests (requester, requested_at desc);
alter table attendance_private.face_gate enable row level security;
alter table attendance_private.face_attempts enable row level security;
alter table attendance_private.face_requests enable row level security;
revoke all on attendance_private.face_gate, attendance_private.face_attempts, attendance_private.face_requests from public, anon, authenticated;

create or replace function attendance_private.set_face_password(p_governorate text, p_password text, p_any_case boolean default false, p_by uuid default null)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare v text := btrim(coalesce(p_password, ''));
begin
  if p_any_case then
    if length(v) < 6 then raise exception 'ستة أحرف على الأقل'; end if;
    v := lower(v);
  else
    perform public.core_validate_strong_password(v);
  end if;
  insert into attendance_private.face_gate(governorate, password_hash, any_case, changed_by)
    values (p_governorate, extensions.crypt(v, extensions.gen_salt('bf', 10)), p_any_case, p_by)
  on conflict (governorate) do update set password_hash = excluded.password_hash, any_case = excluded.any_case,
    changed_at = now(), changed_by = excluded.changed_by;
end $$;

create or replace function attendance_private.face_password_ok(p_governorate text, p_password text)
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select g.password_hash = extensions.crypt(
      case when g.any_case then lower(btrim(left(coalesce(p_password, ''), 200))) else btrim(left(coalesce(p_password, ''), 200)) end, g.password_hash)
    from attendance_private.face_gate g where g.governorate = p_governorate), false);
$$;

-- خمس محاولات خاطئة في عشر دقائق لكل مستخدم، مشتركة بين التسجيل والتغيير.
create or replace function attendance_private.face_tries_left(p_user uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('face_enroll:' || p_user::text, 0));
  delete from attendance_private.face_attempts where user_id = p_user and at < clock_timestamp() - interval '10 minutes';
  return (select count(*) from attendance_private.face_attempts where user_id = p_user) < 5;
end $$;

-- دور صاحب الجلسة تجاه محافظة بعينها: developer أو general أو لا شيء.
create or replace function attendance_private.face_role(p_governorate text)
returns text language sql stable security definer set search_path = pg_catalog as $$
  select p.admin_role from public.profiles p
  where p.id = auth.uid() and p.role = 'admin' and p.is_retired is not true
    and (p.admin_role = 'developer' or (p.admin_role = 'general' and p.governorate = p_governorate));
$$;
revoke all on function attendance_private.set_face_password(text, text, boolean, uuid), attendance_private.face_password_ok(text, text),
  attendance_private.face_tries_left(uuid), attendance_private.face_role(text) from public, anon, authenticated;

-- بلا بصمة: فحص كلمة المرور قبل فتح الكاميرا. مع بصمة: فحص ثم حفظ لصاحب الجلسة نفسه.
-- الرفض قيمة راجعة لا استثناء، وإلا أُلغي تسجيل المحاولة الخاطئة مع المعاملة.
create or replace function public.face_enroll(p_password text, p_descriptor jsonb default null, p_device text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid(); had_device boolean;
begin
  if u is null then raise exception 'Login required' using errcode = '42501'; end if;
  perform public.core_require_aal2_if_enrolled();
  if not attendance_private.face_tries_left(u) then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
  if not attendance_private.face_password_ok((select governorate from public.profiles where id = u), p_password) then
    insert into attendance_private.face_attempts(user_id) values (u);
    return jsonb_build_object('ok', false, 'reason', 'password');
  end if;
  if p_descriptor is null then return jsonb_build_object('ok', true); end if;

  if jsonb_typeof(p_descriptor) <> 'array' or jsonb_array_length(p_descriptor) not between 3 and 5
     or exists (select from jsonb_array_elements(p_descriptor) v
                where jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 128
                   or exists (select from jsonb_array_elements(v) n where jsonb_typeof(n) <> 'number')) then
    raise exception 'بيانات بصمة الوجه غير صالحة' using errcode = '22023';
  end if;
  select primary_device_id is not null into had_device from public.profiles where id = u for update;
  if not found then raise exception 'Login required' using errcode = '42501'; end if;
  perform set_config('app.trusted_face_rpc', 'true', true);
  update public.profiles set face_descriptor = p_descriptor,
    primary_device_id = coalesce(primary_device_id, nullif(btrim(left(p_device, 200)), '')) where id = u;
  perform set_config('app.trusted_face_rpc', '', true);
  return jsonb_build_object('ok', true, 'had_device', had_device);
end $$;

-- ما يراه صاحب الصلاحية: المحافظات التي يديرها، وطلبات تنتظر توليده، وكلمة وُلّدت له ولم يفتحها.
create or replace function public.face_password_status()
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid();
begin
  perform public.core_require_aal2_if_enrolled();
  update attendance_private.face_requests set code = null where code is not null and issued_at < clock_timestamp() - interval '1 day';
  return jsonb_build_object(
    'areas', coalesce((select jsonb_agg(jsonb_build_object('governorate', a.governorate, 'set', g.governorate is not null,
        'changed_at', g.changed_at, 'changed_by', (select full_name from public.profiles where id = g.changed_by),
        'ready', (select r.id from attendance_private.face_requests r where r.requester = u and r.governorate = a.governorate and r.code is not null
                  order by r.issued_at desc limit 1),
        'waiting', exists (select from attendance_private.face_requests r where r.requester = u and r.governorate = a.governorate
                  and r.issued_at is null and r.requested_at > clock_timestamp() - interval '1 day')) order by a.governorate)
      from (select distinct governorate from public.profiles where governorate is not null
            union select governorate from attendance_private.face_gate) a
      left join attendance_private.face_gate g using (governorate)
      where attendance_private.face_role(a.governorate) is not null), '[]'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'governorate', r.governorate, 'name', p.full_name, 'at', r.requested_at) order by r.requested_at)
      from attendance_private.face_requests r join public.profiles p on p.id = r.requester
      where r.issued_at is null and r.requested_at > clock_timestamp() - interval '1 day' and r.requester <> u
        and attendance_private.face_role(r.governorate) is not null
        and attendance_private.face_role(r.governorate) <> r.requester_role), '[]'));
end $$;

create or replace function public.face_password_change(p_governorate text, p_old text, p_new text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid();
begin
  perform public.core_require_aal2_if_enrolled();
  if attendance_private.face_role(p_governorate) is null then raise exception 'للمطور والمشرف العام فقط' using errcode = '42501'; end if;
  if not attendance_private.face_tries_left(u) then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
  perform pg_advisory_xact_lock(hashtextextended('face_gate:' || p_governorate, 0));
  -- محافظة جديدة بلا كلمة بعد: التعيين الأول لا يطلب قديمة.
  if exists (select from attendance_private.face_gate where governorate = p_governorate)
     and not attendance_private.face_password_ok(p_governorate, p_old) then
    insert into attendance_private.face_attempts(user_id) values (u);
    return jsonb_build_object('ok', false, 'reason', 'password');
  end if;
  if attendance_private.face_password_ok(p_governorate, p_new) then return jsonb_build_object('ok', false, 'reason', 'same'); end if;
  begin
    perform attendance_private.set_face_password(p_governorate, p_new, false, u);
  exception when sqlstate '22000' then return jsonb_build_object('ok', false, 'reason', 'weak');
  end;
  -- كلمة وُلّدت ولم تُفتح لم تعد صحيحة.
  update attendance_private.face_requests set code = null where governorate = p_governorate and code is not null;
  insert into public.activity_logs(user_id, action, target_table, details)
    values (u, 'face_password_changed', 'attendance_private.face_gate', jsonb_build_object('governorate', p_governorate));
  return jsonb_build_object('ok', true);
end $$;

-- نسيان القديمة: طلب المشرف العام يصل إلى المطور، وطلب المطور يصل إلى المشرفين العامين في المحافظة.
create or replace function public.face_password_forgot(p_governorate text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid(); mine text; other text; rid uuid; sent int;
begin
  perform public.core_require_aal2_if_enrolled();
  mine := attendance_private.face_role(p_governorate);
  if mine is null then raise exception 'للمطور والمشرف العام فقط' using errcode = '42501'; end if;
  other := case mine when 'developer' then 'general' else 'developer' end;
  perform pg_advisory_xact_lock(hashtextextended('face_gate:' || p_governorate, 0));
  if exists (select from attendance_private.face_requests where requester = u and governorate = p_governorate
             and issued_at is null and requested_at > clock_timestamp() - interval '5 minutes') then
    return jsonb_build_object('ok', false, 'reason', 'wait');
  end if;
  if not exists (select from public.profiles p where p.role = 'admin' and p.admin_role = other and p.is_retired is not true and p.id <> u
                 and (other = 'developer' or p.governorate = p_governorate)) then
    return jsonb_build_object('ok', false, 'reason', 'nobody');
  end if;
  update public.system_notifications set is_read = true where type = 'face_password' and not is_read
    and metadata->>'face_request' in (select id::text from attendance_private.face_requests where requester = u and governorate = p_governorate and issued_at is null);
  delete from attendance_private.face_requests where requester = u and governorate = p_governorate and issued_at is null;
  insert into attendance_private.face_requests(governorate, requester, requester_role) values (p_governorate, u, mine) returning id into rid;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, metadata)
    select p.id, u, 'face_password', 'طلب كلمة مرور تسجيل الوجه',
      (select full_name from public.profiles where id = u) || ' نسي كلمة مرور تسجيل الوجه لمحافظة '
        || case p_governorate when 'karbala' then 'كربلاء' when 'babil' then 'بابل' else p_governorate end
        || '. عند التوليد تتوقف الكلمة السابقة وتصل الجديدة إليه داخل التطبيق.',
      jsonb_build_object('face_request', rid, 'step', 'issue')
    from public.profiles p where p.role = 'admin' and p.admin_role = other and p.is_retired is not true and p.id <> u
      and (other = 'developer' or p.governorate = p_governorate);
  get diagnostics sent = row_count;
  -- الطلب يظهر أيضاً في بطاقة كلمة المرور عند الطرف الآخر، ولو حجبت قاعدة أخرى الإشعار.
  return jsonb_build_object('ok', true, 'sent', sent);
end $$;

create or replace function public.face_password_issue(p_request uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid(); r attendance_private.face_requests; v text;
  letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789@#$%&*';
begin
  perform public.core_require_aal2_if_enrolled();
  select * into r from attendance_private.face_requests where id = p_request;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  if r.requester = u or attendance_private.face_role(r.governorate) is not distinct from r.requester_role
     or attendance_private.face_role(r.governorate) is null then
    raise exception 'هذا الطلب ليس موجهاً إليك' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('face_gate:' || r.governorate, 0));
  select * into r from attendance_private.face_requests where id = p_request for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  if r.issued_at is not null then return jsonb_build_object('ok', false, 'reason', 'issued'); end if;
  if r.requested_at < clock_timestamp() - interval '1 day' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  if not exists (select from public.profiles p where p.id = r.requester and p.role = 'admin' and p.is_retired is not true
                 and p.admin_role = r.requester_role and (p.admin_role = 'developer' or p.governorate = r.governorate)) then
    return jsonb_build_object('ok', false, 'reason', 'gone');
  end if;
  loop
    select string_agg(substr(letters, 1 + (('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % length(letters))::int, 1), '')
      into v from generate_series(1, 10);
    exit when v collate "C" ~ '[A-Z]' and v collate "C" ~ '[a-z]' and v collate "C" ~ '[0-9]' and v ~ '[@#$%&*]';
  end loop;
  perform attendance_private.set_face_password(r.governorate, v, false, u);
  update attendance_private.face_requests set code = null where governorate = r.governorate and code is not null;
  update attendance_private.face_requests set issued_by = u, issued_at = clock_timestamp(), code = v where id = r.id;
  update public.system_notifications set is_read = true where type = 'face_password' and metadata->>'face_request' = r.id::text;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, metadata)
    values (r.requester, u, 'face_password', 'كلمة مرور تسجيل الوجه الجديدة',
      'ولّد ' || (select full_name from public.profiles where id = u) || ' كلمة مرور جديدة بطلبك، وهي السارية الآن. افتحها واحفظها، ولا يلزم تبديلها.',
      jsonb_build_object('face_request', r.id, 'step', 'open'));
  insert into public.activity_logs(user_id, action, target_table, details)
    values (u, 'face_password_issued', 'attendance_private.face_gate', jsonb_build_object('governorate', r.governorate, 'requester', r.requester));
  return jsonb_build_object('ok', true);
end $$;

-- يفتحها الطالب وحده. p_done يمحو النسخة المقروءة من الخادم بعد حفظها.
create or replace function public.face_password_open(p_request uuid, p_done boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare u uuid := auth.uid(); r attendance_private.face_requests;
begin
  perform public.core_require_aal2_if_enrolled();
  select * into r from attendance_private.face_requests where id = p_request and requester = u for update;
  if not found or attendance_private.face_role(r.governorate) is null then
    raise exception 'هذا الطلب ليس لك' using errcode = '42501';
  end if;
  if p_done or r.code is null or r.issued_at < clock_timestamp() - interval '1 day' then
    update attendance_private.face_requests set code = null where id = r.id;
    update public.system_notifications set is_read = true where recipient_id = u and type = 'face_password' and metadata->>'face_request' = r.id::text;
    return jsonb_build_object('ok', p_done, 'reason', 'gone');
  end if;
  return jsonb_build_object('ok', true, 'code', r.code, 'governorate', r.governorate);
end $$;

revoke all on function public.face_enroll(text, jsonb, text), public.face_password_status(), public.face_password_change(text, text, text),
  public.face_password_forgot(text), public.face_password_issue(uuid), public.face_password_open(uuid, boolean) from public, anon;
grant execute on function public.face_enroll(text, jsonb, text), public.face_password_status(), public.face_password_change(text, text, text),
  public.face_password_forgot(text), public.face_password_issue(uuid), public.face_password_open(uuid, boolean) to authenticated;
commit;
notify pgrst, 'reload schema';
