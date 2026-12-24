-- D271 / BE-LEV-02 — الطبقة L2: سجل التقليص الذري + الأثر الرجعي + سماحية 5د + إعفاء مدير المديرية
begin;
set local lock_timeout = '3s';

-- ── 1. جدول سجل التقليص/التحويل التلقائي بالبصمة ─────────────────────────────
create table if not exists public.tof_request_adjustments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.leave_requests(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  governorate text not null default 'karbala',
  attendance_record_id uuid references public.attendance_records(id) on delete set null,
  action_kind text not null check (action_kind in ('shrink_end', 'shrink_start', 'convert_end_to_mid', 'cancel_before_start')),
  old_subtype text,
  new_subtype text,
  old_start_time time,
  new_start_time time,
  old_end_time time,
  new_end_time time,
  old_minutes int,
  new_minutes int,
  punch_time timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index if not exists tof_adj_req_punch_uidx
  on public.tof_request_adjustments(request_id, punch_time, action_kind);

create index if not exists tof_adj_user_idx
  on public.tof_request_adjustments(user_id, created_at desc);

alter table public.tof_request_adjustments enable row level security;

drop policy if exists "tof_adj_select_policy" on public.tof_request_adjustments;
create policy "tof_adj_select_policy" on public.tof_request_adjustments
  for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.get_my_admin_role() in ('developer', 'general', 'hr', 'hr_supervisor', 'biometric', 'attendance_supervisor', 'it_supervisor')
      and (
        public.get_my_admin_role() in ('developer', 'it_supervisor')
        or coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim((select p.governorate from public.profiles p where p.id = auth.uid())), ''), 'karbala')
      )
    )
  );

-- تحديث tof_get_my_history ليعرض adjusted_count الفعلي من tof_request_adjustments
create or replace function public.tof_get_my_history(p_from date, p_to date)
returns table(
  id uuid,
  start_date date,
  time_off_subtype text,
  leave_start_time time,
  leave_end_time time,
  time_duration_minutes int,
  status text,
  cancellation_status text,
  notes text,
  reason text,
  created_at timestamptz,
  decided_by uuid,
  decider_name text,
  decider_position text,
  adjusted_count int
)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select l.id, l.start_date, l.time_off_subtype, l.leave_start_time, l.leave_end_time,
         l.time_duration_minutes, l.status, l.cancellation_status, l.notes, l.reason,
         l.created_at,
         coalesce(l.decided_by, l.supervisor_id) as decided_by,
         p.full_name::text as decider_name,
         coalesce(
           nullif(btrim((
             select case
               when d.manager_id = p.id then 'مدير ' || btrim(d.name::text)
               when d.deputy_manager_id = p.id then 'بديل مدير ' || btrim(d.name::text)
             end
             from public.departments d
             where (d.manager_id = p.id or d.deputy_manager_id = p.id)
               and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
                 = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
             order by d.level asc
             limit 1
           )), ''),
           nullif(btrim(p.position_title), ''),
           'المسؤول'
         ) as decider_position,
         coalesce((select count(*)::int from public.tof_request_adjustments a where a.request_id = l.id), 0) as adjusted_count
  from public.leave_requests l
  left join public.profiles p on p.id = coalesce(l.decided_by, l.supervisor_id)
  where auth.uid() is not null
    and l.user_id = auth.uid()
    and l.leave_type = 'time_off'
    and l.start_date >= coalesce(p_from, l.start_date)
    and l.start_date <= coalesce(p_to, l.start_date)
  order by l.start_date desc, l.created_at desc;
$$;
revoke all on function public.tof_get_my_history(date, date) from public, anon;
grant execute on function public.tof_get_my_history(date, date) to authenticated;

-- ── 2. ترقية reconcile_morning_leave للأثر الرجعي (A3-ب) وسماحية 5د (A4) ────
create or replace function public.reconcile_morning_leave(p_request uuid)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare
  l public.leave_requests;
  rec record;
  fix_start boolean;
  fix_end boolean;
  late_from_tl boolean;
  v_late_mins int;
  cleaned text;
begin
  select * into l from public.leave_requests where id = p_request and status = 'approved';
  if not found or l.leave_type not in ('time_off', 'time_leave', 'dispatch') then return; end if;

  for rec in
    select a.*,
           (a.check_in at time zone 'Asia/Baghdad')::date as day,
           (a.check_in at time zone 'Asia/Baghdad')::time as tin,
           (a.check_out at time zone 'Asia/Baghdad')::time as tout
    from public.attendance_records a
    join public.profiles p on p.id = a.employee_id
    left join public.work_schedules s on s.id = coalesce(a.work_schedule_id, p.work_schedule_id)
    where a.employee_id = l.user_id
      and (a.check_in at time zone 'Asia/Baghdad')::date between l.start_date and coalesce(l.end_date, l.start_date)
      and coalesce(s.type, '') <> 'roster'
      and coalesce(s.name, '') !~ 'مناوب|خفر'
    for update of a
  loop
    fix_start := l.leave_type = 'dispatch'
      or (l.time_off_subtype = 'shift_start' and l.leave_end_time is not null and rec.tin <= l.leave_end_time + interval '5 minutes');
    fix_end := l.leave_type = 'dispatch'
      or (l.time_off_subtype = 'shift_end' and l.leave_start_time is not null and rec.tout is not null
          and rec.tout >= l.leave_start_time - interval '5 minutes'
          and (rec.check_out at time zone 'Asia/Baghdad')::date = rec.day);
    late_from_tl := (l.leave_type in ('time_off', 'time_leave') and l.time_off_subtype = 'shift_start'
      and l.leave_end_time is not null and rec.tin > l.leave_end_time + interval '5 minutes');

    cleaned := coalesce(rec.notes, '');
    if fix_start then
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'تأخير عودة من الزمنية [(][^)]*[)]', '', 'g');
    elsif late_from_tl then
      v_late_mins := greatest(1, floor(extract(epoch from (rec.tin - l.leave_end_time)) / 60)::int);
      cleaned := regexp_replace(cleaned, 'تأخير صباحي [(][^)]*[)]', 'تأخير عودة من الزمنية (' || v_late_mins || ' دقيقة)', 'g');
    end if;

    if fix_end then
      cleaned := regexp_replace(cleaned, 'مغادرة مبكرة [(][^)]*[)]', '', 'g');
      cleaned := regexp_replace(cleaned, 'خروج مبكر قبل الزمنية [(][^)]*[)]', '', 'g');
    end if;

    cleaned := nullif(btrim(regexp_replace(cleaned, '(\s*\|\s*)+', ' | ', 'g'), ' |'), '');

    if cleaned is distinct from rec.notes then
      update public.attendance_records
      set notes = cleaned,
          status = case
            when (fix_end and rec.status = 'early_leave') or (fix_start and rec.status = 'late') then
              case
                when coalesce(cleaned, '') like '%مغادرة مبكرة (%' then 'early_leave'
                when coalesce(cleaned, '') like '%تأخير صباحي (%' or coalesce(cleaned, '') like '%تأخير عودة من الزمنية (%' then 'late'
                else 'present'
              end
            else rec.status
          end
      where id = rec.id;
    end if;

    update public.system_notifications
    set title = 'تصحيح احتساب الدوام',
        content = 'اعتمد الطلب ليوم ' || rec.day::text || ' وأُلغي طلب الاستيضاح المرتبط به.',
        metadata = metadata || jsonb_build_object('resolved_by_leave', l.id, 'requires_explanation', false, 'original_title', title, 'original_content', content)
    where metadata->>'record_date' = rec.day::text
      and metadata->>'employee_id' = l.user_id::text
      and not (metadata ? 'resolved_by_leave')
      and ((fix_end and type = 'attendance_morning_early_leave')
        or (fix_start and type in ('attendance_morning_late', 'attendance_morning_delay', 'attendance_time_leave_late_return')));

    if to_regclass('public.attendance_inquiries') is not null and (fix_start or fix_end) then
      update public.attendance_inquiries
      set status = 'canceled'
      where employee_id = l.user_id
        and record_date = rec.day
        and status in ('draft', 'sent')
        and ((fix_start and source in ('morning_late', 'time_off_late_return'))
          or (fix_end and source in ('morning_early_leave', 'time_off_early_exit')));
    end if;
  end loop;
end $function$;

-- ── 3. إعفاء مدير المديرية (D271-DIR) وتسمية تأخير العودة من الزمنية ─────────
create or replace function public.evaluate_morning_shift_daily_attendance(p_date date default (((now() at time zone 'Asia/Baghdad'::text) - '02:00:00'::interval))::date)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_next_work_date date;
  v_date_str text;
  v_next_date_str text;
  v_deadline_phrase text;
  v_dow int;
  v_day_name_ar text;
  v_emp record;
  v_att record;
  v_eff record;
  v_m_start time;
  v_m_end time;
  v_on_time_limit time;
  v_early_leave_limit time;
  v_has_shift_start_tl boolean := false;
  v_punches_arr jsonb[] := '{}';
  v_p record;
  v_prev_t timestamptz;
  v_curr_t timestamptz;
  v_count int;
  v_first_punch jsonb;
  v_last_punch jsonb;
  v_first_time time;
  v_last_time time;
  v_delay_mins int;
  v_early_mins int;
  v_emp_tri_name text;
  v_sup_id uuid;
  v_notif_content text;
  v_eval_type text;
  v_time_leave record;
  v_tl_end time;
  v_virtual_iso timestamptz;
  v_virtual_tag text;
  v_day_names text[] := array['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  v_total_evaluated int := 0;
  v_on_time_count int := 0;
  v_delayed_count int := 0;
  v_early_leave_count int := 0;
  v_absent_count int := 0;
  v_notifications_sent int := 0;
begin
  if (now() at time zone 'Asia/Baghdad')::time between '06:00:00'::time and '20:00:00'::time
     and p_date = (now() at time zone 'Asia/Baghdad')::date then
    raise exception 'لا يمكن تشغيل فحص الإغلاق الصباحي التلقائي نهاراً أثناء ساعات الدوام الفعلي (الوقت الحالي في بغداد: %)', (now() at time zone 'Asia/Baghdad')::time;
  end if;

  v_next_work_date := public.get_next_official_work_day(p_date);
  v_date_str := to_char(p_date, 'YYYY/MM/DD');
  v_next_date_str := to_char(v_next_work_date, 'YYYY/MM/DD');
  v_dow := extract(dow from v_next_work_date)::int;
  v_day_name_ar := v_day_names[v_dow + 1];

  if v_next_work_date = p_date + 1 then
    v_deadline_phrase := 'من يوم غد ' || v_next_date_str;
  else
    v_deadline_phrase := 'من يوم ' || v_day_name_ar || ' ' || v_next_date_str;
  end if;

  for v_emp in
    select
      p.id, p.full_name, p.department_id, p.governorate, p.work_schedule_id,
      ws.type as schedule_type, ws.name as schedule_name,
      wsd.start_time as special_start, wsd.end_time as special_end, wsd.is_morning, wsd.is_rest_day
    from public.profiles p
    left join public.work_schedules ws on ws.id = p.work_schedule_id
    left join public.work_schedule_days wsd
      on wsd.schedule_id = ws.id and wsd.day_of_week = extract(dow from p_date)::int
    where
      p.id is not null
      and coalesce(p.is_retired, false) = false
      and not public.tof_is_director(p.id)
      and not public.is_attendance_exempt(p.administrative_status, p.admin_status_detachment_date, p_date)
      and not public.was_administratively_detached(p.admin_status_history, p_date)
      and (
        (ws.id is null or ws.type <> 'roster' and coalesce(ws.name, '') not ilike '%مناوب%' and coalesce(ws.name, '') not ilike '%خفر%')
        and extract(dow from p_date)::int not in (5, 6)
        and not exists (
          select 1 from public.official_holidays h where p_date >= h.start_date and p_date <= h.end_date
        )
      )
      and not exists (
        select 1 from public.leave_requests lr
        where lr.user_id = p.id and lr.status = 'approved'
          and p_date >= lr.start_date and (lr.end_date is null or p_date <= lr.end_date)
          and lr.leave_type in ('regular', 'long_regular', 'sick', 'duty', 'dispatch')
      )
      and not exists (
        select 1 from public.employee_weekly_exemptions ewe
        where ewe.employee_id = p.id and ewe.day_of_week = extract(dow from p_date)::int
          and (ewe.valid_until is null or ewe.valid_until >= p_date)
      )
      and not exists (
        select 1 from public.compensatory_days cd
        where cd.employee_id = p.id and cd.compensatory_date = p_date and cd.status = 'approved'
      )
  loop
    begin
      v_total_evaluated := v_total_evaluated + 1;
      v_emp_tri_name := public.extract_tripartite_name(v_emp.full_name);
      v_sup_id := public.get_direct_supervisor_id(v_emp.id);

      select * into v_eff from public.get_effective_work_hours(p_date, v_emp.governorate);
      v_m_start := coalesce(v_eff.morning_start, '08:00:00'::time);
      v_m_end   := coalesce(v_eff.morning_end, '15:00:00'::time);
      v_on_time_limit := v_m_start + interval '30 minutes';
      v_early_leave_limit := v_m_end - interval '30 minutes';

      if v_emp.schedule_type = 'special' or v_emp.schedule_name like '%دوام خاص%' then
        if v_emp.is_rest_day then continue; end if;
        if v_emp.special_start is not null and v_emp.special_end is not null then
          v_m_start := v_emp.special_start::time;
          v_m_end := v_emp.special_end::time;
          v_on_time_limit := v_m_start;
          v_early_leave_limit := v_m_end;
        end if;
      end if;

      select exists (
        select 1 from public.leave_requests
        where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
          and time_off_subtype = 'shift_start'
          and p_date between start_date and coalesce(end_date, start_date)
      ) into v_has_shift_start_tl;

      select greatest(v_on_time_limit, max(coalesce(leave_end_time, v_on_time_limit + make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_start')),
             least(v_early_leave_limit, min(coalesce(leave_start_time, v_early_leave_limit - make_interval(mins => time_duration_minutes::int))) filter (where time_off_subtype = 'shift_end'))
      into v_on_time_limit, v_early_leave_limit
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and p_date between start_date and coalesce(end_date, start_date)
        and ((leave_start_time >= v_m_start and leave_end_time <= v_m_end and leave_start_time < leave_end_time)
          or (leave_start_time is null and leave_end_time is null and time_duration_minutes > 0
          and make_interval(mins => time_duration_minutes::int) <= v_early_leave_limit - v_on_time_limit));

      select * into v_att
      from public.attendance_records
      where employee_id = v_emp.id
        and ((check_in at time zone 'Asia/Baghdad')::date = p_date or (created_at at time zone 'Asia/Baghdad')::date = p_date)
      order by created_at desc
      limit 1;

      v_punches_arr := '{}';
      v_prev_t := null;

      if v_att.id is not null and v_att.raw_punches is not null and jsonb_array_length(v_att.raw_punches) > 0 then
        for v_p in
          select punch
          from jsonb_array_elements(v_att.raw_punches) as punch
          where coalesce((punch->>'is_virtual')::boolean, false) = false
            and coalesce(punch->>'notes', '') not like '%افتراضي%'
            and ((punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = p_date
          order by (punch->>'time')::timestamptz asc
        loop
          v_curr_t := (v_p.punch->>'time')::timestamptz;
          if v_prev_t is null or extract(epoch from (v_curr_t - v_prev_t)) > 180 then
            v_punches_arr := array_append(v_punches_arr, v_p.punch);
            v_prev_t := v_curr_t;
          end if;
        end loop;
      end if;

      v_count := array_length(v_punches_arr, 1);

      if v_count is null or v_count = 0 then
        v_absent_count := v_absent_count + 1;
        v_eval_type := 'morning_total_absence';
        v_notif_content := 'إن لديك تغيب عن الدوام الرسمي بتاريخ ' || v_date_str ||
          ' بدون عذر رسمي ، لذا توجب عليك تقديم إستيضاح مكتوب إلى المسؤول المباشر خلال 24 ساعة تنتهي عند 10:30 ' ||
          v_deadline_phrase || ' لتجنب اتخاذ الإجراء الرسمي بحقك';

        if not exists (
          select 1 from public.system_notifications
          where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
        ) then
          insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
          values (v_emp.id, 'attendance_morning_absence', 'إشعار تغيب عن الدوام الرسمي', v_notif_content, false,
            jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text));
          v_notifications_sent := v_notifications_sent + 1;
        end if;

        for v_sup_id in
          select v_sup_id
          union select backup_id from public.attendance_recipients(v_emp.id) where primary_id = v_sup_id
        loop
          if v_sup_id is not null and v_sup_id <> v_emp.id and not exists (
            select 1 from public.system_notifications
            where recipient_id = v_sup_id and type = 'attendance_morning_absence_supervisor'
              and (metadata->>'record_date') = p_date::text and (metadata->>'employee_id') = v_emp.id::text
          ) then
            insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata)
            values (v_sup_id, v_emp.id, 'attendance_morning_absence_supervisor', 'إشعار تغيب موظف في قسمك',
              'أن الموظف ' || v_emp_tri_name || ' ، ليس لديه بصمة للشفت الصباحي ليوم ' || v_date_str || ' ، وتم إشعاره باعتباره متغيباً وأبلغ بضرورة تقديم استيضاح خلال 24 ساعة تنتهي عند 10:30 ' || v_deadline_phrase,
              false, jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', 'morning_total_absence_supervisor',
                'record_date', p_date::text, 'employee_id', v_emp.id, 'employee_name', v_emp_tri_name));
            v_notifications_sent := v_notifications_sent + 1;
          end if;
        end loop;
      else
        v_first_punch := v_punches_arr[1];
        v_last_punch := v_punches_arr[v_count];
        v_first_time := ((v_first_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
        v_last_time := ((v_last_punch->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;

        if date_trunc('minute', p_date + v_first_time)::time <= (v_on_time_limit + case when v_has_shift_start_tl then interval '5 minutes' else interval '0 minutes' end)::time then
          v_on_time_count := v_on_time_count + 1;
        else
          v_delayed_count := v_delayed_count + 1;
          v_eval_type := case when v_has_shift_start_tl then 'time_leave_late_return' else 'morning_delay' end;
          v_delay_mins := greatest(1, floor(extract(epoch from (v_first_time - v_on_time_limit)) / 60)::int);
          v_notif_content := 'لديك تأخير بمقدار (' || v_delay_mins || ' دقيقة) ' ||
            case when v_has_shift_start_tl then 'عن العودة من الإجازة الزمنية ليوم ' else 'في بداية الدوام ليوم ' end ||
            v_date_str || '، وسيصلك استيضاح من الإدارة، يرجى الإجابة عليه بأسرع وقت.';

          if not exists (
            select 1 from public.system_notifications
            where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
          ) then
            insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
            values (v_emp.id, case when v_has_shift_start_tl then 'attendance_time_leave_late_return' else 'attendance_morning_delay' end,
              case when v_has_shift_start_tl then 'تبليغ استيضاح: تأخير عودة من الزمنية' else 'تبليغ استيضاح: تأخير في بداية الدوام' end,
              v_notif_content, false,
              jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'delay_minutes', v_delay_mins));
            v_notifications_sent := v_notifications_sent + 1;
          end if;
        end if;

        if v_count = 1 then
          v_virtual_iso := ((p_date::timestamp + v_m_end) at time zone 'Asia/Baghdad');
          v_virtual_tag := '(خروج نهائي افتراضي ' || to_char(v_m_end, 'HH24:MI') || ')';
          update public.attendance_records
          set check_out = v_virtual_iso,
              check_out_is_virtual = true,
              check_out_virtual_reason = 'خروج افتراضي بنهاية الدوام الصباحي',
              notes = case
                when notes is null or notes = '' then v_virtual_tag
                when notes like '%خروج نهائي افتراضي%' then notes
                else notes || ' | ' || v_virtual_tag
              end
          where id = v_att.id;
        elsif v_count >= 2 then
          if v_last_time < v_early_leave_limit then
            v_early_leave_count := v_early_leave_count + 1;
            v_eval_type := 'morning_early_leave';
            v_early_mins := greatest(1, floor(extract(epoch from (v_early_leave_limit - v_last_time)) / 60)::int);
            v_notif_content := 'لديك مغادرة مبكرة بمقدار (' || v_early_mins || ' دقيقة) في نهاية الدوام ليوم ' ||
              v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';

            if not exists (
              select 1 from public.system_notifications
              where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
            ) then
              insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              values (v_emp.id, 'attendance_morning_early_leave', 'تبليغ استيضاح: مغادرة مبكرة قبل نهاية الدوام', v_notif_content, false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'early_minutes', v_early_mins));
              v_notifications_sent := v_notifications_sent + 1;
            end if;
          end if;
        end if;

        if v_count >= 3 then
          select * into v_time_leave
          from public.leave_requests
          where user_id = v_emp.id and status = 'approved'
            and p_date between start_date and coalesce(end_date, start_date)
            and leave_type in ('time_off', 'time_leave')
            and coalesce(time_off_subtype, 'mid_shift') = 'mid_shift'
            and leave_start_time is not null and leave_end_time is not null
          limit 1;

          if v_time_leave.id is not null then
            v_tl_end := v_time_leave.leave_end_time::time;
            declare
              v_mid_ret time := ((v_punches_arr[3]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_ret_late_mins int;
            begin
              if v_mid_ret > v_tl_end + interval '5 minutes' and v_mid_ret < v_early_leave_limit then
                v_ret_late_mins := floor(extract(epoch from (v_mid_ret - v_tl_end)) / 60)::int;
                if v_ret_late_mins > 0 then
                  v_eval_type := 'time_leave_late_return';
                  v_notif_content := 'لديك عودة متأخرة بعد الزمنية بمقدار (' || v_ret_late_mins || ' دقيقة) ليوم ' ||
                    v_date_str || '، وسيصلك استيضاح من الإدارة، يرجى الإجابة عليه بأسرع وقت.';

                  if not exists (
                    select 1 from public.system_notifications
                    where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
                  ) then
                    insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
                    values (v_emp.id, 'attendance_time_leave_late_return', 'تبليغ استيضاح: تأخر في العودة من الإجازة الزمنية', v_notif_content, false,
                      jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'late_minutes', v_ret_late_mins));
                    v_notifications_sent := v_notifications_sent + 1;
                  end if;
                end if;
              end if;
            end;
          end if;
        end if;
      end if;

    exception when others then
      raise warning 'فشل تقييم موظف % ليوم %: %', v_emp.id, p_date, sqlerrm;
    end;
  end loop;

  return jsonb_build_object(
    'success', true,
    'date', p_date,
    'next_work_date', v_next_work_date,
    'deadline_phrase', v_deadline_phrase,
    'total_evaluated', v_total_evaluated,
    'on_time', v_on_time_count,
    'delayed', v_delayed_count,
    'early_leave', v_early_leave_count,
    'absent', v_absent_count,
    'notifications_sent', v_notifications_sent
  );
end;
$function$;

notify pgrst, 'reload schema';
commit;
