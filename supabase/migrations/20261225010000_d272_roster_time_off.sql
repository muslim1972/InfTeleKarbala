-- D272 / BE-LEV-02 — المرحلة الثانية: زمنيات المناوبين (معزولة ببادئة tof_roster_)
-- يعيد استعمال خط D271 (التوجيه للقسم وبديله، القرار، النصوص، السجل، الاستيضاح) ولا ينسخه.
-- 1) كتل المناوبة المتصلة عبر الأيام (مصدر حقيقة واحد للواجهة والخادم)
-- 2) سياق الواجهة بطلب واحد + التقديم
-- 3) بوابة التسليم: لا يُثبت خروج زمنية نهاية الدوام قبل بصمة البديل
-- 4) التقليص بالبصمة + التسوية عند الاعتماد + المحاكمة اللاحقة والاستيضاح
-- 5) إغلاق المسار القديم وتسوية الطلبات المعلقة
begin;
set local lock_timeout = '5s';

-- ── 1. هل الموظف مناوب؟ وساعات شفتات المناوبة ليوم ─────────────────────────
create or replace function public.tof_is_roster(p_uid uuid)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (
    select 1 from public.profiles p join public.work_schedules s on s.id = p.work_schedule_id
    where p.id = p_uid and (s.type = 'roster' or coalesce(s.name, '') ~ 'مناوب|خفر'));
$$;
revoke all on function public.tof_is_roster(uuid) from public, anon, authenticated;

-- الأمر المؤقت أولاً، ثم قوالب جداول العمل العامة (نفس مصدر roster_evaluate_day وتقرير البصمة)
create or replace function public.tof_roster_hours(p_date date, p_gov text)
returns table(ms time, me time, es time, ee time, ns time, ne time)
language sql stable security definer set search_path to 'pg_catalog' as $$
  with tpl as (
    select d.start_time::time as st, d.end_time::time as en, d.day_of_week as dow,
      case when coalesce(s.name, '') like '%خفر%' or coalesce(d.is_night, false) then 'n'
           when coalesce(s.name, '') like '%مسائي%' or coalesce(d.is_evening, false) then 'e'
           when coalesce(s.is_default, false) = false
            and (coalesce(s.name, '') like '%مناوب%' or coalesce(s.grace_period_minutes, 0) = 0) then 'm' end as k
    from public.work_schedules s join public.work_schedule_days d on d.schedule_id = s.id
    where s.type is distinct from 'roster' and s.type is distinct from 'special' and s.employee_id is null
      and coalesce(d.is_rest_day, false) = false and d.start_time is not null and d.end_time is not null
  ), one as (select distinct on (k) k, st, en from tpl where k is not null order by k, dow)
  select coalesce(e.morning_start + interval '30 minutes', m.st, time '08:30'),
         coalesce(e.morning_end - interval '30 minutes', m.en, time '14:30'),
         coalesce(e.evening_start, v.st, time '14:30'), coalesce(e.evening_end, v.en, time '20:00'),
         coalesce(e.night_start, n.st, time '20:00'), coalesce(e.night_end, n.en, time '08:00')
  from (select 1) x
  left join lateral public.get_effective_work_hours(p_date, p_gov) e on true
  left join one m on m.k = 'm' left join one v on v.k = 'e' left join one n on n.k = 'n';
$$;
revoke all on function public.tof_roster_hours(date, text) from public, anon, authenticated;

-- الكتلة = شفتات متتالية لا تفصلها أكثر من ساعة، ولو امتدت لأيام (خفر + صباحي الغد كتلة واحدة)
create or replace function public.tof_roster_blocks(p_uid uuid, p_date date)
returns table(block_key text, label text, start_at timestamp, end_at timestamp,
              can_start boolean, can_end boolean, scheduled boolean)
language sql stable security definer set search_path to 'pg_catalog' as $$
  with me as (
    select p.work_schedule_id as sid, coalesce(nullif(btrim(p.governorate), ''), 'karbala') as gov
    from public.profiles p where p.id = p_uid
  ), days as (
    select g::date as d, h.*, coalesce(w.is_morning, false) as m, coalesce(w.is_evening, false) as e,
           coalesce(w.is_night, false) as n
    from me
    cross join generate_series(p_date - 4, p_date + 4, interval '1 day') g
    cross join lateral public.tof_roster_hours(g::date, me.gov) h
    join public.work_schedules s on s.id = me.sid
    join public.work_schedule_days w on w.schedule_id = me.sid
     and w.day_of_week = extract(dow from g)::int and w.is_rest_day is not true
    where (s.valid_from is null or g::date >= s.valid_from) and (s.valid_until is null or g::date <= s.valid_until)
  ), shifts as (
    select d, 'صباحي'::text as nm, d + ms as st, d + me as en from days where m
    union all select d, 'مسائي', d + es, d + ee from days where e
    union all select d, 'خفر', d + ns, (d + 1) + ne from days where n
  ), marked as (
    select *, case when st - lag(en) over (order by st) <= interval '60 minutes' then 0 else 1 end as fresh from shifts
  ), grouped as (select *, sum(fresh) over (order by st) as grp from marked),
  blocks as (
    select min(st) as s, max(en) as e, max(d) as last_day, string_agg(nm, ' + ' order by st) as lbl
    from grouped group by grp
  ), touching as (
    select * from blocks b where b.last_day = p_date or p_date between b.s::date and b.e::date
  )
  select to_char(s, 'YYYYMMDDHH24MI'), lbl, s, e, s::date = p_date, last_day = p_date or e::date = p_date, true
  from touching
  union all
  -- لا مناوبة في هذا اليوم: تحذير فقط، والموظف يحدد الشفت الذي حضره فعلاً
  select 'free-' || f.k, f.nm, f.s, f.e, true, true, false
  from me cross join lateral public.tof_roster_hours(p_date, me.gov) h
  cross join lateral (values ('m', 'صباحي', p_date + h.ms, p_date + h.me), ('e', 'مسائي', p_date + h.es, p_date + h.ee),
                             ('n', 'خفر', p_date + h.ns, (p_date + 1) + h.ne)) f(k, nm, s, e)
  where not exists (select 1 from touching)
  order by 3;
$$;
revoke all on function public.tof_roster_blocks(uuid, date) from public, anon, authenticated;

-- ── 2. سياق الواجهة: طلب شبكة واحد لكل تاريخ ────────────────────────────────
create or replace function public.tof_roster_context(p_date date)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not public.tof_is_roster(v_uid) then return jsonb_build_object('is_roster', false); end if;
  select * into a from public.tof_my_approvers() limit 1;
  return jsonb_build_object(
    'is_roster', true, 'is_director', coalesce(a.is_director, false),
    'anchor_label', a.anchor_label, 'lead_id', a.lead_id, 'lead_name', a.lead_name, 'alternate_name', a.alternate_name,
    'blocks', coalesce((select jsonb_agg(to_jsonb(b) order by b.start_at) from public.tof_roster_blocks(v_uid, p_date) b), '[]'),
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'start_date', l.start_date, 'subtype', l.time_off_subtype, 'start_time', l.leave_start_time,
        'end_time', l.leave_end_time, 'minutes', l.time_duration_minutes, 'status', l.status,
        'substitute_status', l.substitute_status, 'substitute_name', s.full_name,
        'cancellation_status', l.cancellation_status) order by l.start_date, l.leave_start_time)
      from public.leave_requests l left join public.profiles s on s.id = l.substitute_id
      where l.user_id = v_uid and l.leave_type = 'time_off' and l.start_date between p_date and p_date + 1
        and l.status in ('pending', 'approved') and coalesce(l.cancellation_status, '') <> 'approved'), '[]'));
end $$;
revoke all on function public.tof_roster_context(date) from public, anon;
grant execute on function public.tof_roster_context(date) to authenticated;

create or replace function public.tof_roster_submit(
  p_date date, p_block_key text, p_subtype text, p_time time, p_substitute_id uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_uid uuid := auth.uid();
  v_me public.profiles%rowtype; v_sub public.profiles%rowtype;
  b record; a record;
  v_s timestamp; v_e timestamp; v_day date; v_mins int; v_used int; v_id uuid;
  v_label text; v_reason text;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into v_me from public.profiles where id = v_uid;
  if not found or coalesce(v_me.role, '') in ('kiosk', 'visitor') then
    raise exception 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' using errcode = '42501';
  end if;
  if public.tof_is_director(v_uid) then
    return jsonb_build_object('success', false, 'message', 'مدير المديرية معفى كلياً من تبعات البصمة والإجازات الزمنية.');
  end if;
  if not public.tof_is_roster(v_uid) then
    return jsonb_build_object('success', false, 'message', 'هذا النموذج خاص بالمناوبين');
  end if;
  if p_date is null or p_time is null or p_subtype is null or p_subtype not in ('shift_start', 'shift_end') then
    return jsonb_build_object('success', false, 'message', 'يرجى تحديد التاريخ والساعة ونوع الزمنية (بداية الدوام أو نهايته)');
  end if;
  if v_me.is_retired is true and (v_me.retirement_date is null or p_date >= v_me.retirement_date) then
    return jsonb_build_object('success', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة زمنية');
  end if;

  -- طلبان متزامنان لنفس الموظف لا يتجاوزان السقف معاً
  perform pg_advisory_xact_lock(hashtext('tof:' || v_uid::text));

  select * into b from public.tof_roster_blocks(v_uid, p_date) x where x.block_key = p_block_key;
  if not found then
    return jsonb_build_object('success', false, 'message', 'تغيّر جدول المناوبة لهذا اليوم. أعد اختيار التاريخ.');
  end if;

  if p_subtype = 'shift_start' then
    if not b.can_start then
      return jsonb_build_object('success', false, 'code', 'TOF_CONNECTED', 'message', format(
        'أنت لست في بداية مناوباتك المتصلة، فقد بدأت %s الساعة %s.', b.start_at::date, to_char(b.start_at, 'HH24:MI')));
    end if;
    v_s := b.start_at; v_e := v_s::date + p_time;
    if v_e <= v_s then v_e := v_e + interval '1 day'; end if;
  else
    if not b.can_end then
      return jsonb_build_object('success', false, 'code', 'TOF_CONNECTED', 'message', format(
        'أنت لست في نهاية مناوباتك المتصلة، فهي تستمر حتى %s الساعة %s.', b.end_at::date, to_char(b.end_at, 'HH24:MI')));
    end if;
    v_e := b.end_at; v_s := v_e::date + p_time;
    if v_s >= v_e then v_s := v_s - interval '1 day'; end if;
  end if;

  v_mins := floor(extract(epoch from (v_e - v_s)) / 60)::int;
  select coalesce(sum(l.time_duration_minutes), 0)::int into v_used from public.leave_requests l
   where l.user_id = v_uid and l.leave_type = 'time_off' and l.status in ('pending', 'approved')
     and coalesce(l.cancellation_status, '') <> 'approved'
     and l.start_date + l.leave_start_time >= b.start_at and l.start_date + l.leave_start_time < b.end_at;
  if v_mins < 1 or v_mins > 120 or v_mins + v_used > 120 then
    return jsonb_build_object('success', false, 'code', 'TOF_LIMIT', 'message', 'أعلى وقت مسموح به للزمنية هو ساعتان في المناوبة الواحدة.');
  end if;
  if v_s < b.start_at or v_e > b.end_at or v_s::date <> v_e::date then
    return jsonb_build_object('success', false, 'message', 'الوقت المطلوب خارج حدود المناوبة');
  end if;
  v_day := v_s::date;

  if exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.leave_type = 'time_off' and l.start_date = v_day
       and l.status in ('pending', 'approved') and coalesce(l.cancellation_status, '') <> 'approved'
       and l.leave_start_time < v_e::time and l.leave_end_time > v_s::time) then
    return jsonb_build_object('success', false, 'message', 'الفترة المطلوبة تتداخل مع إجازة زمنية مسجلة');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = v_uid
       and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch') and l.status in ('pending', 'approved')
       and coalesce(l.cancellation_status, '') <> 'approved' and v_day between l.start_date and coalesce(l.end_date, l.start_date)) then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة أو إيفاد يغطي هذا اليوم');
  end if;

  if p_substitute_id is null then
    return jsonb_build_object('success', false, 'message', 'يلزم تحديد موظف بديل حتى لا يبقى مقر العمل فارغاً');
  end if;
  select * into v_sub from public.profiles where id = p_substitute_id;
  if not found or v_sub.id = v_uid or coalesce(v_sub.role, '') in ('kiosk', 'visitor') or v_sub.is_retired is true
     or coalesce(v_sub.administrative_status, '') <> ''
     or coalesce(nullif(btrim(v_sub.governorate), ''), 'karbala') <> coalesce(nullif(btrim(v_me.governorate), ''), 'karbala') then
    return jsonb_build_object('success', false, 'message', 'الموظف البديل المحدد غير صالح. اختر موظفاً مباشراً من نفس المحافظة.');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = p_substitute_id and l.status = 'approved'
       and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch')
       and coalesce(l.cancellation_status, '') <> 'approved' and v_day between l.start_date and coalesce(l.end_date, l.start_date)) then
    return jsonb_build_object('success', false, 'message', 'الموظف البديل مجاز في هذا اليوم. اختر بديلاً آخر.');
  end if;

  select * into a from public.tof_resolve_approvers(v_uid) limit 1;
  if a.lead_id is null then
    return jsonb_build_object('success', false, 'message', 'لم يُحدد مدير القسم أو بديله في الهيكلية. راجع الإدارة.');
  end if;

  v_label := case p_subtype when 'shift_start' then 'بداية الدوام' else 'نهاية الدوام' end;
  v_reason := format('(نوع الزمنية: %s | مناوبة: %s%s | التاريخ: %s | من %s إلى %s | المدة: %s دقيقة | البديل: %s)',
    v_label, b.label, case when b.scheduled then '' else ' — خارج جدول المناوبة' end, v_day,
    to_char(v_s, 'HH24:MI'), to_char(v_e, 'HH24:MI'), v_mins, coalesce(v_sub.full_name, 'موظف'));
  if nullif(btrim(coalesce(p_reason, '')), '') is not null then v_reason := left(v_reason || ' — ' || btrim(p_reason), 1000); end if;

  insert into public.leave_requests (user_id, leave_type, start_date, end_date, days_count, reason, supervisor_id,
    approval_chain, tof_deputy_id, current_approval_step, time_duration_minutes, with_pay, supporting_image_urls,
    status, leave_status, time_off_subtype, with_request, leave_start_time, leave_end_time, substitute_id, substitute_status, created_at)
  values (v_uid, 'time_off', v_day, v_day, 1, v_reason, a.lead_id, array[a.lead_id], a.alternate_id, 1, v_mins, true, '{}',
    'pending', 'pending', p_subtype, true, v_s::time, v_e::time, p_substitute_id, 'pending', now())
  returning id into v_id;

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (p_substitute_id, v_uid, 'substitute_request', '📋 طلب تكليف كبديل لموظف مجاز',
    format('طلب منك الزميل (%s) أن تكون بديلاً عنه أثناء إجازته (%s) لتاريخ %s من %s إلى %s. يرجى الموافقة أو الاعتذار.',
      coalesce(v_me.full_name, 'موظف'), v_label, v_day, to_char(v_s, 'HH24:MI'), to_char(v_e, 'HH24:MI')),
    jsonb_build_object('request_id', v_id, 'leave_type', 'time_off', 'time_off_subtype', p_subtype, 'start_date', v_day,
      'end_date', v_day, 'requester_id', v_uid, 'requester_name', coalesce(v_me.full_name, 'موظف'),
      'is_substitute_action', true, 'tof_roster', true), now());

  return jsonb_build_object('success', true, 'request_id', v_id, 'minutes', v_mins, 'date', v_day,
    'message', format('أُرسل الطلب إلى البديل (%s). بعد موافقته يصل إلى مدير %s وبديله.', v_sub.full_name, coalesce(a.anchor_label, 'القسم')));
end $$;
revoke all on function public.tof_roster_submit(date, text, text, time, uuid, text) from public, anon;
grant execute on function public.tof_roster_submit(date, text, text, time, uuid, text) to authenticated;

-- طلب رفضه البديل: بيانات تعبئة النموذج من جديد (لصاحب الطلب فقط)
create or replace function public.tof_roster_retry_data(p_request uuid)
returns jsonb language sql stable security definer set search_path to 'pg_catalog' as $$
  select jsonb_build_object('date', l.start_date, 'subtype', l.time_off_subtype,
    'time', to_char(case l.time_off_subtype when 'shift_start' then l.leave_end_time else l.leave_start_time end, 'HH24:MI'))
  from public.leave_requests l
  where l.id = p_request and l.user_id = auth.uid() and l.leave_type = 'time_off' and l.substitute_status = 'rejected';
$$;
revoke all on function public.tof_roster_retry_data(uuid) from public, anon;
grant execute on function public.tof_roster_retry_data(uuid) to authenticated;

-- مستلمو الـ Push بعد رد البديل (كان المدير لا يصله تنبيه خارجي إطلاقاً)
create or replace function public.tof_substitute_push_targets(p_request uuid)
returns setof uuid language sql stable security definer set search_path to 'pg_catalog' as $$
  select x.id from public.leave_requests l
  cross join lateral (values (l.user_id, true), (l.supervisor_id, l.substitute_status = 'approved'),
                             (l.tof_deputy_id, l.substitute_status = 'approved')) x(id, ok)
  where l.id = p_request and l.substitute_id = auth.uid() and l.leave_type = 'time_off'
    and l.substitute_action_at >= now() - interval '5 minutes' and x.ok and x.id is not null and x.id <> auth.uid();
$$;
revoke all on function public.tof_substitute_push_targets(uuid) from public, anon;
grant execute on function public.tof_substitute_push_targets(uuid) to authenticated;

-- ── 3. بوابة التسليم: بصمة البديل قبل بصمة خروج صاحب الزمنية ─────────────────
create or replace function public.tof_real_punches(p_raw jsonb)
returns setof timestamptz language sql immutable set search_path to 'pg_catalog' as $$
  select (e->>'time')::timestamptz from jsonb_array_elements(case when jsonb_typeof(p_raw) = 'array' then p_raw else '[]' end) e
  where coalesce((e->>'is_virtual')::boolean, false) = false and coalesce(e->>'notes', '') not like '%افتراضي%' and e ? 'time';
$$;
revoke all on function public.tof_real_punches(jsonb) from public, anon, authenticated;

-- حاضر = بصم خلال الساعتين السابقتين للتسليم ولم تكن بصمته خروجاً، أو هو على رأس دوامه اليوم ولم يخرج
create or replace function public.tof_roster_substitute_present(p_sub uuid, p_start timestamptz, p_now timestamptz)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (
    select 1 from public.attendance_records r
    where r.employee_id = p_sub and r.created_at > p_now - interval '36 hours'
      and (exists (select 1 from public.tof_real_punches(r.raw_punches) t
                   where t between p_start - interval '2 hours' and p_now
                     and (r.check_out is null or r.check_out_is_virtual is true or t <> r.check_out))
        or (r.check_in is not null and (r.check_out is null or r.check_out_is_virtual is true)
            and (r.check_in at time zone 'Asia/Baghdad')::date = (p_now at time zone 'Asia/Baghdad')::date
            and r.check_in <= p_now)));
$$;
revoke all on function public.tof_roster_substitute_present(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- زمنية نهاية الدوام المعتمدة التي تقع هذه اللحظة ضمن نافذة خروجها (مع سماحية 5 دقائق)
create or replace function public.tof_roster_active_exit(p_uid uuid, p_at timestamptz)
returns table(request_id uuid, substitute_id uuid, substitute_name text, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path to 'pg_catalog' as $$
  select l.id, l.substitute_id, s.full_name::text,
         (l.start_date + l.leave_start_time) at time zone 'Asia/Baghdad', (l.start_date + l.leave_end_time) at time zone 'Asia/Baghdad'
  from public.leave_requests l left join public.profiles s on s.id = l.substitute_id
  where l.user_id = p_uid and l.leave_type = 'time_off' and l.time_off_subtype = 'shift_end' and l.status = 'approved'
    and coalesce(l.cancellation_status, '') <> 'approved' and l.substitute_id is not null
    and l.start_date = (p_at at time zone 'Asia/Baghdad')::date
    and p_at >= ((l.start_date + l.leave_start_time) at time zone 'Asia/Baghdad') - interval '5 minutes'
    and p_at < (l.start_date + l.leave_end_time) at time zone 'Asia/Baghdad'
  order by l.leave_start_time limit 1;
$$;
revoke all on function public.tof_roster_active_exit(uuid, timestamptz) from public, anon, authenticated;

-- إذن المغادرة: مدير القسم أو بديله يفك الحجز في الظرف الطارئ مع ذكر السبب
create table if not exists public.tof_exit_releases (
  request_id uuid primary key references public.leave_requests(id) on delete cascade,
  released_by uuid not null references public.profiles(id),
  reason text not null check (char_length(reason) between 3 and 256),
  created_at timestamptz not null default now()
);
alter table public.tof_exit_releases enable row level security;
revoke all on public.tof_exit_releases from public, anon, authenticated;

create or replace function public.tof_release_exit(p_request uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); l record; v_reason text := btrim(coalesce(p_reason, '')); v_name text;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform public.core_require_aal2_if_enrolled();
  select * into l from public.leave_requests where id = p_request and leave_type = 'time_off' and time_off_subtype = 'shift_end' for update;
  if not found or l.user_id = v_uid or (v_uid is distinct from l.supervisor_id and v_uid is distinct from l.tof_deputy_id) then
    return jsonb_build_object('success', false, 'message', 'السماح بالمغادرة لمدير القسم أو بديله فقط');
  end if;
  if char_length(v_reason) not between 3 and 256 then
    return jsonb_build_object('success', false, 'message', 'اكتب سبب السماح (3 إلى 256 حرفاً)');
  end if;
  if l.status <> 'approved' or coalesce(l.cancellation_status, '') = 'approved'
     or now() >= (l.start_date + l.leave_end_time) at time zone 'Asia/Baghdad' then
    return jsonb_build_object('success', false, 'message', 'لم يعد هذا الإذن مطلوباً: انتهت المناوبة أو أُلغيت الزمنية');
  end if;
  insert into public.tof_exit_releases(request_id, released_by, reason) values (p_request, v_uid, v_reason) on conflict do nothing;
  if not found then return jsonb_build_object('success', false, 'message', 'سبق السماح بالمغادرة لهذا الطلب'); end if;
  select full_name into v_name from public.profiles where id = v_uid;
  update public.system_notifications set is_read = true, title = 'للعلم فقط: سُمح بالمغادرة',
    content = format('سمح (%s) بالمغادرة قبل حضور البديل. السبب: %s', v_name, v_reason),
    metadata = metadata || jsonb_build_object('is_actionable', false, 'released_by', v_uid)
  where type = 'tof_exit_blocked' and metadata->>'request_id' = p_request::text;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (l.user_id, v_uid, 'tof_exit_released', 'سُمح لك بالمغادرة',
    format('سمح لك (%s) بالمغادرة قبل حضور بديلك. ثبّت بصمة الخروج الآن. السبب: %s', v_name, v_reason), false,
    jsonb_build_object('request_id', p_request), now());
  return jsonb_build_object('success', true, 'employee_id', l.user_id, 'message', 'سُمح للمناوب بالمغادرة وأُبلغ بذلك');
end $$;
revoke all on function public.tof_release_exit(uuid, text) from public, anon;
grant execute on function public.tof_release_exit(uuid, text) to authenticated;

-- فحص مسبق للواجهة: يمنع ويبلّغ الأطراف مرة واحدة لكل طلب
create or replace function public.tof_exit_gate(v_uid uuid)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $$
declare x record; v_name text; v_notify uuid[] := '{}';
begin
  if not public.tof_is_roster(v_uid) then return jsonb_build_object('blocked', false); end if;
  select * into x from public.tof_roster_active_exit(v_uid, now());
  if not found or exists (select 1 from public.tof_exit_releases e where e.request_id = x.request_id)
     or public.tof_roster_substitute_present(x.substitute_id, x.starts_at, now()) then
    return jsonb_build_object('blocked', false);
  end if;
  perform pg_advisory_xact_lock(hashtext('tofx:' || x.request_id::text));
  if not exists (select 1 from public.system_notifications n where n.type = 'tof_substitute_absent'
                 and n.recipient_id = v_uid and n.metadata->>'request_id' = x.request_id::text) then
    select full_name into v_name from public.profiles where id = v_uid;
    insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at) values
      (v_uid, x.substitute_id, 'tof_substitute_absent', 'بديلك لم يحضر بعد',
       format('لم يثبت بديلك (%s) حضوره. لا يحق لك مغادرة الموقع إلا بعد حضوره وتثبيت بصمته.', x.substitute_name), false,
       jsonb_build_object('request_id', x.request_id), now()),
      (x.substitute_id, v_uid, 'tof_substitute_absent', 'الموقع بانتظار حضورك',
       format('الزميل (%s) بانتظارك لتسلّم الموقع. ثبّت بصمة حضورك ليتمكن من المغادرة.', v_name), false,
       jsonb_build_object('request_id', x.request_id), now());
    insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    select m.id, v_uid, 'tof_exit_blocked', 'مناوب بانتظار بديله',
      format('(%s) لديه زمنية معتمدة ويريد المغادرة، وبديله (%s) لم يحضر. يمكنك السماح له عند الضرورة مع ذكر السبب.', v_name, x.substitute_name),
      false, jsonb_build_object('request_id', x.request_id, 'employee_id', v_uid, 'employee_name', v_name, 'is_actionable', true), now()
    from public.leave_requests l cross join lateral (select distinct i as id from unnest(array[l.supervisor_id, l.tof_deputy_id]) i) m
    where l.id = x.request_id and m.id is not null and m.id <> v_uid;
    select array_agg(distinct n.recipient_id) into v_notify from public.system_notifications n
     where n.type in ('tof_exit_blocked', 'tof_substitute_absent') and n.metadata->>'request_id' = x.request_id::text and n.recipient_id <> v_uid;
  end if;
  return jsonb_build_object('blocked', true, 'notify', to_jsonb(coalesce(v_notify, '{}')),
    'message', format('بديلك (%s) لم يثبت حضوره بعد. لا يحق لك مغادرة الموقع إلا بعد حضوره وتثبيت بصمته. أُبلغ مدير القسم وبديله.', x.substitute_name));
end $$;
revoke all on function public.tof_exit_gate(uuid) from public, anon, authenticated;

-- من هاتف الموظف: لنفسه فقط
create or replace function public.tof_roster_exit_check()
returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  return public.tof_exit_gate(auth.uid());
end $$;

-- من الكشك: بعد رفض البصمة، بجهاز مفعّل ولموظف من محافظة الجهاز نفسها
create or replace function public.tof_kiosk_exit_check(p_employee_id uuid, p_kiosk_code text)
returns jsonb language plpgsql security definer set search_path to 'pg_catalog' as $$
begin
  if not exists (select 1 from public.profiles k join public.kiosk_devices d
       on d.kiosk_user_id = k.id and d.is_active = true and d.activation_code = btrim(upper(p_kiosk_code))
     join public.profiles e on e.id = p_employee_id
       and coalesce(nullif(btrim(e.governorate), ''), 'karbala') = coalesce(nullif(btrim(d.governorate), ''), 'karbala')
     where k.id = auth.uid() and k.role = 'kiosk') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  return public.tof_exit_gate(p_employee_id) - 'notify';
end $$;
revoke all on function public.tof_kiosk_exit_check(uuid, text) from public, anon;
grant execute on function public.tof_kiosk_exit_check(uuid, text) to authenticated;
revoke all on function public.tof_roster_exit_check() from public, anon;
grant execute on function public.tof_roster_exit_check() to authenticated;

-- الإنفاذ الخادمي (الهاتف والكشك). تصحيحات الإدارة على سجل موظف آخر لا تُمنع.
create or replace function public.tof_roster_exit_guard()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_last timestamptz; v_prev timestamptz; x record;
begin
  if auth.uid() is null then return new; end if;
  select max(t) into v_last from public.tof_real_punches(new.raw_punches) t;
  if tg_op = 'UPDATE' then select max(t) into v_prev from public.tof_real_punches(old.raw_punches) t; end if;
  if v_last is null or v_last <= coalesce(v_prev, '-infinity') then return new; end if;
  select * into x from public.tof_roster_active_exit(new.employee_id, v_last);
  if not found then return new; end if;
  if auth.uid() <> new.employee_id and not exists (select 1 from public.profiles where id = auth.uid() and role = 'kiosk') then return new; end if;
  if not public.tof_is_roster(new.employee_id) then return new; end if;
  if not exists (select 1 from public.tof_exit_releases e where e.request_id = x.request_id)
     and not public.tof_roster_substitute_present(x.substitute_id, x.starts_at, v_last) then
    raise exception 'بديلك (%) لم يثبت حضوره بعد. لا يحق لك مغادرة الموقع إلا بعد حضوره وتثبيت بصمته.', x.substitute_name using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.tof_roster_exit_guard() from public, anon, authenticated;
drop trigger if exists aa_tof_roster_exit_guard on public.attendance_records;
create trigger aa_tof_roster_exit_guard before insert or update of raw_punches on public.attendance_records
  for each row execute function public.tof_roster_exit_guard();

-- ── 4. بعد البصمة: التقليص، وإبلاغ صاحب الزمنية بحضور البديل ─────────────────
create or replace function public.tof_roster_on_punch()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_last timestamptz; v_prev timestamptz; v_at timestamp; v_t time; l record; v_kind text; v_shrunk timestamptz;
  v_gov text; v_s time; v_e time; v_n int;
begin
  select max(t) into v_last from public.tof_real_punches(new.raw_punches) t;
  if tg_op = 'UPDATE' then select max(t) into v_prev from public.tof_real_punches(old.raw_punches) t; end if;
  if v_last is null or v_last <= coalesce(v_prev, '-infinity') then return new; end if;
  v_at := date_trunc('minute', v_last at time zone 'Asia/Baghdad'); v_t := v_at::time;

  -- أ) الباصم بديلٌ ينتظره زميل حُجزت بصمة خروجه
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  select r.user_id, new.employee_id, 'tof_substitute_arrived', 'حضر بديلك',
    'ثبّت بديلك حضوره. يمكنك الآن تثبيت بصمة الخروج.', false, jsonb_build_object('request_id', r.id), now()
  from public.leave_requests r
  where r.substitute_id = new.employee_id and r.leave_type = 'time_off' and r.time_off_subtype = 'shift_end'
    and r.status = 'approved' and r.start_date = v_at::date and v_t < r.leave_end_time
    and exists (select 1 from public.system_notifications n where n.recipient_id = r.user_id and n.type = 'tof_substitute_absent'
                and n.metadata->>'request_id' = r.id::text)
    and not exists (select 1 from public.system_notifications n where n.recipient_id = r.user_id and n.type = 'tof_substitute_arrived'
                and n.metadata->>'request_id' = r.id::text);

  -- ب) صاحب الزمنية المناوب: تقليص الطلب المعتمد أو المعلق إلى الوقت الفعلي
  for l in select * from public.leave_requests r
    where r.user_id = new.employee_id and r.leave_type = 'time_off' and r.start_date = v_at::date
      and r.time_off_subtype in ('shift_start', 'shift_end') and r.status in ('approved', 'pending')
      and coalesce(r.cancellation_status, '') <> 'approved' and r.leave_start_time is not null and r.leave_end_time is not null
    for update
  loop
    if not public.tof_is_roster(new.employee_id) then return new; end if;
    v_kind := null; v_s := l.leave_start_time; v_e := l.leave_end_time;
    if l.time_off_subtype = 'shift_start' then
      -- أول بصمة لهذه المناوبة فقط (بصمة تسليم خفر الأمس لا تُحسب حضوراً)
      if v_t < (v_s - interval '2 hours') or v_t >= v_e or (select count(*) from public.tof_real_punches(new.raw_punches) t
           where t >= ((l.start_date + v_s) at time zone 'Asia/Baghdad') - interval '2 hours'
             and t < v_last - interval '3 minutes') > 0 then continue; end if;
      if v_t <= v_s then v_kind := 'cancel_before_start'; else v_kind := 'shrink_end'; v_e := v_t; end if;
    else
      if v_t <= v_s or v_t >= v_e then continue; end if;
      select max(j.punch_time) into v_shrunk from public.tof_request_adjustments j
       where j.request_id = l.id and j.action_kind in ('shrink_start', 'shrink_end');
      if v_shrunk is null and not exists (select 1 from public.tof_real_punches(new.raw_punches) t
           where t >= ((l.start_date + v_s) at time zone 'Asia/Baghdad') - interval '5 minutes' and t < v_last - interval '3 minutes') then
        v_kind := 'shrink_start'; v_s := v_t;                       -- خرج متأخراً عن الموعد المطلوب
      elsif v_last > coalesce(v_shrunk, '-infinity') + interval '3 minutes' then
        v_kind := 'shrink_end'; v_e := v_t;                         -- عاد قبل نهاية الدوام
      else continue; end if;
    end if;

    perform set_config('app.trusted_leave_rpc', 'true', true);
    v_n := case when v_kind = 'cancel_before_start' then 0 else greatest(1, floor(extract(epoch from (v_e - v_s)) / 60)::int) end;
    if v_kind = 'cancel_before_start' then
      update public.leave_requests set status = 'canceled', time_duration_minutes = 0,
        cancellation_reason = 'تثبيت الحضور قبل بداية الإجازة الزمنية' where id = l.id;
      insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (new.employee_id, new.employee_id, 'tof_auto_adjusted', 'أُلغيت الإجازة الزمنية تلقائياً',
        format('سُجّل حضورك الساعة %s قبل بداية الزمنية (%s)، فأُلغي الطلب لعدم الحاجة.', to_char(v_t, 'HH24:MI'), to_char(l.leave_start_time, 'HH24:MI')),
        false, jsonb_build_object('request_id', l.id, 'record_date', l.start_date::text), now());
    else
      update public.leave_requests set leave_start_time = v_s, leave_end_time = v_e, time_duration_minutes = v_n where id = l.id;
    end if;
    select coalesce(nullif(btrim(governorate), ''), 'karbala') into v_gov from public.profiles where id = new.employee_id;
    insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype,
      old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
    values (l.id, new.employee_id, v_gov, new.id, v_kind, l.time_off_subtype, l.time_off_subtype, l.leave_start_time, v_s,
      l.leave_end_time, v_e, l.time_duration_minutes, v_n, v_last) on conflict do nothing;
  end loop;
  return new;
end $$;
revoke all on function public.tof_roster_on_punch() from public, anon, authenticated;
drop trigger if exists zz_tof_roster_on_punch on public.attendance_records;
create trigger zz_tof_roster_on_punch after insert or update of raw_punches on public.attendance_records
  for each row execute function public.tof_roster_on_punch();

-- ── 5. الاعتماد (ولو بأثر رجعي): تصحيح سجل البصمة والاستيضاح المرتبط ───────────
create or replace function public.tof_roster_reconcile(p_request uuid)
returns void language plpgsql security definer set search_path to 'pg_catalog' as $$
declare l record; r record; v_first time; v_last time; ok boolean; v_notes text;
begin
  select * into l from public.leave_requests where id = p_request and status = 'approved' and leave_type = 'time_off'
    and time_off_subtype in ('shift_start', 'shift_end') and leave_start_time is not null and leave_end_time is not null;
  if not found or not public.tof_is_roster(l.user_id) then return; end if;
  for r in select * from public.attendance_records a where a.employee_id = l.user_id
      and (coalesce(a.check_in, a.created_at) at time zone 'Asia/Baghdad')::date = l.start_date for update
  loop
    select min(x) filter (where x >= l.leave_start_time - interval '2 hours'), max(x) into v_first, v_last
    from (select (t at time zone 'Asia/Baghdad')::time as x from public.tof_real_punches(r.raw_punches) t
          where (t at time zone 'Asia/Baghdad')::date = l.start_date) q;
    ok := case l.time_off_subtype when 'shift_start' then v_first <= l.leave_end_time + interval '5 minutes'
                                  else v_last >= l.leave_start_time - interval '5 minutes' end;
    if ok is not true then continue; end if;
    v_notes := r.notes;
    if l.time_off_subtype = 'shift_start' then
      v_notes := regexp_replace(coalesce(v_notes, ''), 'تأخر في الحضور [(][^)]*[)]', 'حضور مثبت للشفت', 'g');
    end if;
    update public.attendance_records set notes = nullif(v_notes, ''),
      status = case when (l.time_off_subtype = 'shift_start' and status = 'late') or (l.time_off_subtype = 'shift_end' and status = 'early_leave')
                    then 'present' else status end
    where id = r.id and (notes is distinct from nullif(v_notes, '') or status in ('late', 'early_leave'));
    update public.attendance_inquiries set status = case when status = 'draft' then 'canceled' else status end,
      resolved_by_leave_id = coalesce(resolved_by_leave_id, l.id), resolved_by_leave_at = coalesce(resolved_by_leave_at, now())
    where employee_id = l.user_id and record_date = l.start_date and source_request_id is distinct from l.id
      and source in ('time_off_late_return', 'time_off_early_exit') and status <> 'canceled';
  end loop;
end $$;
revoke all on function public.tof_roster_reconcile(uuid) from public, anon, authenticated;

create or replace function public.tof_roster_on_approval()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
begin perform public.tof_roster_reconcile(new.id); return new; end $$;
revoke all on function public.tof_roster_on_approval() from public, anon, authenticated;
drop trigger if exists zz_tof_roster_approved on public.leave_requests;
create trigger zz_tof_roster_approved after update of status on public.leave_requests for each row
  when (new.status = 'approved' and old.status is distinct from 'approved' and new.leave_type = 'time_off')
  execute function public.tof_roster_on_approval();

-- ── 6. المحاكمة اللاحقة: عودة متأخرة أو خروج قبل الموعد بأكثر من 5 دقائق ← مسودة استيضاح ──
create or replace function public.tof_roster_evaluate()
returns int language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare l record; v_first time; v_last time; v_cnt int; v_done int := 0; v_now timestamp := now() at time zone 'Asia/Baghdad';
begin
  for l in select r.* from public.leave_requests r
    where r.leave_type = 'time_off' and r.status = 'approved' and coalesce(r.cancellation_status, '') <> 'approved'
      and r.time_off_subtype in ('shift_start', 'shift_end') and r.leave_start_time is not null and r.leave_end_time is not null
      and r.start_date >= v_now::date - 7 and r.start_date + r.leave_end_time < v_now - interval '2 hours'
      and public.tof_is_roster(r.user_id)
      and not exists (select 1 from public.attendance_inquiries i where i.source_request_id = r.id)
  loop
    select min(x) filter (where x >= l.leave_start_time - interval '2 hours'), max(x) filter (where x < l.leave_end_time + interval '2 hours'), count(*)
      into v_first, v_last, v_cnt
    from (select date_trunc('minute', t at time zone 'Asia/Baghdad')::time as x
          from public.attendance_records a cross join lateral public.tof_real_punches(a.raw_punches) t
          where a.employee_id = l.user_id and a.created_at >= (l.start_date - 1)::timestamp at time zone 'Asia/Baghdad'
            and a.created_at < (l.start_date + 2)::timestamp at time zone 'Asia/Baghdad'
            and (t at time zone 'Asia/Baghdad')::date = l.start_date) q;
    if l.time_off_subtype = 'shift_start' and v_first > l.leave_end_time + interval '5 minutes' then
      perform public.tof_create_inquiry_draft(l.user_id, l.start_date, 'time_off_late_return', l.id, l.leave_start_time, l.leave_end_time,
        v_first, floor(extract(epoch from (v_first - l.leave_end_time)) / 60)::int, 'العودة المتأخرة من الزمنية');
      v_done := v_done + 1;
    -- آخر بصمة قبل الموعد بأكثر من ساعتين تعني غياب بصمة الخروج لا خروجاً مبكراً
    elsif l.time_off_subtype = 'shift_end' and v_last < l.leave_start_time - interval '5 minutes'
      and v_last >= l.leave_start_time - interval '2 hours' then
      perform public.tof_create_inquiry_draft(l.user_id, l.start_date, 'time_off_early_exit', l.id, l.leave_start_time, l.leave_end_time,
        v_last, floor(extract(epoch from (l.leave_start_time - v_last)) / 60)::int, 'الخروج المبكر قبل موعد الإجازة الزمنية');
      v_done := v_done + 1;
    end if;
  end loop;
  return v_done;
end $$;
revoke all on function public.tof_roster_evaluate() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('tof_roster_evaluate_hourly', '37 * * * *', 'SELECT public.tof_roster_evaluate();');
  end if;
end $$;

-- ── 7. إغلاق المسار القديم للمناوبين (لا قاعدتان لنفس الطلب) ───────────────────
do $$
declare f text := pg_get_functiondef('public.lev_validate_time_off_policy(uuid,date,text,time,time,uuid)'::regprocedure); g text;
begin
  if position('D272' in f) = 0 then
    g := regexp_replace(f, '(IF p_leave_date IS NULL THEN)', E'IF public.tof_is_roster(p_uid) THEN -- D272\n        RETURN jsonb_build_object(''ok'', false, ''message'', ''زمنيات المناوبين انتقلت إلى نموذج جديد. حدّث الصفحة ثم أعد التقديم.'');\n    END IF;\n    \\1');
    if g = f then raise exception 'Unexpected leave validator'; end if;
    execute g;
  end if;
end $$;
-- رد البديل: يصرّح بوجهة الطلب الفعلية، ويتيح زر «اختيار بديل آخر» للزمنية
do $$
declare f text := pg_get_functiondef('public.respond_to_substitute_request(uuid,text,text)'::regprocedure); g text;
begin
  if position('tof_roster' in f) = 0 then
    g := replace(f, '''status'', ''rejected'', ''reason'', p_rejection_reason)', '''status'', ''rejected'', ''reason'', p_rejection_reason, ''tof_roster'', v_req.leave_type = ''time_off'')');
    if g = f then raise exception 'Unexpected substitute reply'; end if;
    g := replace(g, 'تلقائياً إلى مسؤولك المباشر للاعتماد.''', 'تلقائياً إلى '' || case when v_req.leave_type = ''time_off'' then ''مدير القسم'' else ''مسؤولك المباشر'' end || '' للاعتماد.''');
    execute g;
  end if;
end $$;
drop function if exists public.submit_time_leave_auto_converted(date, text, uuid, uuid[], integer, integer, text, uuid);

-- ── 8. تسوية الطلبات القائمة: المكتمل يُحوَّل لمدير القسم، وغير المطابق يُلغى ────
do $$
declare l record; a record; fit boolean; v_name text;
begin
  perform set_config('app.trusted_leave_rpc', 'true', true);
  for l in select r.* from public.leave_requests r where r.leave_type = 'time_off' and r.status = 'pending'
      and r.modification_type is distinct from 'canceled' and public.tof_is_roster(r.user_id) for update
  loop
    select * into a from public.tof_resolve_approvers(l.user_id) limit 1;
    fit := l.time_off_subtype in ('shift_start', 'shift_end') and l.leave_start_time < l.leave_end_time
      and l.time_duration_minutes between 1 and 120 and l.substitute_id is not null and l.substitute_status in ('pending', 'approved')
      and a.lead_id is not null and exists (select 1 from public.tof_roster_blocks(l.user_id, l.start_date) b
        where (l.time_off_subtype = 'shift_start' and b.can_start and b.start_at = l.start_date + l.leave_start_time)
           or (l.time_off_subtype = 'shift_end' and b.can_end and b.end_at = l.start_date + l.leave_end_time));
    if fit is not true then
      update public.leave_requests set status = 'canceled', cancellation_reason = 'D272: لا يطابق ضوابط زمنيات المناوبين' where id = l.id;
      update public.system_notifications set is_read = true where metadata->>'request_id' = l.id::text and not is_read;
      continue;
    end if;
    update public.system_notifications set is_read = true where type = 'leave_request' and metadata->>'request_id' = l.id::text and not is_read;
    update public.leave_requests set supervisor_id = a.lead_id, approval_chain = array[a.lead_id], tof_deputy_id = a.alternate_id,
      current_approval_step = 1 where id = l.id;
    if l.substitute_status = 'approved' then
      select full_name into v_name from public.profiles where id = l.user_id;
      insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (a.lead_id, l.user_id, 'leave_request', 'طلب إجازة زمنية معتمد من البديل',
        format('الموظف (%s) يطلب إجازة زمنية بتاريخ %s من %s إلى %s بعد موافقة بديله.', v_name, l.start_date,
          to_char(l.leave_start_time, 'HH24:MI'), to_char(l.leave_end_time, 'HH24:MI')), false,
        jsonb_build_object('request_id', l.id, 'leave_type', 'time_off', 'time_off_subtype', l.time_off_subtype,
          'with_request', l.with_request, 'employee_name', v_name), now());
    end if;
  end loop;
  perform public.tof_roster_reconcile(r.id) from public.leave_requests r
   where r.leave_type = 'time_off' and r.status = 'approved' and r.start_date >= current_date - 60 and public.tof_is_roster(r.user_id);
end $$;

notify pgrst, 'reload schema';
commit;
