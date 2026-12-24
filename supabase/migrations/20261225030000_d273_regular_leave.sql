-- D273 / BE-LEV-03 — الإجازة الاعتيادية 1–9 أيام: نواة معزولة ببادئة rlv_
-- العقد: bricks/LEV-03-regular-leave/BRICK.md
-- يعيد استعمال خط D271 (tof_resolve_approvers، process_leave_approval، آلة الحالة) ولا ينسخه.
begin;
set local lock_timeout = '5s';

-- ── 1. المخطط ────────────────────────────────────────────────────────────────
alter table public.leave_requests
  add column if not exists leave_shifts text[],
  add column if not exists returned_for_substitute boolean not null default false;
comment on column public.leave_requests.leave_shifts is 'D273: شفتات المناوب المشمولة (m/e/n) ليوم start_date. null = أيام كاملة';
alter table public.leave_requests drop constraint if exists leave_requests_shifts_check;
alter table public.leave_requests add constraint leave_requests_shifts_check check (leave_shifts is null
  or (leave_type = 'regular' and cardinality(leave_shifts) between 1 and 3 and leave_shifts <@ array['m', 'e', 'n']));

create table if not exists public.rlv_cuts (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.leave_requests(id) on delete cascade,
  user_id uuid not null, governorate text not null,
  old_days int not null, new_days int not null, old_end date, new_end date, old_shifts text[], new_shifts text[],
  refunded_paid int not null, refunded_unpaid int not null,
  punch_time timestamptz not null, created_at timestamptz not null default now()
);
create index if not exists rlv_cuts_request_idx on public.rlv_cuts(request_id);

create table if not exists public.rlv_documents (
  request_id uuid primary key references public.leave_requests(id) on delete cascade,
  governorate text not null,
  status text not null default 'pending_finance' check (status in ('pending_finance', 'pending_print', 'printed')),
  notified_at timestamptz,
  finance_by uuid references public.profiles(id), finance_at timestamptz,
  printed_by uuid references public.profiles(id), printed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists rlv_documents_open_idx on public.rlv_documents(status) where status <> 'printed';
create index if not exists rlv_leave_user_idx on public.leave_requests(user_id, start_date) where leave_type = 'regular';
alter table public.rlv_cuts enable row level security;
alter table public.rlv_documents enable row level security;
revoke all on public.rlv_cuts, public.rlv_documents from public, anon, authenticated;

-- ── 2. القواعد المشتركة ──────────────────────────────────────────────────────
create or replace function public.rlv_today() returns date language sql stable set search_path to 'pg_catalog' as
$$ select (now() at time zone 'Asia/Baghdad')::date $$;

create or replace function public.rlv_gov(p_uid uuid) returns text language sql stable security definer set search_path to 'pg_catalog' as
$$ select coalesce(nullif(btrim(governorate), ''), 'karbala') from public.profiles where id = p_uid $$;

-- سبب كون اليوم عطلة لغير المناوب (null = يوم دوام)
create or replace function public.rlv_off_reason(p_uid uuid, p_date date)
returns text language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare v_name text; v_special boolean; v_rest boolean; v_weekend text[];
begin
  select name into v_name from public.official_holidays where p_date between start_date and end_date limit 1;
  if v_name is not null then return 'عطلة رسمية (' || btrim(v_name) || ')'; end if;
  select (s.type = 'special' or coalesce(s.name, '') like '%دوام خاص%'), d.is_rest_day into v_special, v_rest
  from public.profiles p join public.work_schedules s on s.id = p.work_schedule_id
  left join public.work_schedule_days d on d.schedule_id = s.id and d.day_of_week = extract(dow from p_date)::int
  where p.id = p_uid limit 1;
  if v_rest is true then return 'يوم استراحة في جدول دوامك'; end if;
  if v_special is true and v_rest is false then return null; end if;
  select weekend_days into v_weekend from public.attendance_settings limit 1;
  if (array['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'])[extract(dow from p_date)::int + 1]
     = any(coalesce(v_weekend, array['Friday','Saturday'])) then
    return 'يوم ' || (array['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'])[extract(dow from p_date)::int + 1];
  end if;
  return null;
end $$;

-- حدود شفتات محددة ليوم (نفس مصدر ساعات الزمنيات وتقرير البصمة)
create or replace function public.rlv_windows(p_uid uuid, p_date date, p_shifts text[])
returns table(k text, label text, weight int, s timestamp, e timestamp)
language sql stable security definer set search_path to 'pg_catalog' as $$
  select f.k, f.label, f.weight, f.s, f.e
  from public.tof_roster_hours(p_date, public.rlv_gov(p_uid)) h
  cross join lateral (values ('m', 'صباحي', 1, p_date + h.ms, p_date + h.me), ('e', 'مسائي', 1, p_date + h.es, p_date + h.ee),
                             ('n', 'خفر', 2, p_date + h.ns, (p_date + 1) + h.ne)) f(k, label, weight, s, e)
  where f.k = any(p_shifts) order by f.s
$$;

-- شفتات المناوب المجدولة ليوم
create or replace function public.rlv_scheduled(p_uid uuid, p_date date)
returns text[] language sql stable security definer set search_path to 'pg_catalog' as $$
  select coalesce((select array_remove(array[case when w.is_morning then 'm' end, case when w.is_evening then 'e' end, case when w.is_night then 'n' end], null)
    from public.profiles p join public.work_schedules s on s.id = p.work_schedule_id
    join public.work_schedule_days w on w.schedule_id = s.id and w.day_of_week = extract(dow from p_date)::int and w.is_rest_day is not true
    where p.id = p_uid and (s.valid_from is null or p_date >= s.valid_from) and (s.valid_until is null or p_date <= s.valid_until)
      and not exists (select 1 from public.employee_weekly_exemptions x where x.employee_id = p_uid
                      and x.day_of_week = extract(dow from p_date)::int and (x.valid_until is null or x.valid_until >= p_date))
    limit 1), '{}')
$$;

-- هل شفت هذا اليوم مشمول بإجازة اعتيادية معتمدة؟ (يستعمله roster_evaluate_day)
create or replace function public.rlv_shift_covered(p_uid uuid, p_date date, p_k text)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (select 1 from public.leave_requests l where l.user_id = p_uid and l.leave_type = 'regular' and l.status = 'approved'
    and l.start_date = p_date and p_k = any(l.leave_shifts))
$$;

-- هل تمس الإجازة هذه الفترة؟ (واعية بالشفت؛ وما عداها أيام كاملة)
create or replace function public.rlv_touches(l public.leave_requests, p_s timestamp, p_e timestamp)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select case when l.leave_shifts is null
    then p_s < coalesce(l.end_date, l.start_date) + 1 and p_e > l.start_date::timestamp
    else exists (select 1 from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w where w.s < p_e and w.e > p_s) end
$$;

create or replace function public.rlv_period(l public.leave_requests)
returns text language sql stable security definer set search_path to 'pg_catalog' as $$
  select case when l.leave_shifts is not null then format('يوم %s (%s)، وتُحسب %s', l.start_date,
      (select string_agg(w.label, ' + ' order by w.s) from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w), d)
    when l.days_count = 1 then format('ليوم %s', l.start_date)
    else format('لمدة %s من %s إلى %s', d, l.start_date, l.end_date) end
  from (select case l.days_count when 1 then 'يوماً واحداً' when 2 then 'يومين' else l.days_count || ' أيام' end) x(d)
$$;

create or replace function public.rlv_end_at(l public.leave_requests)
returns timestamp language sql stable security definer set search_path to 'pg_catalog' as $$
  select case when l.leave_shifts is null then coalesce(l.end_date, l.start_date) + time '00:00' + interval '1 day'
    else (select max(w.e) from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w) end
$$;

-- هل هذه البصمة حضورٌ داخل الإجازة؟ تعيد 'd' لغير المناوب أو رمز الشفت
create or replace function public.rlv_hit(l public.leave_requests, p_at timestamptz)
returns text language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare t timestamp := p_at at time zone 'Asia/Baghdad'; w record; v_from timestamp; v_to timestamp; v_before boolean; v_after boolean; v_sched text[];
begin
  if l.leave_shifts is null then
    if public.tof_is_roster(l.user_id) then return null; end if; -- طلبات المناوبين القديمة بلا شفت محدد: لا قطع آلياً
    return case when t::date between l.start_date and coalesce(l.end_date, l.start_date) then 'd' end;
  end if;
  if t < l.start_date::timestamp or t >= l.start_date + 2 then return null; end if;
  v_sched := public.rlv_scheduled(l.user_id, l.start_date);
  for w in select * from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) loop
    v_from := w.s - interval '2 hours'; v_to := w.e;
    if (case w.k when 'e' then 'm' when 'n' then 'e' end) = any(l.leave_shifts) then v_from := w.s;
    else
      v_before := case w.k
        when 'e' then 'm' = any(v_sched) and not public.rlv_shift_covered(l.user_id, l.start_date, 'm')
        when 'n' then 'e' = any(v_sched) and not public.rlv_shift_covered(l.user_id, l.start_date, 'e')
        else 'n' = any(public.rlv_scheduled(l.user_id, l.start_date - 1)) and not public.rlv_shift_covered(l.user_id, l.start_date - 1, 'n') end;
      if v_before then v_from := w.s + interval '60 minutes'; end if;      -- بصمة خروجه من الشفت السابق
    end if;
    if (case w.k when 'm' then 'e' when 'e' then 'n' end) = any(l.leave_shifts) then v_to := w.e;
    else
      v_after := case w.k
        when 'm' then 'e' = any(v_sched) and not public.rlv_shift_covered(l.user_id, l.start_date, 'e')
        when 'e' then 'n' = any(v_sched) and not public.rlv_shift_covered(l.user_id, l.start_date, 'n')
        else 'm' = any(public.rlv_scheduled(l.user_id, l.start_date + 1)) and not public.rlv_shift_covered(l.user_id, l.start_date + 1, 'm') end;
      if v_after then v_to := w.e - interval '2 hours'; end if;            -- بصمة حضوره للشفت التالي
    end if;
    if t >= v_from and t < v_to then return w.k; end if;
  end loop;
  return null;
end $$;

create or replace function public.rlv_first_punch(l public.leave_requests)
returns table(at timestamptz, hit text) language sql stable security definer set search_path to 'pg_catalog' as $$
  select t, h from public.attendance_records a cross join lateral public.tof_real_punches(a.raw_punches) t
  cross join lateral public.rlv_hit(l, t) h
  where a.employee_id = l.user_id and h is not null
    and a.created_at >= ((l.start_date - 1)::timestamp at time zone 'Asia/Baghdad')
    and a.created_at < ((coalesce(l.end_date, l.start_date) + 2)::timestamp at time zone 'Asia/Baghdad')
  order by t limit 1
$$;

-- ما يبقى من الإجازة إن كانت هذه البصمة مباشرة
create or replace function public.rlv_remainder(l public.leave_requests, p_at timestamptz, p_hit text, out days int, out last_day date, out shifts text[])
language plpgsql stable security definer set search_path to 'pg_catalog' as $$
begin
  if p_hit = 'd' then
    last_day := (p_at at time zone 'Asia/Baghdad')::date - 1;
    -- عطلة ملاصقة للمباشرة ليست من الإجازة (نهاية الإجازة يوم دوام)
    while last_day >= l.start_date and public.rlv_off_reason(l.user_id, last_day) is not null loop last_day := last_day - 1; end loop;
    days := greatest(0, last_day - l.start_date + 1);
  else
    last_day := l.start_date;
    select coalesce(sum(w.weight), 0)::int, array_agg(w.k order by w.s) into days, shifts
    from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w
    where w.s < (select x.s from public.rlv_windows(l.user_id, l.start_date, array[p_hit]) x);
  end if;
end $$;

-- ── 3. القطع التلقائي ────────────────────────────────────────────────────────
create or replace function public.rlv_apply_cut(p_request uuid)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare l public.leave_requests; p record; r record; v_old_unpaid int; v_new_unpaid int; v_paid int; v_unpaid int; v_bal int; v_name text; v_text text;
begin
  select * into l from public.leave_requests where id = p_request for update;
  if not found or l.leave_type <> 'regular' or l.status <> 'approved' or coalesce(l.is_mandatory, false) then return false; end if;
  if exists (select 1 from public.rlv_documents d where d.request_id = l.id and d.status = 'printed') then return false; end if;
  select * into p from public.rlv_first_punch(l);
  if p.at is null then return false; end if;
  select * into r from public.rlv_remainder(l, p.at, p.hit);
  if r.days >= l.days_count then return false; end if;

  v_old_unpaid := coalesce(l.unpaid_days, 0);
  v_new_unpaid := case when l.with_pay is false then r.days else greatest(0, r.days - (l.days_count - v_old_unpaid)) end;
  v_paid := (l.days_count - v_old_unpaid) - (r.days - v_new_unpaid);
  v_unpaid := v_old_unpaid - v_new_unpaid;
  perform set_config('app.trusted_leave_rpc', 'true', true);

  if l.is_deducted then
    select remaining_leaves_balance into v_bal from public.financial_records where user_id = l.user_id for update;
    update public.financial_records set remaining_leaves_balance = coalesce(remaining_leaves_balance, 0) + v_paid,
      unpaid_leaves_total = greatest(0, coalesce(unpaid_leaves_total, 0) - v_unpaid), last_modified_at = now() where user_id = l.user_id;
    if r.days = 0 then
      delete from public.leaves_details where user_id = l.user_id and start_date = l.start_date and duration = l.days_count;
    else
      update public.leaves_details set end_date = r.last_day, duration = r.days
       where user_id = l.user_id and start_date = l.start_date and duration = l.days_count;
    end if;
    insert into public.leave_history(leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
    values (l.id, 'auto_cut', v_bal, coalesce(v_bal, 0) + v_paid, l.user_id, now());
  end if;

  if r.days = 0 then
    update public.leave_requests set status = 'canceled', leave_status = 'canceled', is_deducted = false, is_read_by_employee = true,
      cancellation_reason = 'مباشرة الدوام في بداية الإجازة' where id = l.id;
    delete from public.rlv_documents where request_id = l.id;
  else
    update public.leave_requests set days_count = r.days, end_date = r.last_day, leave_shifts = r.shifts, unpaid_days = v_new_unpaid where id = l.id;
  end if;
  insert into public.rlv_cuts(request_id, user_id, governorate, old_days, new_days, old_end, new_end, old_shifts, new_shifts, refunded_paid, refunded_unpaid, punch_time)
  values (l.id, l.user_id, public.rlv_gov(l.user_id), l.days_count, r.days, l.end_date, case when r.days > 0 then r.last_day end, l.leave_shifts, r.shifts, v_paid, v_unpaid, p.at);

  select full_name into v_name from public.profiles where id = l.user_id;
  v_text := case when r.days = 0 then 'أُلغيت الإجازة كاملة' else format('صارت %s بدل %s، وآخر أيامها %s', r.days, l.days_count, r.last_day) end
    || case when v_paid > 0 then format('. أُعيد إلى الرصيد: %s', v_paid) else '' end;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  select x.id, l.user_id, 'rlv_auto_cut', case when x.id = l.user_id then 'قُلّصت إجازتك لمباشرتك الدوام' else 'للعلم: موظف باشر قبل نهاية إجازته' end,
    case when x.id = l.user_id then '' else format('الموظف (%s): ', v_name) end
      || format('سُجّل الحضور في %s. %s.', to_char(p.at at time zone 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI'), v_text),
    false, jsonb_build_object('request_id', l.id, 'leave_type', 'regular', 'old_days', l.days_count, 'new_days', r.days), now()
  from (select distinct i as id from unnest(array[l.user_id, l.supervisor_id, l.tof_deputy_id]) i where i is not null) x;
  return true;
end $$;

-- البصمة لا تفشل أبداً بسبب القطع؛ والمهمة الدورية تعيد المحاولة
create or replace function public.rlv_on_punch()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_last timestamptz; v_prev timestamptz; v_day date; r record;
begin
  select max(t) into v_last from public.tof_real_punches(new.raw_punches) t;
  if tg_op = 'UPDATE' then select max(t) into v_prev from public.tof_real_punches(old.raw_punches) t; end if;
  if v_last is null or v_last <= coalesce(v_prev, '-infinity') then return new; end if;
  v_day := (v_last at time zone 'Asia/Baghdad')::date;
  for r in select id from public.leave_requests where user_id = new.employee_id and leave_type = 'regular' and status = 'approved'
             and start_date <= v_day and coalesce(end_date, start_date) >= v_day - 1
  loop
    begin perform public.rlv_apply_cut(r.id);
    exception when others then raise warning 'rlv_on_punch % : %', r.id, sqlerrm; end;
  end loop;
  return new;
end $$;
drop trigger if exists zz_rlv_on_punch on public.attendance_records;
create trigger zz_rlv_on_punch after insert or update of raw_punches on public.attendance_records
  for each row execute function public.rlv_on_punch();

-- تنبيه قبل البصمة: لصاحبها من هاتفه، أو لكشك من محافظته
create or replace function public.rlv_punch_preview(p_employee uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare l public.leave_requests; v_hit text; r record; v_day date := public.rlv_today();
begin
  if auth.uid() is null or (auth.uid() <> p_employee and not exists (select 1 from public.profiles k where k.id = auth.uid() and k.role = 'kiosk'
       and public.rlv_gov(k.id) = public.rlv_gov(p_employee))) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  for l in select * from public.leave_requests x where x.user_id = p_employee and x.leave_type = 'regular' and x.status = 'approved'
      and coalesce(x.is_mandatory, false) = false and x.start_date <= v_day and coalesce(x.end_date, x.start_date) >= v_day - 1
  loop
    v_hit := public.rlv_hit(l, now());
    if v_hit is null then continue; end if;
    select * into r from public.rlv_remainder(l, now(), v_hit);
    return jsonb_build_object('cut', true, 'request_id', l.id, 'message', case when r.days = 0
      then 'أنت في إجازة اعتيادية. تثبيت البصمة الآن يعني مباشرتك الدوام، فتُلغى الإجازة كلها ويُعاد رصيدها.'
      else format('أنت في إجازة اعتيادية. تثبيت البصمة الآن يعني مباشرتك الدوام، فتصير الإجازة %s بدل %s ويُعاد الفرق إلى رصيدك.', r.days, l.days_count) end);
  end loop;
  return jsonb_build_object('cut', false);
end $$;

-- ── 4. التقديم ───────────────────────────────────────────────────────────────
-- أول تاريخ يُقبل: بداية الشهر الحالي. الطلب المُعاد يُقاس على شهر تقديمه الأصلي خلال 7 أيام.
create or replace function public.rlv_min_date(p_uid uuid default null, p_source uuid default null)
returns date language sql stable security definer set search_path to 'pg_catalog' as $$
  select date_trunc('month', least(public.rlv_today(), (select (l.created_at at time zone 'Asia/Baghdad')::date from public.leave_requests l
    where l.id = p_source and l.user_id = p_uid and l.status = 'rejected' and l.created_at > now() - interval '7 days'
      and (l.returned_for_substitute or l.substitute_status = 'rejected'))))::date
$$;

create or replace function public.rlv_context(p_date date, p_source uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_roster boolean;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into a from public.tof_my_approvers() limit 1;
  v_roster := public.tof_is_roster(v_uid);
  return jsonb_build_object('is_roster', v_roster, 'is_director', coalesce(a.is_director, false), 'has_approver', coalesce(a.is_director, false) or a.lead_id is not null,
    'anchor_label', a.anchor_label, 'lead_name', a.lead_name, 'alternate_name', a.alternate_name, 'min_date', public.rlv_min_date(v_uid, p_source),
    'off_reason', case when not v_roster then public.rlv_off_reason(v_uid, p_date) end,
    'shifts', case when v_roster then coalesce((select jsonb_agg(jsonb_build_object('k', w.k, 'label', w.label, 'days', w.weight,
        'from', to_char(w.s, 'HH24:MI'), 'to', to_char(w.e, 'HH24:MI'), 'next_day', w.e::date > p_date,
        'taken', exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.status in ('pending', 'approved')
          and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch') and p_date between l.start_date and coalesce(l.end_date, l.start_date)
          and l.id is distinct from p_source and (l.leave_shifts is null or w.k = any(l.leave_shifts)))) order by w.s)
      from public.rlv_windows(v_uid, p_date, public.rlv_scheduled(v_uid, p_date)) w), '[]') else '[]'::jsonb end);
end $$;

create or replace function public.rlv_submit(p_date date, p_days int default null, p_shifts text[] default null, p_with_pay boolean default true,
  p_substitute uuid default null, p_reason text default null, p_images text[] default '{}', p_source uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_uid uuid := auth.uid(); v_today date := public.rlv_today();
  me public.profiles%rowtype; sub public.profiles%rowtype; src public.leave_requests; n public.leave_requests; x record; a record;
  v_off text; v_scheduled text[]; v_s timestamp; v_e timestamp; v_director boolean; v_name text;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into me from public.profiles where id = v_uid;
  if not found or coalesce(me.role, '') in ('kiosk', 'visitor') then
    raise exception 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' using errcode = '42501';
  end if;
  if p_date is null or p_date > v_today + 365 then return jsonb_build_object('success', false, 'message', 'يرجى تحديد تاريخ صحيح للإجازة'); end if;
  if me.is_retired is true and (me.retirement_date is null or p_date >= me.retirement_date) then
    return jsonb_build_object('success', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة');
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then return jsonb_build_object('success', false, 'message', 'يرجى كتابة سبب الإجازة'); end if;
  if coalesce(cardinality(p_images), 0) > 3 or exists (select 1 from unnest(p_images) i where i is null or char_length(i) > 600 or i !~ '^(https?://|[A-Za-z0-9_])' or i ~* '^(javascript|data):') then
    return jsonb_build_object('success', false, 'message', 'المرفقات غير صالحة (ثلاث صور كحد أقصى)');
  end if;

  perform pg_advisory_xact_lock(hashtext('rlv:' || v_uid::text));   -- طلبان متزامنان لا يتداخلان
  if p_source is not null then
    select * into src from public.leave_requests where id = p_source and user_id = v_uid and leave_type = 'regular' and coalesce(is_mandatory, false) = false for update;
    if not found or src.status not in ('pending', 'rejected') or (src.status = 'pending' and src.modification_type = 'canceled') then
      return jsonb_build_object('success', false, 'message', 'لم يعد الطلب الأصلي قابلاً للتعديل. حدّث الصفحة.');
    end if;
  end if;
  if p_date < public.rlv_min_date(v_uid, p_source) then
    return jsonb_build_object('success', false, 'code', 'RLV_MONTH', 'message', 'يُقبل الطلب بأثر رجعي ضمن الشهر الحالي فقط');
  end if;

  n.user_id := v_uid; n.start_date := p_date; n.leave_type := 'regular';
  if public.tof_is_roster(v_uid) then
    v_scheduled := public.rlv_scheduled(v_uid, p_date);
    if cardinality(v_scheduled) = 0 then return jsonb_build_object('success', false, 'message', 'لا مناوبة لك في هذا اليوم، فلا حاجة لإجازة'); end if;
    if coalesce(cardinality(p_shifts), 0) = 0 or not p_shifts <@ v_scheduled then
      return jsonb_build_object('success', false, 'message', 'اختر الشفت المطلوب من شفتات هذا اليوم');
    end if;
    select sum(w.weight)::int, array_agg(w.k order by w.s) into n.days_count, n.leave_shifts from public.rlv_windows(v_uid, p_date, p_shifts) w;
    n.end_date := p_date;
  else
    if coalesce(p_days, 0) not between 1 and 9 then return jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية من 1 إلى 9 أيام'); end if;
    n.days_count := p_days; n.end_date := p_date + p_days - 1;
    v_off := public.rlv_off_reason(v_uid, p_date);
    if v_off is not null then return jsonb_build_object('success', false, 'message', 'لا تبدأ الإجازة بـ' || v_off); end if;
    v_off := public.rlv_off_reason(v_uid, n.end_date);
    if v_off is not null then
      return jsonb_build_object('success', false, 'message', format('لا تنتهي الإجازة بـ%s (%s). يجوز أن تقع العطلة في وسطها؛ عدّل عدد الأيام.', v_off, n.end_date));
    end if;
  end if;

  if exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.leave_type = 'long_regular' and l.end_date is null
       and l.status in ('pending', 'approved') and coalesce(l.cancellation_status, '') <> 'approved') then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة طويلة قائمة. أتممها أو ألغِها قبل تقديم طلب جديد.');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.status in ('pending', 'approved') and l.id is distinct from p_source
       and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch', 'duty') and coalesce(l.cancellation_status, '') <> 'approved'
       and l.start_date <= n.end_date and coalesce(l.end_date, l.start_date) >= p_date
       and (l.leave_shifts is null or n.leave_shifts is null or l.leave_shifts && n.leave_shifts)) then
    return jsonb_build_object('success', false, 'message', 'لديك طلب آخر (إجازة أو واجب أو إيفاد) يتداخل مع هذه الفترة');
  end if;
  if exists (select 1 from public.leave_requests l where l.user_id = v_uid and l.leave_type = 'time_off' and l.status in ('pending', 'approved')
       and coalesce(l.cancellation_status, '') <> 'approved' and l.start_date between p_date and n.end_date + 1
       and public.rlv_touches(n, l.start_date + coalesce(l.leave_start_time, time '00:00'), l.start_date + coalesce(l.leave_end_time, time '23:59'))) then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة زمنية ضمن هذه الفترة');
  end if;
  select * into x from public.rlv_first_punch(n);
  if x.at is not null then
    return jsonb_build_object('success', false, 'code', 'RLV_ATTENDED', 'message',
      format('سُجّل حضورك في %s، ولا تُحسب إجازة على يوم حضور', to_char(x.at at time zone 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI')));
  end if;

  v_s := p_date; v_e := n.end_date + 1;
  if n.leave_shifts is not null then select min(w.s), max(w.e) into v_s, v_e from public.rlv_windows(v_uid, p_date, n.leave_shifts) w; end if;
  if p_substitute is not null then
    select * into sub from public.profiles where id = p_substitute;
    if not found or sub.id = v_uid or coalesce(sub.role, '') in ('kiosk', 'visitor') or sub.is_retired is true or coalesce(sub.administrative_status, '') <> ''
       or public.rlv_gov(sub.id) <> public.rlv_gov(v_uid) then
      return jsonb_build_object('success', false, 'message', 'الموظف البديل المحدد غير صالح. اختر موظفاً مباشراً من نفس المحافظة.');
    end if;
    if exists (select 1 from public.leave_requests l where l.user_id = p_substitute and l.status = 'approved' and coalesce(l.cancellation_status, '') <> 'approved'
         and l.leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch') and public.rlv_touches(l, v_s, v_e)) then
      return jsonb_build_object('success', false, 'message', 'الموظف البديل مجاز في هذه الفترة. اختر بديلاً آخر.');
    end if;
  end if;

  v_director := public.tof_is_director(v_uid);
  if v_director then select v_uid as lead_id, null::uuid as alternate_id, 'مدير المديرية'::text as anchor_label into a;
  else select r.lead_id, r.alternate_id, r.anchor_label into a from public.tof_resolve_approvers(v_uid) r limit 1; end if;
  if a.lead_id is null then return jsonb_build_object('success', false, 'message', 'لم يُحدد مدير القسم أو بديله في الهيكلية. راجع الإدارة.'); end if;

  perform set_config('app.trusted_leave_rpc', 'true', true);
  if src.status = 'pending' then
    update public.leave_requests set status = 'canceled', leave_status = 'canceled', cancellation_reason = 'استُبدل بطلب معدّل', is_read_by_employee = true where id = src.id;
    update public.system_notifications set is_read = true where metadata->>'request_id' = src.id::text and not is_read;
  end if;

  insert into public.leave_requests(user_id, leave_type, start_date, end_date, days_count, leave_shifts, reason, supervisor_id, approval_chain, tof_deputy_id,
    current_approval_step, with_pay, supporting_image_urls, status, leave_status, with_request, substitute_id, substitute_status, created_at)
  values (v_uid, 'regular', p_date, n.end_date, n.days_count, n.leave_shifts, left(btrim(p_reason), 1000), a.lead_id, array[a.lead_id], a.alternate_id,
    1, coalesce(p_with_pay, true), coalesce(p_images, '{}'), 'pending', 'pending', true, p_substitute, case when p_substitute is null then 'none' else 'pending' end, now())
  returning * into n;

  v_name := coalesce(me.full_name, 'موظف');
  if p_substitute is not null then
    insert into public.system_notifications(recipient_id, sender_id, type, title, content, metadata, created_at)
    values (p_substitute, v_uid, 'substitute_request', '📋 طلب تكليف كبديل لموظف مجاز',
      format('طلب منك الزميل (%s) أن تكون بديلاً عنه أثناء إجازته الاعتيادية %s. يرجى الموافقة أو الاعتذار.', v_name, public.rlv_period(n)),
      jsonb_build_object('request_id', n.id, 'leave_type', 'regular', 'start_date', n.start_date, 'end_date', n.end_date, 'requester_id', v_uid,
        'requester_name', v_name, 'is_substitute_action', true), now());
  else
    insert into public.system_notifications(recipient_id, sender_id, type, title, content, metadata, created_at)
    values (a.lead_id, v_uid, 'leave_request', 'طلب إجازة اعتيادية',
      case when v_director then format('السيد مدير المديرية: بما أنك الجهة العليا في المديرية، يرجى الموافقة على طلبك. إجازة اعتيادية %s.', public.rlv_period(n))
           else format('الموظف (%s) يطلب إجازة اعتيادية %s. لم يُحدد بديل.%s', v_name, public.rlv_period(n), E'\n' || n.reason) end,
      jsonb_build_object('request_id', n.id, 'leave_type', 'regular', 'employee_name', v_name, 'anchor', a.anchor_label), now());
  end if;
  return jsonb_build_object('success', true, 'request_id', n.id, 'days', n.days_count, 'waiting_for_substitute', p_substitute is not null, 'message',
    case when p_substitute is not null then format('أُرسل الطلب إلى البديل (%s). بعد موافقته يصل إلى مدير %s وبديله.', sub.full_name, coalesce(a.anchor_label, 'القسم'))
         when v_director then 'وصلك الطلب في إشعاراتك للموافقة عليه'
         else format('وصل الطلب إلى مدير %s وبديله', coalesce(a.anchor_label, 'القسم')) end);
end $$;

-- بيانات تعبئة النموذج: تعديل طلب معلق، أو طلب أُعيد لتحديد بديل، أو اعتذر بديله (لصاحبه فقط)
create or replace function public.rlv_retry_data(p_request uuid)
returns jsonb language sql stable security definer set search_path to 'pg_catalog' as $$
  select jsonb_build_object('id', l.id, 'date', l.start_date, 'days', l.days_count, 'shifts', l.leave_shifts, 'with_pay', coalesce(l.with_pay, true),
    'reason', l.reason, 'images', coalesce(l.supporting_image_urls, '{}'), 'need_substitute', l.returned_for_substitute)
  from public.leave_requests l where l.id = p_request and l.user_id = auth.uid() and l.leave_type = 'regular' and coalesce(l.is_mandatory, false) = false
    and (l.status = 'pending' or (l.status = 'rejected' and (l.returned_for_substitute or l.substitute_status = 'rejected')))
$$;

-- ── 5. إعادة الطلب لتحديد بديل (اعتيادية، وزمنية مناوب) ───────────────────────
-- هل يُعرض زر «إعادة لتحديد بديل» لهذا الطلب؟ الصباحي لا بديل لزمنيته
create or replace function public.rlv_can_return(p_request uuid)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (select 1 from public.leave_requests l where l.id = p_request and auth.uid() in (l.supervisor_id, l.tof_deputy_id) and l.user_id <> auth.uid()
    and l.status = 'pending' and coalesce(l.modification_type, '') <> 'canceled' and l.substitute_id is null and not coalesce(l.is_mandatory, false)
    and (l.leave_type = 'regular' or (l.leave_type = 'time_off' and l.time_off_subtype in ('shift_start', 'shift_end') and public.tof_is_roster(l.user_id))))
$$;

create or replace function public.rlv_return_for_substitute(p_request uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_uid uuid := auth.uid(); l public.leave_requests; v_name text;
begin
  if v_uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform public.core_require_aal2_if_enrolled();
  select * into l from public.leave_requests where id = p_request for update;
  if not found or l.user_id = v_uid or (v_uid is distinct from l.supervisor_id and v_uid is distinct from l.tof_deputy_id) then
    return jsonb_build_object('success', false, 'message', 'الإعادة لمدير القسم أو بديله فقط');
  end if;
  if not public.rlv_can_return(l.id) then
    return jsonb_build_object('success', false, 'message', 'لا يمكن إعادة هذا الطلب لتحديد بديل');
  end if;
  perform set_config('app.trusted_leave_rpc', 'true', true);
  update public.leave_requests set status = 'rejected', leave_status = 'rejected', returned_for_substitute = true,
    notes = 'أُعيد الطلب لتحديد موظف بديل', is_read_by_employee = true where id = l.id;
  update public.system_notifications set is_read = true where metadata->>'request_id' = l.id::text and not is_read;
  select full_name into v_name from public.profiles where id = v_uid;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (l.user_id, v_uid, 'rlv_returned', 'أُعيد طلبك لتحديد بديل',
    format('طلب (%s) تحديد موظف بديل قبل الموافقة على %s %s. بيانات الطلب محفوظة، أضف البديل فقط ثم أرسله.', v_name,
      case l.leave_type when 'regular' then 'إجازتك' else 'زمنيتك' end, case l.leave_type when 'regular' then public.rlv_period(l) else 'بتاريخ ' || l.start_date end),
    false, jsonb_build_object('request_id', l.id, 'leave_type', l.leave_type, 'is_actionable', true), now());
  return jsonb_build_object('success', true, 'employee_id', l.user_id, 'message', 'أُعيد الطلب إلى الموظف لتحديد بديل');
end $$;

-- ── 6. السحب والإلغاء (تستدعيها modify_leave_request بعد التحقق من الملكية) ─────
create or replace function public.rlv_modify(p_request uuid, p_type text, p_reason text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare l public.leave_requests; a record; v_name text;
begin
  select * into l from public.leave_requests where id = p_request and user_id = auth.uid() and leave_type = 'regular' for update;
  if not found then return jsonb_build_object('success', false, 'message', 'الطلب غير موجود.'); end if;
  if p_type = 'cut' then return jsonb_build_object('success', false, 'message', 'القطع تلقائي: عند تثبيت بصمتك تُقلَّص الإجازة ويُعاد الفرق إلى رصيدك.'); end if;
  if p_type <> 'canceled' then return jsonb_build_object('success', false, 'message', 'تعديل الإجازة انتقل إلى نموذج جديد. حدّث الصفحة ثم أعد المحاولة.'); end if;
  perform set_config('app.trusted_leave_rpc', 'true', true);
  if l.status = 'pending' then
    update public.leave_requests set status = 'canceled', leave_status = 'canceled', modification_type = 'canceled',
      cancellation_reason = nullif(left(btrim(coalesce(p_reason, '')), 500), ''), is_read_by_employee = true where id = l.id;
    update public.system_notifications set is_read = true where metadata->>'request_id' = l.id::text and not is_read;
    return jsonb_build_object('success', true, 'message', 'سُحب الطلب.');
  end if;
  if l.status <> 'approved' or coalesce(l.cancellation_status, '') = 'pending' then
    return jsonb_build_object('success', false, 'message', 'لا يمكن إلغاء هذا الطلب في حالته الحالية.');
  end if;
  if l.start_date <= public.rlv_today() then
    return jsonb_build_object('success', false, 'message', 'بدأت الإجازة. إن باشرت الدوام فثبّت بصمتك وتُقلَّص تلقائياً.');
  end if;
  if public.tof_is_director(l.user_id) then
    update public.leave_requests set modification_type = 'canceled', cancellation_reason = p_reason, supervisor_id = l.user_id,
      cancellation_status = 'approved', status = 'canceled' where id = l.id;
    return jsonb_build_object('success', true, 'message', 'أُلغيت الإجازة وأُعيد رصيدها.');
  end if;
  select r.lead_id, r.alternate_id into a from public.tof_resolve_approvers(l.user_id) r limit 1;
  if a.lead_id is null then return jsonb_build_object('success', false, 'message', 'لم يُحدد مدير القسم أو بديله في الهيكلية. راجع الإدارة.'); end if;
  update public.leave_requests set cancellation_status = 'pending', modification_type = 'canceled', cancellation_reason = left(btrim(coalesce(p_reason, '')), 500),
    current_approval_step = 1, supervisor_id = a.lead_id, approval_chain = array[a.lead_id], tof_deputy_id = a.alternate_id where id = l.id;
  select full_name into v_name from public.profiles where id = l.user_id;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, metadata, created_at)
  values (a.lead_id, l.user_id, 'leave_request', 'طلب إلغاء إجازة', format('طلب الموظف (%s) إلغاء إجازته الاعتيادية المعتمدة %s.', v_name, public.rlv_period(l)),
    jsonb_build_object('request_id', l.id, 'leave_type', 'regular', 'is_cancellation_request', true), now());
  return jsonb_build_object('success', true, 'request_id', l.id, 'message', 'أُرسل طلب الإلغاء إلى مدير القسم وبديله.');
end $$;

-- ── 7. الحراسة قبل الكتابة ───────────────────────────────────────────────────
-- SECURITY INVOKER عمداً: current_user هو دور المتصفح عند الكتابة المباشرة، ومالك الدالة عند المرور بها
create or replace function public.rlv_guard_direct()
returns trigger language plpgsql set search_path to 'pg_catalog' as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then raise exception 'تُقدَّم الطلبات من نماذجها فقط' using errcode = '42501'; end if;
  if (new.user_id, new.leave_type, new.start_date, new.end_date, new.days_count, new.with_pay, new.time_duration_minutes, new.leave_start_time, new.leave_end_time,
      new.substitute_id, new.substitute_status, new.cut_date, new.leave_shifts, new.returned_for_substitute, new.unpaid_days, new.is_deducted,
      new.supervisor_id, new.approval_chain, new.tof_deputy_id, new.is_mandatory, new.created_at)
     is distinct from
     (old.user_id, old.leave_type, old.start_date, old.end_date, old.days_count, old.with_pay, old.time_duration_minutes, old.leave_start_time, old.leave_end_time,
      old.substitute_id, old.substitute_status, old.cut_date, old.leave_shifts, old.returned_for_substitute, old.unpaid_days, old.is_deducted,
      old.supervisor_id, old.approval_chain, old.tof_deputy_id, old.is_mandatory, old.created_at)
     or (old.leave_type = 'regular' and (new.status, new.leave_status, new.modification_type, new.cancellation_status, new.cut_status, new.hr_cut_status)
        is distinct from (old.status, old.leave_status, old.modification_type, old.cancellation_status, old.cut_status, old.hr_cut_status)) then
    raise exception 'Unauthorized direct modification of protected leave request fields' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists aa_rlv_guard on public.leave_requests;
create trigger aa_rlv_guard before insert or update on public.leave_requests for each row execute function public.rlv_guard_direct();

-- يسبق leave_state_machine_trigger أبجدياً: يحدد الأيام بدون راتب لحظة الاعتماد
create or replace function public.rlv_prepare()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_bal int;
begin
  if new.leave_status = 'approved' and old.leave_status is distinct from 'approved' and coalesce(new.is_deducted, false) = false then
    select coalesce(remaining_leaves_balance, 0) into v_bal from public.financial_records where user_id = new.user_id for update;
    new.unpaid_days := case when new.with_pay is false then new.days_count else greatest(0, new.days_count - greatest(coalesce(v_bal, 0), 0)) end;
  end if;
  if new.cancellation_status = 'approved' and old.cancellation_status is distinct from 'approved' and old.status = 'approved'
     and new.start_date <= public.rlv_today() then
    raise exception 'بدأت الإجازة فلا تُلغى. تُقلَّص تلقائياً عند بصمة الموظف.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists ab_rlv_prepare on public.leave_requests;
create trigger ab_rlv_prepare before update on public.leave_requests for each row
  when (new.leave_type = 'regular' and new.is_mandatory is not true) execute function public.rlv_prepare();

-- بصم أثناء انتظار الموافقة، ثم وصلت الموافقة
create or replace function public.rlv_on_approval()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  begin perform public.rlv_apply_cut(new.id); exception when others then raise warning 'rlv_on_approval % : %', new.id, sqlerrm; end;
  begin perform public.reconcile_morning_leave(new.id); exception when others then raise warning 'rlv_on_approval % : %', new.id, sqlerrm; end;
  return new;
end $$;
drop trigger if exists zz_rlv_approved on public.leave_requests;
create trigger zz_rlv_approved after update of status on public.leave_requests for each row
  when (new.status = 'approved' and old.status is distinct from 'approved' and new.leave_type = 'regular' and new.is_mandatory is not true)
  execute function public.rlv_on_approval();

-- ── 8. الإضبارة: المالي ← الطابعة ← التوقيع والحفظ ───────────────────────────
create or replace function public.rlv_finance(p_gov text, out manager_id uuid, out deputy_id uuid)
language sql stable security definer set search_path to 'pg_catalog' as $$
  select m.id, b.id from public.departments d
  left join public.profiles m on m.id = d.manager_id and m.is_retired is not true and public.rlv_gov(m.id) = p_gov
  left join public.profiles b on b.id = d.deputy_manager_id and b.id is distinct from m.id and b.is_retired is not true and public.rlv_gov(b.id) = p_gov
  where coalesce(nullif(btrim(d.governorate), ''), 'karbala') = p_gov and translate(d.name::text, 'أإآة', 'اااه') like '%المالي%والاداري%'
  order by (m.id is null and b.id is null), d.level limit 1
$$;

-- صاحب الإجازة لا يبت في إضبارته إن وُجد غيره
create or replace function public.rlv_finance_can(p_uid uuid, p_gov text, p_owner uuid)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select p_uid is not null and exists (select 1 from public.rlv_finance(p_gov) f where p_uid in (f.manager_id, f.deputy_id)
    and (p_uid <> p_owner or f.manager_id is null or f.deputy_id is null))
$$;

create or replace function public.rlv_is_printer(p_uid uuid, p_gov text)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (select 1 from public.profiles p where p.id = p_uid and (p.has_printer_access is true or p.is_printer_operator is true) and p.is_retired is not true
    and public.rlv_gov(p.id) = p_gov)
$$;

create or replace function public.rlv_finalize()
returns int language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare l public.leave_requests; r record; v_now timestamp := now() at time zone 'Asia/Baghdad'; v_n int := 0; f record; v_sent int; v_text text; p public.profiles%rowtype;
begin
  for r in select x.id from public.leave_requests x left join public.rlv_documents d on d.request_id = x.id
    where x.leave_type = 'regular' and x.status = 'approved' and coalesce(x.is_mandatory, false) = false
      and coalesce(x.end_date, x.start_date) >= date '2026-12-25' and coalesce(x.end_date, x.start_date) <= v_now::date
      and (d.request_id is null or (d.status = 'pending_finance' and d.notified_at is null))
  loop
    begin
      perform public.rlv_apply_cut(r.id);
      select * into l from public.leave_requests where id = r.id and status = 'approved' for update;
      if not found or public.rlv_end_at(l) + interval '1 hour' > v_now then continue; end if;
      select * into p from public.profiles where id = l.user_id;
      insert into public.rlv_documents(request_id, governorate) values (l.id, public.rlv_gov(l.user_id)) on conflict do nothing;
      select * into f from public.rlv_finance(public.rlv_gov(l.user_id));
      v_text := format('المنتسب (%s) من (%s) قدّم إجازة اعتيادية %s، وتمتع بها. يرجى العلم وإجراء اللازم.', p.full_name,
        coalesce((select btrim(name::text) from public.departments where id = p.department_id), 'تشكيل غير محدد'), public.rlv_period(l));
      insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      select x.id, l.user_id, 'rlv_dossier_finance', 'إجازة اعتيادية نُفّذت — للإضبارة', v_text, false,
        jsonb_build_object('request_id', l.id, 'leave_type', 'regular', 'employee_name', p.full_name, 'is_actionable', true), now()
      from (select distinct i as id from unnest(array[f.manager_id, f.deputy_id]) i where public.rlv_finance_can(i, public.rlv_gov(l.user_id), l.user_id)) x;
      get diagnostics v_sent = row_count;
      if v_sent > 0 then update public.rlv_documents set notified_at = now() where request_id = l.id; v_n := v_n + 1; end if;
    exception when others then raise warning 'rlv_finalize % : %', r.id, sqlerrm; end;
  end loop;
  return v_n;
end $$;

create or replace function public.rlv_finance_approve(p_request uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare d public.rlv_documents; v_owner uuid; v_name text; v_n int;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform public.core_require_aal2_if_enrolled();
  select * into d from public.rlv_documents where request_id = p_request for update;
  if not found then return jsonb_build_object('success', false, 'message', 'الإجازة غير موجودة في قائمة الإضبارة'); end if;
  select user_id into v_owner from public.leave_requests where id = p_request;
  if not public.rlv_finance_can(auth.uid(), d.governorate, v_owner) then raise exception 'القرار لمدير القسم المالي والإداري أو بديله' using errcode = '42501'; end if;
  if d.status <> 'pending_finance' then return jsonb_build_object('success', false, 'message', 'سبق البت في هذه الإجازة'); end if;
  select full_name into v_name from public.profiles where id = v_owner;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  select p.id, auth.uid(), 'rlv_dossier_print', 'إجازة اعتيادية جاهزة للطباعة', format('يرجى طباعة استمارة الإجازة الاعتيادية للمنتسب (%s) وتسليمها للقسم المالي والإداري.', v_name),
    false, jsonb_build_object('request_id', p_request, 'leave_type', 'regular', 'employee_name', v_name, 'is_actionable', true), now()
  from public.profiles p where (p.has_printer_access is true or p.is_printer_operator is true) and public.rlv_is_printer(p.id, d.governorate);
  get diagnostics v_n = row_count;
  if v_n = 0 then return jsonb_build_object('success', false, 'message', 'لا يوجد موظف طابعة مخوّل في المحافظة. امنح الصلاحية لأحدهم ثم أعد المحاولة.'); end if;
  update public.rlv_documents set status = 'pending_print', finance_by = auth.uid(), finance_at = now() where request_id = p_request;
  update public.system_notifications set is_read = true where type = 'rlv_dossier_finance' and metadata->>'request_id' = p_request::text and not is_read;
  return jsonb_build_object('success', true, 'message', 'أُرسلت الإجازة إلى موظف الطابعة');
end $$;

create or replace function public.rlv_print_data(p_request uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare d public.rlv_documents; l public.leave_requests; p public.profiles%rowtype; v_pos text; v_cut record;
begin
  select * into d from public.rlv_documents where request_id = p_request;
  select * into l from public.leave_requests where id = p_request;
  if auth.uid() is null or d.request_id is null or d.status = 'pending_finance'
     or not (public.rlv_is_printer(auth.uid(), d.governorate) or public.rlv_finance_can(auth.uid(), d.governorate, l.user_id)) then
    raise exception 'غير مصرح لك بطباعة هذه الاستمارة' using errcode = '42501';
  end if;
  select * into p from public.profiles where id = l.user_id;
  select case when q.manager_id = l.decided_by then 'مدير ' else 'بديل مدير ' end || btrim(q.name::text) into v_pos from public.departments q
   where l.decided_by in (q.manager_id, q.deputy_manager_id) and coalesce(nullif(btrim(q.governorate), ''), 'karbala') = d.governorate order by q.level limit 1;
  select min(c.punch_time) as at, max(c.old_days) as old_days into v_cut from public.rlv_cuts c where c.request_id = l.id;
  return jsonb_build_object('id', l.id, 'status', d.status, 'governorate', d.governorate, 'employee', jsonb_build_object('full_name', p.full_name, 'job_number', p.job_number, 'gender', p.gender,
      'dept_text', p.dept_text, 'section_text', p.section_text, 'unit_text', p.unit_text, 'position', p.position_title,
      'department', (select btrim(name::text) from public.departments where id = p.department_id)),
    'start_date', l.start_date, 'end_date', l.end_date, 'days', l.days_count, 'unpaid_days', coalesce(l.unpaid_days, 0), 'reason', l.reason, 'requested_at', l.created_at,
    'shifts', (select string_agg(w.label, ' + ' order by w.s) from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w), 'ends_at', public.rlv_end_at(l),
    'substitute', (select full_name from public.profiles where id = l.substitute_id and l.substitute_status = 'approved'),
    'approved_by', (select full_name from public.profiles where id = l.decided_by), 'approved_position', v_pos,
    'approved_at', (select min(created_at) from public.leave_history where leave_request_id = l.id and action_type = 'leave_approved'),
    'cut_at', v_cut.at, 'original_days', v_cut.old_days, 'balance', (select remaining_leaves_balance from public.financial_records where user_id = l.user_id),
    'finance_by', (select full_name from public.profiles where id = d.finance_by), 'finance_at', d.finance_at);
end $$;

create or replace function public.rlv_mark_printed(p_request uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare d public.rlv_documents; f record; v_owner uuid; v_name text;
begin
  select * into d from public.rlv_documents where request_id = p_request for update;
  if auth.uid() is null or d.request_id is null or not public.rlv_is_printer(auth.uid(), d.governorate) then
    raise exception 'توثيق الطباعة لموظف الطابعة المخوّل فقط' using errcode = '42501';
  end if;
  if d.status = 'printed' then return jsonb_build_object('success', true, 'already_printed', true); end if;
  if d.status <> 'pending_print' then return jsonb_build_object('success', false, 'message', 'لم يوافق القسم المالي والإداري بعد'); end if;
  update public.rlv_documents set status = 'printed', printed_by = auth.uid(), printed_at = now() where request_id = p_request;
  update public.system_notifications set is_read = true, metadata = metadata || '{"printed_by_operator": true}'
   where type = 'rlv_dossier_print' and metadata->>'request_id' = p_request::text;
  select l.user_id, p.full_name into v_owner, v_name from public.leave_requests l join public.profiles p on p.id = l.user_id where l.id = p_request;
  select * into f from public.rlv_finance(d.governorate);
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  select x.id, auth.uid(), 'rlv_dossier_sign', 'استمارة إجازة مطبوعة — للتوقيع والحفظ',
    format('طُبعت استمارة الإجازة الاعتيادية للمنتسب (%s). يرجى توقيعها وحفظها في الإضبارة.', v_name), false,
    jsonb_build_object('request_id', p_request, 'leave_type', 'regular', 'employee_name', v_name), now()
  from (select distinct i as id from unnest(array[f.manager_id, f.deputy_id]) i where i is not null and i <> auth.uid()) x;
  return jsonb_build_object('success', true, 'already_printed', false);
end $$;

-- ── 9. تعديل الدوال المشتركة (يتوقف الترحيل إن اختلف النص المتوقع) ─────────────
create or replace function pg_temp.d273(p_fn regprocedure, p_old text, p_new text, p_old2 text default null, p_new2 text default null) returns void language plpgsql as $f$
declare f text := replace(pg_get_functiondef(p_fn), E'\r', '');
begin
  if position(replace(p_old, E'\r', '') in f) = 0 then raise exception 'D273: unexpected body of %: %', p_fn, left(p_old, 60); end if;
  f := replace(f, replace(p_old, E'\r', ''), replace(p_new, E'\r', ''));
  if p_old2 is not null then
    if position(replace(p_old2, E'\r', '') in f) = 0 then raise exception 'D273: unexpected body of %: %', p_fn, left(p_old2, 60); end if;
    f := replace(f, replace(p_old2, E'\r', ''), replace(p_new2, E'\r', ''));
  end if;
  execute f;
end $f$;

-- المسار العام لا يقبل الاعتيادية
select pg_temp.d273('public.submit_typed_leave_request(text,date,date,integer,text,uuid,uuid[],integer,text,boolean,text[],text,boolean,time,time,uuid)',
$o$    IF p_leave_type = 'regular' AND NOT v_is_privileged THEN
        IF COALESCE(p_days_count, 0) < 1 OR p_days_count > 9 THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية المسموحة من 1 إلى 9 أيام فقط');
        END IF;
        IF p_start_date IS NOT NULL AND p_start_date < v_today_baghdad THEN
            RETURN jsonb_build_object('success', false, 'message', 'لا يمكن تقديم إجازة اعتيادية بتاريخ ماضٍ');
        END IF;
    END IF;$o$,
$n$    IF p_leave_type = 'regular' THEN -- D273
        RETURN jsonb_build_object('success', false, 'message', 'الإجازة الاعتيادية انتقلت إلى نموذج جديد. حدّث الصفحة ثم أعد التقديم.');
    END IF;$n$);

select pg_temp.d273('public.modify_leave_request(uuid,text,date,date,integer,date,text)',
$o$        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعديل هذا الطلب.');
    END IF;$o$,
$n$        RETURN jsonb_build_object('success', false, 'message', 'غير مصرح لك بتعديل هذا الطلب.');
    END IF;
    IF v_request.leave_type = 'regular' AND v_request.is_mandatory IS NOT TRUE THEN -- D273
        RETURN public.rlv_modify(p_request_id, p_modification_type, p_cancellation_reason);
    END IF;$n$);
select pg_temp.d273('public.modify_leave_request(uuid,text,date,date,integer,date,text)',
$o$        IF v_request.leave_type = 'regular'
           AND v_new_days > 9
           AND COALESCE(v_emp_admin_role, '') NOT IN ('developer', 'general', 'hr', 'hr_supervisor') THEN
            RETURN jsonb_build_object('success', false, 'message', 'مدة الإجازة الاعتيادية المسموحة من 1 إلى 9 أيام فقط.');
        END IF;

$o$, '');

-- لا يعتمد أحد طلب إجازته الاعتيادية بنفسه إلا مدير المديرية
select pg_temp.d273('public.process_leave_approval(uuid,text,text)',
$o$IF v_request.user_id = v_uid AND COALESCE(v_actor_admin_role, '') <> 'general' THEN$o$,
$n$IF v_request.user_id = v_uid AND (CASE WHEN v_request.leave_type = 'regular' -- D273
         THEN NOT (v_request.supervisor_id = v_uid AND public.tof_is_director(v_uid))
         ELSE COALESCE(v_actor_admin_role, '') <> 'general' END) THEN$n$);

select pg_temp.d273('public.respond_to_substitute_request(uuid,text,text)', $o$case when v_req.leave_type = 'time_off' then 'مدير القسم'$o$,
  $n$case when v_req.leave_type in ('time_off', 'regular') then 'مدير القسم'$n$);
select pg_temp.d273('public.respond_to_substitute_request(uuid,text,text)', $o$'tof_roster', v_req.leave_type = 'time_off')$o$,
  $n$'tof_roster', v_req.leave_type = 'time_off', 'rlv', v_req.leave_type = 'regular')$n$);
select pg_temp.d273('public.core_settle_request_approval(uuid,uuid,text,text)', $o$(case when v_leave_type = 'time_off' then type$o$,
  $n$(case when v_leave_type in ('time_off', 'regular') then type$n$);
select pg_temp.d273('public.core_settle_request_approval(uuid,uuid,text,text)', $o$    elsif v_leave_type = 'long_regular' and p_action = 'approved' then
        v_emp_title$o$, $n$    elsif v_leave_type = 'regular' then -- D273
        v_emp_title := format('تم %s إجازتك الاعتيادية', v_action_ar);
        v_emp_content := format('قام %s (%s) بـ%s إجازتك الاعتيادية %s.', v_approver_pos, coalesce(v_approver_name, 'المسؤول'), v_action_ar,
                                (select public.rlv_period(l) from public.leave_requests l where l.id = p_request_id))
                         || case when p_action = 'rejected' and v_clean_notes is not null then E'\nالسبب: ' || v_clean_notes else '' end;
    elsif v_leave_type = 'long_regular' and p_action = 'approved' then
        v_emp_title$n$);
select pg_temp.d273('public.tof_substitute_push_targets(uuid)', $o$l.leave_type = 'time_off'$o$, $n$l.leave_type in ('time_off', 'regular')$n$);
select pg_temp.d273('public.tof_roster_retry_data(uuid)', $o$l.substitute_status = 'rejected'$o$,
  $n$(l.substitute_status = 'rejected' or l.returned_for_substitute)$n$);

-- الأثر الرجعي ضمن الشهر للزمنيات
select pg_temp.d273(f::regprocedure, $o$  perform pg_advisory_xact_lock(hashtext('tof:' || v_uid::text));$o$,
$n$  if p_date < public.rlv_min_date(v_uid, (select l.id from public.leave_requests l where l.user_id = v_uid and l.leave_type = 'time_off' -- D273
       and l.status = 'rejected' and l.start_date = p_date order by l.created_at desc limit 1)) then
    return jsonb_build_object('success', false, 'code', 'RLV_MONTH', 'message', 'يُقبل الطلب بأثر رجعي ضمن الشهر الحالي فقط');
  end if;
  perform pg_advisory_xact_lock(hashtext('tof:' || v_uid::text));$n$)
from unnest(array['public.tof_submit_morning(date,text,time,time,text)', 'public.tof_roster_submit(date,text,text,time,uuid,text)']) f;

-- زمنية المناوب: البديل اختياري، والتداخل واعٍ بالشفت
select pg_temp.d273('public.tof_roster_submit(date,text,text,time,uuid,text)',
$o$  if p_substitute_id is null then
    return jsonb_build_object('success', false, 'message', 'يلزم تحديد موظف بديل حتى لا يبقى مقر العمل فارغاً');
  end if;
  select * into v_sub$o$, $n$  if p_substitute_id is not null then -- D273: البديل اختياري
  select * into v_sub$n$,
$o$'الموظف البديل مجاز في هذا اليوم. اختر بديلاً آخر.');
  end if;$o$, $n$'الموظف البديل مجاز في هذا اليوم. اختر بديلاً آخر.');
  end if;
  end if;$n$);
select pg_temp.d273('public.tof_roster_submit(date,text,text,time,uuid,text)', $o$and v_day between l.start_date and coalesce(l.end_date, l.start_date)$o$,
  $n$and public.rlv_touches(l, v_s, v_e)$n$);
select pg_temp.d273('public.tof_roster_submit(date,text,text,time,uuid,text)', $o$coalesce(v_sub.full_name, 'موظف')$o$, $n$coalesce(v_sub.full_name, 'لم يُحدد')$n$);
select pg_temp.d273('public.tof_roster_submit(date,text,text,time,uuid,text)', $o$p_substitute_id, 'pending', now())$o$,
  $n$p_substitute_id, case when p_substitute_id is null then 'none' else 'pending' end, now())$n$);
select pg_temp.d273('public.tof_roster_submit(date,text,text,time,uuid,text)',
$o$  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (p_substitute_id,$o$,
$n$  if p_substitute_id is null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
    values (a.lead_id, v_uid, 'leave_request', 'طلب إجازة زمنية — ' || v_label,
      format('المناوب (%s) يطلب إجازة زمنية (%s) بتاريخ %s من %s إلى %s بمدة %s دقيقة. لم يُحدد بديل.',
        coalesce(v_me.full_name, 'موظف'), v_label, v_day, to_char(v_s, 'HH24:MI'), to_char(v_e, 'HH24:MI'), v_mins),
      jsonb_build_object('request_id', v_id, 'leave_type', 'time_off', 'employee_name', coalesce(v_me.full_name, 'موظف'),
        'time_off_subtype', p_subtype, 'with_request', true, 'anchor', a.anchor_label), now());
    return jsonb_build_object('success', true, 'request_id', v_id, 'minutes', v_mins, 'date', v_day,
      'message', format('وصل الطلب إلى مدير %s وبديله', coalesce(a.anchor_label, 'القسم')));
  end if;
  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (p_substitute_id,$n$);

-- محرك المناوبة: الإجازة تعفي من شفتاتها وحدها
select pg_temp.d273('public.roster_evaluate_day(uuid,date)', 'IF coalesce(d_today.' || c || ',false) THEN',
  'IF coalesce(d_today.' || c || ',false) AND NOT public.rlv_shift_covered(p_emp, p_date, ''' || k || ''') THEN')
from (values ('is_morning', 'm'), ('is_evening', 'e'), ('is_night', 'n')) v(c, k);
select pg_temp.d273('public.roster_evaluate_day(uuid,date)', $o$IF coalesce(d_prev.is_night,false) AND now()$o$,
  $n$IF coalesce(d_prev.is_night,false) AND NOT public.rlv_shift_covered(p_emp, p_date - 1, 'n') AND now()$n$);
select pg_temp.d273('public.roster_evaluate_day(uuid,date)', $o$AND leave_type IN ('regular', 'sick', 'duty') AND$o$,
  $n$AND leave_type IN ('regular', 'sick', 'duty') AND leave_shifts IS NULL AND$n$);

-- ── 10. مسارات قديمة على الإجازة نفسها ──────────────────────────────────────
drop function if exists public.submit_leave_request(date, date, integer, text, uuid);
drop function if exists public.process_leave_cancellation(uuid);
select pg_temp.d273('public.process_hr_leave_cut(uuid,integer)', $o$    -- التعديل هنا ( > بدلاً من >= )$o$,
$n$    IF NOT EXISTS (SELECT 1 FROM public.profiles a WHERE a.id = auth.uid() AND a.id <> v_request.user_id AND (a.admin_role IN ('developer', 'general') -- D273
         OR ((a.role = 'admin' OR a.admin_role IN ('hr', 'hr_supervisor', 'it_supervisor')) AND public.rlv_gov(a.id) = public.rlv_gov(v_request.user_id)))) THEN
        RAISE EXCEPTION 'اعتماد القطع للموارد البشرية في محافظة الموظف' USING ERRCODE = '42501';
    END IF;

    -- التعديل هنا ( > بدلاً من >= )$n$);
select pg_temp.d273('public.resolve_shift_absence_or_penalty(uuid,text)', $o$    v_meta := v_notif.metadata;$o$,
$n$    v_meta := v_notif.metadata;
    -- D273: الإشعار ليس دليل صلاحية؛ القرار لمسؤول الموظف في الهيكلية ومرة واحدة
    IF auth.uid() IS NULL OR v_notif.recipient_id IS DISTINCT FROM auth.uid() OR v_meta ? 'resolved_decision'
       OR (v_meta->>'employee_id') IS NULL OR (v_meta->>'employee_id')::uuid = auth.uid() OR COALESCE((v_meta->>'days_count')::int, 1) NOT BETWEEN 1 AND 3
       OR NOT EXISTS (SELECT 1 FROM public.reporting_path((v_meta->>'employee_id')::uuid) r WHERE auth.uid() IN (r.lead_id, r.alternate)) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذا القرار' USING ERRCODE = '42501';
    END IF;$n$);

-- ── 11. الصلاحيات ───────────────────────────────────────────────────────────
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as f, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'rlv\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.f);
    if r.proname in ('rlv_context', 'rlv_submit', 'rlv_retry_data', 'rlv_can_return', 'rlv_return_for_substitute', 'rlv_punch_preview', 'rlv_finance_approve', 'rlv_print_data', 'rlv_mark_printed') then
      execute format('grant execute on function %s to authenticated', r.f);
    end if;
    -- دوال يملكها postgres تستدعي هذه الأربع
    if r.proname in ('rlv_modify', 'rlv_shift_covered', 'rlv_gov') then execute format('grant execute on function %s to postgres', r.f); end if;
  end loop;
  execute 'grant execute on function public.tof_is_director(uuid) to postgres';
end $$;

-- ── 12. الطلبات القائمة ──────────────────────────────────────────────────────
do $$
declare l public.leave_requests; a record; v_name text; v_moved int := 0; v_closed int := 0;
begin
  perform set_config('app.trusted_leave_rpc', 'true', true);
  for l in select * from public.leave_requests where leave_type = 'regular' and status = 'pending' and is_mandatory is not true for update loop
    if l.modification_type = 'canceled' then     -- طلب سحبه صاحبه قبل اعتماده
      update public.leave_requests set status = 'canceled', leave_status = 'canceled', cancellation_status = 'none' where id = l.id;
      update public.system_notifications set is_read = true where metadata->>'request_id' = l.id::text and not is_read;
      v_closed := v_closed + 1; continue;
    end if;
    if public.tof_is_director(l.user_id) then select l.user_id as lead_id, null::uuid as alternate_id into a;
    else select r.lead_id, r.alternate_id into a from public.tof_resolve_approvers(l.user_id) r limit 1; end if;
    if a.lead_id is null then continue; end if;
    update public.system_notifications set is_read = true where type = 'leave_request' and metadata->>'request_id' = l.id::text and not is_read;
    update public.leave_requests set supervisor_id = a.lead_id, approval_chain = array[a.lead_id], tof_deputy_id = a.alternate_id, current_approval_step = 1 where id = l.id;
    if l.substitute_status is distinct from 'pending' then
      select full_name into v_name from public.profiles where id = l.user_id;
      insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (a.lead_id, l.user_id, 'leave_request', 'طلب إجازة اعتيادية', format('الموظف (%s) يطلب إجازة اعتيادية %s، وهي بانتظار قرارك.', v_name, public.rlv_period(l)),
        false, jsonb_build_object('request_id', l.id, 'leave_type', 'regular', 'employee_name', v_name), now());
    end if;
    v_moved := v_moved + 1;
  end loop;
  raise notice 'D273: % pending requests routed to department managers, % withdrawn requests closed', v_moved, v_closed;
end $$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('rlv_finalize_hourly', '17 * * * *', 'SELECT public.rlv_finalize();');
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
