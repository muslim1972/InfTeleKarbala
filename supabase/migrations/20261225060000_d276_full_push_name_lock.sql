-- D276: Push بتفاصيل الطلب كاملة (BE-CORE-04)، وإغلاق تعديل الاسم الكامل (BE-CORE-04)
begin;
create or replace function public.leave_label(p_type text, p_subtype text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case p_type when 'regular' then 'إجازة اعتيادية' when 'sick' then 'إجازة مرضية' when 'time_off' then 'إجازة زمنية'
      when 'duty' then 'واجب رسمي' when 'dispatch' then 'إيفاد' when 'long_regular' then 'إجازة اعتيادية طويلة'
      when 'long_sick' then 'إجازة مرضية طويلة' when 'cumulative_time' then 'إجازة زمنيات متراكمة' else 'إجازة' end
    || case when p_type in ('time_off','duty') then coalesce(case p_subtype when 'shift_start' then ' (بداية الدوام)'
      when 'mid_shift' then ' (وسط الدوام)' when 'shift_end' then ' (نهاية الدوام)' end, '') else '' end
$$;

-- ملخص من سجل الطلب نفسه: من، ماذا، كم، من متى إلى متى. صاحب الطلب لا يُكتب له اسمه
create or replace function public.leave_brief(p_request text, p_reader uuid) returns text
language sql stable security definer set search_path = pg_catalog as $$
  select concat_ws('، ',
    case when l.user_id <> p_reader then p.full_name end,
    public.leave_label(l.leave_type, l.time_off_subtype),
    case when l.leave_type in ('time_off','duty') then
        case when coalesce(l.time_duration_minutes, 0) > 0 then 'المدة ' || l.time_duration_minutes || ' دقيقة' end
      when l.days_count > 0 then 'المدة ' || case when l.days_count = 1 then 'يوم واحد' when l.days_count = 2 then 'يومان' when l.days_count <= 10 then l.days_count || ' أيام' else l.days_count || ' يوماً' end end,
    case when l.end_date is null or l.end_date = l.start_date then 'يوم ' || l.start_date else 'من ' || l.start_date || ' إلى ' || l.end_date end,
    case when l.leave_start_time is not null and l.leave_end_time is not null then
      'الساعة ' || to_char(l.leave_start_time, 'HH24:MI') || ' إلى ' || to_char(l.leave_end_time, 'HH24:MI') end)
  from public.leave_requests l join public.profiles p on p.id = l.user_id where l.id::text = p_request
$$;

create or replace function public.push_on_leave() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare me uuid := auth.uid(); v text; what text;
begin
  if me is null then return null; end if;
  what := case when new.cancellation_status is distinct from old.cancellation_status or new.modification_type = 'canceled' then 'طلب إلغاء '
               when new.cut_status is distinct from old.cut_status or new.modification_type = 'cut' then 'طلب قطع ' else 'طلب ' end
          || public.leave_label(new.leave_type, new.time_off_subtype);
  v := case when new.status is distinct from old.status then new.status
            when new.cancellation_status is distinct from old.cancellation_status then new.cancellation_status
            when new.cut_status is distinct from old.cut_status then new.cut_status end;
  if v in ('approved','rejected') and me <> new.user_id then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    values ('leave', new.id || ':' || v || ':' || txid_current(), new.user_id, me, case v when 'approved' then 'تمت الموافقة على ' else 'رُفض ' end || what, public.leave_brief(new.id::text, new.user_id))
    on conflict do nothing;
  end if;
  if me <> new.user_id and ((new.cancellation_status = 'approved' and old.cancellation_status is distinct from 'approved')
      or (new.cut_status = 'approved' and old.cut_status is distinct from 'approved')) then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    select 'leave', new.id || ':hr:' || txid_current(), h.id, me, 'اعتُمد ' || what, public.leave_brief(new.id::text, h.id)
    from public.profiles h join public.profiles o on o.id = new.user_id
    where (h.role = 'admin' or h.admin_role = 'hr_supervisor') and h.governorate = o.governorate and h.id not in (me, new.user_id) and h.is_retired is not true
    on conflict do nothing;
  end if;
  if new.status = 'pending' and new.supervisor_id is distinct from old.supervisor_id and new.supervisor_id is not null and new.supervisor_id <> me then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    values ('leave', new.id || ':next:' || txid_current(), new.supervisor_id, me, what || ' بانتظار موافقتك', public.leave_brief(new.id::text, new.supervisor_id))
    on conflict do nothing;
  end if;
  return null;
exception when others then
  raise warning 'push_on_leave: %', sqlerrm; return null; -- الإشعار لا يعطل الطلب
end $$;

create or replace function public.push_flush(p_actor uuid, p_test boolean default false)
returns table (recipient_id uuid, kind text, title text, body text, path text, ref text)
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare me public.profiles; since timestamptz := now() - interval '2 minutes';
begin
  select * into me from public.profiles where id = p_actor;
  if me.id is null or not public.chat_is_staff(me.id) then return; end if;
  delete from public.push_log where actor_id = p_actor and created_at < now() - interval '2 days';
  if p_test then
    return query insert into public.push_log as l (kind, ref, recipient_id, actor_id, sent_at)
      values ('test', floor(extract(epoch from now()) / 15)::text, me.id, me.id, now()) on conflict do nothing
      returning l.recipient_id, l.kind, 'تجربة الإشعارات'::text, 'اختبار وصول الإشعار الفوري بنغمة النظام'::text, '/'::text, l.ref;
    return;
  end if;
  -- سقف لكل مستخدم في الدقيقة
  if (select count(distinct (l.kind, l.ref)) from public.push_log l where l.actor_id = p_actor and l.sent_at > now() - interval '1 minute') >= 60 then return; end if;
  return query
  with cand as (
    select case when m.text = '🚨 تنبيه عاجل 🚨' then 'buzz' else 'chat' end k, m.id || ':' || coalesce(m.buzz_count, 1) r, x::uuid rid,
      case when x::uuid = any(coalesce(m.mentions, '{}')) then '🔔 أشار إليك ' else '' end || coalesce(me.full_name, 'زميل') t,
      case when m.audio_url is not null then '🎤 رسالة صوتية' when m.image_url is not null then '📷 صورة' when m.file_url is not null then '📄 ملف جديد' else left(m.text, 200) end b,
      '/chat/' || c.id p, m.id::text grp
    from public.messages m join public.conversations c on c.id = m.conversation_id, jsonb_array_elements_text(c.participants) x
    where m.sender_id = p_actor and m.created_at > since and x <> p_actor::text
    union all
    select 'call', a.id::text, a.recipient_id, 'مكالمة واردة 📞', coalesce(me.full_name, 'زميل') || ' يتصل بك...', '/chat/' || a.conversation_id, a.id::text
    from public.hr_audio_calls a where a.sender_id = p_actor and a.status = 'calling' and a.created_at > now() - interval '45 seconds'
    union all
    -- البطاقة كاملة كما في التطبيق، يسبقها ملخص الطلب من سجله. المستثنى الوحيد كلمات المرور: لا تمر عبر خدمة خارجية
    select 'inbox', n.id::text, n.recipient_id, coalesce(nullif(left(n.title, 120), ''), 'تنبيه جديد'),
      case when n.type = 'forgot_password' or n.metadata ? 'temp_password' or n.content ~ 'كلمة (ال)?مرور|كلمة المرور|رمز التحقق'
        then 'لديك إشعار يخص حساباً. افتح التطبيق للاطلاع.'
        else left(concat_ws(E'\n', public.leave_brief(n.metadata ->> 'request_id', n.recipient_id), nullif(n.content, '')), 500) end,
      '/', coalesce(n.metadata ->> 'request_id', n.id::text)
    from public.system_notifications n where n.actor_id = p_actor and n.created_at > since and n.is_read is not true
    union all
    select l.kind, l.ref, l.recipient_id, l.title, l.body, '/requests', split_part(l.ref, ':', 1)
    from public.push_log l where l.kind = 'leave' and l.actor_id = p_actor and l.sent_at is null and l.created_at > since
      and not attendance_private.silent_employee(array[l.recipient_id], null)
  ), ok as (
    select c.* from cand c join public.profiles p on p.id = c.rid
    where p.role in ('admin','user') and p.is_retired is not true
      and (p.governorate is not distinct from me.governorate or me.admin_role in ('developer','general') or c.k in ('inbox','leave'))
  ), put as (
    insert into public.push_log as l (kind, ref, recipient_id, actor_id, sent_at)
    select o.k, o.r, o.rid, p_actor, now() from ok o
    on conflict (kind, ref, recipient_id) do update set sent_at = now() where l.sent_at is null
    returning l.kind, l.ref, l.recipient_id
  )
  -- الطلب الواحد إشعار واحد للشخص، ولو نشأ عنه بطاقة وقرار
  select distinct on (o.rid, o.grp) o.rid, o.k, o.t, o.b, o.p, o.r
  from ok o join put u on u.kind = o.k and u.ref = o.r and u.recipient_id = o.rid
  order by o.rid, o.grp, (o.k = 'leave') desc;
end $$;

-- الاسم الكامل: لا يعدّله أحد لنفسه مهما كانت صفته. تصحيح اسم موظف يبقى لإدارة الموظفين.
-- تعمل بصلاحية الكاتب، فلا تمس استيراد البيانات الذي تجريه دوال الخادم
create or replace function public.guard_full_name() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated','anon')
     and regexp_replace(btrim(coalesce(new.full_name, '')), '\s+', ' ', 'g') <> regexp_replace(btrim(coalesce(old.full_name, '')), '\s+', ' ', 'g')
     and (old.id = auth.uid() or coalesce(public.get_my_admin_role(), '') not in ('developer','general','director','it_supervisor','hr')) then
    raise exception 'الاسم الكامل لا يُعدَّل من الحساب. راجع إدارة الموظفين' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists aa_guard_full_name on public.profiles;
create trigger aa_guard_full_name before update on public.profiles for each row execute function public.guard_full_name();

revoke all on function public.leave_label(text,text), public.leave_brief(text,uuid), public.push_on_leave(), public.push_flush(uuid,boolean), public.guard_full_name() from public, anon, authenticated;
grant execute on function public.push_flush(uuid,boolean) to service_role;
commit;
