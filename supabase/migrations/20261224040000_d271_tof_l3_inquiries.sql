-- D271 / BE-LEV-02 — الطبقة L3 + المشغّل الذري للطبقات L2/L4/L5
-- 1) جدول attendance_inquiries + RLS صارمة + فهرس منع التكرار
-- 2) tof_find_inquiry_admin + tof_create_inquiry_draft
-- 3) tof_inquiry_send / tof_inquiry_answer / tof_inquiry_ack / tof_escalate_overdue + pg_cron
-- 4) tof_on_punch_trigger (التقليص الذري للصباحي والخاص: بداية/نهاية/وسط + تحويل نهاية→وسط)
begin;
set local lock_timeout = '3s';

-- ── 1. جدول الاستيضاحات العام ──────────────────────────────────────────────
create table if not exists public.attendance_inquiries (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.profiles(id) on delete cascade,
  governorate text not null default 'karbala',
  record_date date not null,
  source text not null check (source in ('time_off_late_return', 'time_off_early_exit', 'morning_late', 'morning_early_leave', 'morning_absence')),
  source_request_id uuid references public.leave_requests(id) on delete set null,
  planned_start time,
  planned_end time,
  actual_time time,
  violation_minutes int,
  reason_text text not null,
  admin_recipient_id uuid references public.profiles(id) on delete set null,
  issued_by uuid references public.profiles(id) on delete set null,
  issued_at timestamptz,
  deadline_at timestamptz,
  response_text text check (response_text is null or char_length(btrim(response_text)) between 1 and 256),
  responded_at timestamptz,
  admin_ack_by uuid references public.profiles(id) on delete set null,
  admin_ack_at timestamptz,
  biometric_ack_by uuid references public.profiles(id) on delete set null,
  biometric_ack_at timestamptz,
  escalated_at timestamptz,
  status text not null default 'draft' check (status in ('draft', 'sent', 'answered', 'closed', 'escalated', 'canceled')),
  created_at timestamptz not null default now()
);

create unique index if not exists attendance_inquiries_active_uidx
  on public.attendance_inquiries(employee_id, record_date, source, coalesce(source_request_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'canceled';

create index if not exists attendance_inquiries_deadline_idx
  on public.attendance_inquiries(deadline_at)
  where status = 'sent' and responded_at is null and escalated_at is null;

alter table public.attendance_inquiries enable row level security;

drop policy if exists "attendance_inquiries_select_policy" on public.attendance_inquiries;
create policy "attendance_inquiries_select_policy" on public.attendance_inquiries
  for select to authenticated
  using (
    employee_id = auth.uid()
    or admin_recipient_id = auth.uid()
    or issued_by = auth.uid()
    or (
      public.get_my_admin_role() in ('developer', 'general', 'biometric', 'attendance_supervisor', 'hr', 'hr_supervisor', 'it_supervisor')
      and (
        public.get_my_admin_role() in ('developer', 'it_supervisor')
        or coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim((select p.governorate from public.profiles p where p.id = auth.uid())), ''), 'karbala')
      )
    )
  );

-- ── 2. إيجاد إداري التشكيل (مستلم الاستيضاحات) ───────────────────────────────
create or replace function public.tof_find_inquiry_admin(p_uid uuid)
returns uuid
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  with recursive p as (
    select pr.department_id as dept_id, coalesce(nullif(btrim(pr.governorate), ''), 'karbala') as gov
    from public.profiles pr where pr.id = p_uid
  ),
  up as (
    select d.id, d.parent_id, d.inquiry_recipient_id, p.gov, 1 as depth, array[d.id] as seen
    from p
    join public.departments d on d.id = p.dept_id
     and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = p.gov
    union all
    select pd.id, pd.parent_id, pd.inquiry_recipient_id, up.gov, up.depth + 1, up.seen || pd.id
    from up
    join public.departments pd on pd.id = up.parent_id
     and coalesce(nullif(btrim(pd.governorate), ''), 'karbala') = up.gov
    where not pd.id = any(up.seen)
  )
  select adm.id
  from up
  join public.profiles adm on adm.id = up.inquiry_recipient_id
  where up.inquiry_recipient_id is not null
    and coalesce(nullif(btrim(adm.governorate), ''), 'karbala') = up.gov
    and adm.is_retired is not true
    and coalesce(adm.administrative_status, '') = ''
    and adm.role not in ('visitor', 'kiosk')
  order by up.depth asc
  limit 1;
$$;
revoke all on function public.tof_find_inquiry_admin(uuid) from public, anon, authenticated;

-- ── 3. إنشاء مسودة استيضاح وإرسال تنبيه الإداري ─────────────────────────────
create or replace function public.tof_create_inquiry_draft(
  p_emp_id uuid,
  p_date date,
  p_source text,
  p_req_id uuid,
  p_planned_start time,
  p_planned_end time,
  p_actual_time time,
  p_violation_mins int,
  p_reason_text text
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_emp_name text;
  v_admin_id uuid;
  v_inq_id uuid;
  v_total_mins int;
  v_total_txt text;
  v_msg text;
  v_app record;
  v_bio record;
begin
  if p_emp_id is null or public.tof_is_director(p_emp_id) then
    return null;
  end if;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = p_emp_id;
  if not found then return null; end if;

  v_admin_id := public.tof_find_inquiry_admin(p_emp_id);

  insert into public.attendance_inquiries (
    employee_id, governorate, record_date, source, source_request_id,
    planned_start, planned_end, actual_time, violation_minutes, reason_text,
    admin_recipient_id, status
  )
  values (
    p_emp_id, v_gov, p_date, p_source, p_req_id,
    p_planned_start, p_planned_end, p_actual_time, greatest(1, coalesce(p_violation_mins, 1)),
    p_reason_text, v_admin_id, 'draft'
  )
  on conflict (employee_id, record_date, source, coalesce(source_request_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'canceled'
  do nothing
  returning id into v_inq_id;

  if v_inq_id is null then
    return null;
  end if;

  v_total_mins := case when p_planned_start is not null and p_planned_end is not null
    then greatest(1, floor(extract(epoch from (p_planned_end - p_planned_start)) / 60)::int)
    else coalesce(p_violation_mins, 0) end;
  v_total_txt := v_total_mins::text || ' دقيقة';

  v_msg := format('يرجى تقديم استيضاح للموظف (%s) بسبب %s (%s) في يوم %s من الساعة %s إلى الساعة %s',
    coalesce(v_emp_name, 'موظف'),
    p_reason_text,
    v_total_txt,
    p_date::text,
    coalesce(to_char(p_planned_start, 'HH24:MI'), '--:--'),
    coalesce(to_char(p_planned_end, 'HH24:MI'), '--:--'));

  if v_admin_id is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_id, p_emp_id, 'tof_inquiry_draft',
      'مسودة استيضاح — مخالفة إجازة زمنية',
      v_msg,
      false,
      jsonb_build_object(
        'inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
        'employee_name', v_emp_name, 'record_date', p_date::text,
        'source', p_source, 'status', 'draft'
      ),
      now()
    );
  else
    -- G11: عدم تعيين مستلم استيضاحات للتشكيل ← توجيه لمدير القسم + مشرف البصمة
    select * into v_app from public.tof_resolve_approvers(p_emp_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_app.lead_id, p_emp_id, 'tof_inquiry_draft',
        'استيضاح معلق (لا يوجد إداري معيّن للتشكيل)',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true),
        now()
      );
    end if;
    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_bio.id, p_emp_id, 'tof_inquiry_escalated',
        'تنبيه: استيضاح بدون إداري معيّن للتشكيل',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'biometric', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true),
        now()
      );
    end loop;
  end if;

  return v_inq_id;
end;
$$;
revoke all on function public.tof_create_inquiry_draft(uuid, date, text, uuid, time, time, time, int, text) from public, anon, authenticated;

-- ── 4. إرسال الاستيضاح من الإداري إلى الموظف ────────────────────────────────
create or replace function public.tof_inquiry_send(p_inquiry_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
  v_app record;
  v_deadline timestamptz := now() + interval '24 hours';
  v_emp_msg text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov
     and v_caller_role <> 'developer' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_inq.admin_recipient_id is not null and v_inq.admin_recipient_id <> v_uid
     and v_caller_role not in ('developer', 'general') then
    return jsonb_build_object('success', false, 'message', 'فقط إداري التشكيل المعيّن يملك إرسال هذا الاستيضاح');
  end if;

  if v_inq.admin_recipient_id is null and v_caller_role not in ('developer', 'general') then
    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_uid is distinct from v_app.lead_id and v_uid is distinct from v_app.alternate_id then
      return jsonb_build_object('success', false, 'message', 'غير مصرح لك بإرسال هذا الاستيضاح');
    end if;
  end if;

  if v_inq.status <> 'draft' then
    return jsonb_build_object('success', false, 'message', 'تم إرسال هذا الاستيضاح مسبقاً');
  end if;

  update public.attendance_inquiries
  set status = 'sent',
      issued_by = v_uid,
      issued_at = now(),
      deadline_at = v_deadline
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where type = 'tof_inquiry_draft'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  v_emp_msg := format('بسبب %s في يوم %s، يرجى ذكر السبب وإرساله خلال 24 ساعة.',
    v_inq.reason_text, v_inq.record_date::text);

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (
    v_inq.employee_id, v_uid, 'tof_inquiry_request',
    'استيضاح إداري — يرجى الرد خلال 24 ساعة',
    v_emp_msg, false,
    jsonb_build_object(
      'inquiry_id', p_inquiry_id, 'role', 'employee',
      'deadline_at', v_deadline, 'max_length', 256,
      'record_date', v_inq.record_date::text, 'source', v_inq.source
    ),
    now()
  );

  return jsonb_build_object('success', true, 'deadline_at', v_deadline);
end;
$$;
revoke all on function public.tof_inquiry_send(uuid) from public, anon;
grant execute on function public.tof_inquiry_send(uuid) to authenticated;

-- ── 5. رد الموظف على الاستيضاح (إلزامي 1..256 حرفاً) ─────────────────────────
create or replace function public.tof_inquiry_answer(p_inquiry_id uuid, p_response text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_clean text := btrim(coalesce(p_response, ''));
  v_emp_name text;
  v_gov text;
  v_admin_target uuid;
  v_bio record;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if char_length(v_clean) < 1 then
    return jsonb_build_object('success', false, 'message', 'يرجى كتابة السبب، لا يمكن إرسال رد فارغ');
  end if;
  if char_length(v_clean) > 256 then
    return jsonb_build_object('success', false, 'message', 'الحد الأقصى للإجابة هو 256 حرفاً');
  end if;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found or v_inq.employee_id <> v_uid then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if v_inq.status not in ('sent', 'escalated') then
    return jsonb_build_object('success', false, 'message', 'تمت الإجابة على هذا الاستيضاح مسبقاً');
  end if;

  update public.attendance_inquiries
  set response_text = v_clean,
      responded_at = now(),
      status = 'answered'
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where recipient_id = v_uid
    and type = 'tof_inquiry_request'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = v_uid;

  v_admin_target := coalesce(v_inq.issued_by, v_inq.admin_recipient_id);
  if v_admin_target is not null then
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_admin_target, v_uid, 'tof_inquiry_response_admin',
      'رد الموظف على الاستيضاح',
      format('أجاب الموظف (%s) عن استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'admin', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end if;

  for v_bio in
    select id from public.profiles
    where coalesce(nullif(btrim(governorate), ''), 'karbala') = v_gov
      and admin_role in ('biometric', 'attendance_supervisor')
      and is_retired is not true
  loop
    insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
    values (
      v_bio.id, v_uid, 'tof_inquiry_response_biometric',
      'نسخة مشرف البصمة — رد استيضاح',
      format('رد الموظف (%s) على استيضاح %s بتاريخ %s: "%s"',
        coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text, v_clean),
      false,
      jsonb_build_object('inquiry_id', p_inquiry_id, 'role', 'biometric', 'employee_id', v_uid,
        'employee_name', v_emp_name, 'response_text', v_clean, 'record_date', v_inq.record_date::text),
      now()
    );
  end loop;

  return jsonb_build_object('success', true);
end;
$$;
revoke all on function public.tof_inquiry_answer(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_answer(uuid, text) to authenticated;

-- ── 6. تأشير وحفظ الرد (الإداري: اطلعت / مشرف البصمة: تم تأشيره) ─────────────
create or replace function public.tof_inquiry_ack(p_inquiry_id uuid, p_role text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_inq public.attendance_inquiries%rowtype;
  v_caller_gov text;
  v_caller_role text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_role not in ('admin', 'biometric') then
    return jsonb_build_object('success', false, 'message', 'دور غير صالح');
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if p_role = 'admin' then
    if v_uid is distinct from v_inq.issued_by and v_uid is distinct from v_inq.admin_recipient_id
       and v_caller_role not in ('developer', 'general') then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set admin_ack_by = v_uid,
        admin_ack_at = coalesce(admin_ack_at, now()),
        status = case when biometric_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_admin'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  else
    if v_caller_role not in ('biometric', 'attendance_supervisor', 'general', 'developer')
       or (v_caller_role <> 'developer' and coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov) then
      raise exception 'Forbidden' using errcode = '42501';
    end if;
    update public.attendance_inquiries
    set biometric_ack_by = v_uid,
        biometric_ack_at = coalesce(biometric_ack_at, now()),
        status = case when admin_ack_at is not null then 'closed' else status end
    where id = p_inquiry_id;

    update public.system_notifications
    set is_read = true
    where type = 'tof_inquiry_response_biometric'
      and metadata->>'inquiry_id' = p_inquiry_id::text
      and is_read = false;
  end if;

  return jsonb_build_object('success', true);
end;
$$;
revoke all on function public.tof_inquiry_ack(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_ack(uuid, text) to authenticated;

-- ── 7. التصعيد التلقائي بعد 24 ساعة بلا رد ───────────────────────────────────
create or replace function public.tof_escalate_overdue()
returns int
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_inq record;
  v_emp_name text;
  v_app record;
  v_bio record;
  v_msg text;
  v_count int := 0;
begin
  for v_inq in
    select * from public.attendance_inquiries
    where status = 'sent'
      and responded_at is null
      and escalated_at is null
      and deadline_at is not null
      and deadline_at <= now()
    for update skip locked
  loop
    select full_name into v_emp_name from public.profiles where id = v_inq.employee_id;
    update public.attendance_inquiries
    set status = 'escalated',
        escalated_at = now()
    where id = v_inq.id;

    v_msg := format('الموظف (%s) لم يلتزم بالرد على الاستيضاح الخاص بـ %s بتاريخ %s.',
      coalesce(v_emp_name, 'موظف'), v_inq.reason_text, v_inq.record_date::text);

    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.lead_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;
    if v_app.alternate_id is not null and v_app.alternate_id is distinct from v_app.lead_id then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_app.alternate_id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'manager', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end if;

    for v_bio in
      select id from public.profiles
      where coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala')
        and admin_role in ('biometric', 'attendance_supervisor')
        and is_retired is not true
    loop
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (v_bio.id, v_inq.employee_id, 'tof_inquiry_escalated',
        'تصعيد استيضاح — انتهاء مهلة 24 ساعة', v_msg, false,
        jsonb_build_object('inquiry_id', v_inq.id, 'role', 'biometric', 'employee_id', v_inq.employee_id,
          'employee_name', v_emp_name, 'record_date', v_inq.record_date::text),
        now());
    end loop;

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.tof_escalate_overdue() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if not exists (select 1 from cron.job where jobname = 'tof_escalate_overdue_hourly') then
      perform cron.schedule('tof_escalate_overdue_hourly', '7 * * * *', 'SELECT public.tof_escalate_overdue();');
    end if;
  end if;
exception when others then null;
end $$;

-- ── 8. المشغل الذري عند البصمة: التقليص + التحويل (نهاية→وسط) + فتح الاستيضاح ──
create or replace function public.tof_on_punch_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_gov text;
  v_ws_id uuid;
  v_ws_type text;
  v_ws_name text;
  v_punches timestamptz[] := '{}';
  v_p record;
  v_prev timestamptz;
  v_curr timestamptz;
  v_idx int;
  v_last_ts timestamptz;
  v_day date;
  v_punch_time time;
  v_req public.leave_requests%rowtype;
  v_new_mins int;
  v_late_mins int;
  v_early_mins int;
  v_note_tag text;
  v_cleaned_notes text;
  v_has_active boolean;
begin
  if new.employee_id is null then return new; end if;
  if public.tof_is_director(new.employee_id) then return new; end if;

  v_day := coalesce((new.check_in at time zone 'Asia/Baghdad')::date, (new.created_at at time zone 'Asia/Baghdad')::date);
  if v_day is null then return new; end if;

  -- فحص سريع قبل قراءة الجدول لتقليل الكلفة
  select exists (
    select 1 from public.leave_requests lr
    where lr.user_id = new.employee_id
      and lr.leave_type = 'time_off'
      and lr.start_date = v_day
      and lr.status in ('approved', 'pending')
      and coalesce(lr.cancellation_status, '') <> 'approved'
      and lr.leave_start_time is not null
      and lr.leave_end_time is not null
  ) into v_has_active;
  if not v_has_active then return new; end if;

  select coalesce(nullif(btrim(p.governorate), ''), 'karbala'), p.work_schedule_id
    into v_gov, v_ws_id
  from public.profiles p where p.id = new.employee_id;

  if v_ws_id is not null then
    select type, name into v_ws_type, v_ws_name from public.work_schedules where id = v_ws_id;
    if found and (v_ws_type = 'roster' or coalesce(v_ws_name, '') ~ 'مناوب|خفر') then
      return new;
    end if;
  end if;

  -- تجميع البصمات الحقيقية بمهلة 180 ثانية
  if new.raw_punches is not null and jsonb_array_length(new.raw_punches) > 0 then
    for v_p in
      select (elem->>'time')::timestamptz as pt
      from jsonb_array_elements(new.raw_punches) as elem
      where coalesce((elem->>'is_virtual')::boolean, false) = false
        and coalesce(elem->>'notes', '') not like '%افتراضي%'
        and ((elem->>'time')::timestamptz at time zone 'Asia/Baghdad')::date = v_day
      order by (elem->>'time')::timestamptz asc
    loop
      v_curr := v_p.pt;
      if v_prev is null or extract(epoch from (v_curr - v_prev)) > 180 then
        v_punches := array_append(v_punches, v_curr);
        v_prev := v_curr;
      end if;
    end loop;
  elsif new.check_in is not null then
    v_punches := array[new.check_in];
  end if;

  v_idx := coalesce(array_length(v_punches, 1), 0);
  if v_idx = 0 then return new; end if;

  v_last_ts := v_punches[v_idx];
  v_punch_time := date_trunc('minute', (v_last_ts at time zone 'Asia/Baghdad')::time)::time;

  perform set_config('app.trusted_leave_rpc', 'true', true);

  for v_req in
    select * from public.leave_requests
    where user_id = new.employee_id
      and leave_type = 'time_off'
      and start_date = v_day
      and status in ('approved', 'pending')
      and coalesce(cancellation_status, '') <> 'approved'
      and leave_start_time is not null
      and leave_end_time is not null
    order by leave_start_time asc
    for update
  loop
    -- A) بداية الدوام (shift_start) عند البصمة الأولى
    if v_req.time_off_subtype = 'shift_start' and v_idx = 1 then
      if v_punch_time <= v_req.leave_start_time then
        update public.leave_requests
        set status = 'canceled', cancellation_status = 'approved', time_duration_minutes = 0,
            cancellation_reason = 'تثبيت الحضور قبل بداية الإجازة الزمنية'
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'cancel_before_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, 0, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
        v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
        v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
        v_cleaned_notes := coalesce(new.notes, '');
        if v_cleaned_notes not like '%تأخير عودة من الزمنية%' then
          v_cleaned_notes := nullif(btrim(v_cleaned_notes || ' | ' || v_note_tag, ' |'), '');
          update public.attendance_records set notes = v_cleaned_notes, status = 'late' where id = new.id;
        end if;
        perform public.tof_create_inquiry_draft(
          new.employee_id, v_day, 'time_off_late_return', v_req.id,
          v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_late_mins,
          'العودة المتأخرة من الزمنية'
        );
      end if;

    -- B) نهاية الدوام (shift_end)
    elsif v_req.time_off_subtype = 'shift_end' then
      if v_idx = 2 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time < (v_req.leave_start_time - interval '5 minutes')::time and v_req.status = 'approved' then
          v_early_mins := greatest(1, floor(extract(epoch from (v_req.leave_start_time - v_punch_time)) / 60)::int);
          v_note_tag := format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins);
          if coalesce(new.notes, '') not like '%خروج مبكر قبل الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_early_exit', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_early_mins,
            'الخروج المبكر قبل موعد الإجازة الزمنية'
          );
        end if;
      elsif v_idx >= 3 and v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set time_off_subtype = 'mid_shift', leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'convert_end_to_mid', 'shift_end', 'mid_shift', v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;
      end if;

    -- C) وسط الدوام (mid_shift)
    elsif v_req.time_off_subtype = 'mid_shift' then
      if v_idx = 2 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time < (v_req.leave_start_time - interval '5 minutes')::time and v_req.status = 'approved' then
          v_early_mins := greatest(1, floor(extract(epoch from (v_req.leave_start_time - v_punch_time)) / 60)::int);
          v_note_tag := format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins);
          if coalesce(new.notes, '') not like '%خروج مبكر قبل الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_early_exit', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_early_mins,
            'الخروج المبكر قبل موعد الإجازة الزمنية'
          );
        end if;
      elsif v_idx = 3 then
        if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;

        elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
          v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
          v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
          if coalesce(new.notes, '') not like '%تأخير عودة من الزمنية%' then
            update public.attendance_records
            set notes = nullif(btrim(coalesce(notes, '') || ' | ' || v_note_tag, ' |'), '')
            where id = new.id;
          end if;
          perform public.tof_create_inquiry_draft(
            new.employee_id, v_day, 'time_off_late_return', v_req.id,
            v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_late_mins,
            'العودة المتأخرة من الزمنية'
          );
        end if;
      end if;
    end if;
  end loop;

  return new;
end;
$$;
revoke all on function public.tof_on_punch_trigger() from public, anon, authenticated;

drop trigger if exists zz_tof_on_punch on public.attendance_records;
create trigger zz_tof_on_punch
  after insert or update of check_in, check_out, time_leave_out, time_leave_return, raw_punches
  on public.attendance_records
  for each row execute function public.tof_on_punch_trigger();

notify pgrst, 'reload schema';
commit;
