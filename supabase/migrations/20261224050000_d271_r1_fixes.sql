-- D271-R1 / BE-LEV-02 — حزمة التصحيح والتعزيز الشاملة (قرار المايسترو المعدّل بتوجيهات المالك)
-- 1) الصفة الجديدة 'director' لمدير المديرية حصراً (get_my_admin_role + tof_is_director + ترقية مدير مديرية كربلاء + السياسات والدوال الحساسة)
-- 2) إصلاح tof_resolve_approvers لمعاون مدير المديرية (بصرف النظر عن profiles.department_id)
-- 3) المحاكمة على مرحلتين: تأجيل الاستيضاحات لما بعد منتصف الليل + حماية D222 لبصمات التواجد الوسطى
-- 4) مهلة 24 ساعة تبدأ من 10:30 صباح يوم العمل التالي للمخالفة (tof_calc_inquiry_window)
-- 5) الأثر الرجعي ينظف الملاحظات ويحفظ سجل الاستيضاح وتاريخه دون حذفه (resolved_by_leave_id)
-- 6) عزل المحافظات التام + AAL2 في tof_inquiry_send و tof_inquiry_ack
begin;
set local lock_timeout = '3s';

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. الصفة الجديدة 'director' لمدير المديرية حصراً
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.get_my_admin_role()
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select case
    when admin_role = 'it_supervisor' then 'developer'
    when admin_role = 'director' then 'general'
    else admin_role
  end
  from public.profiles where id = auth.uid();
$function$;

create or replace function public.tof_is_director(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select case when p_uid is null then false else exists (
    select 1 from public.profiles p
    where p.id = p_uid and coalesce(p.admin_role, '') = 'director'
  ) end;
$$;
revoke all on function public.tof_is_director(uuid) from public, anon, authenticated;

-- ترقية مدير مديرية كربلاء الفعلي فقط إلى 'director' (دون المعاون ولا بابل)
update public.profiles p
set admin_role = 'director', role = 'admin'
from public.departments d
where d.manager_id = p.id
  and btrim(d.name::text) = 'مدير المديرية'
  and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
    = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
  and coalesce(p.admin_role, '') is distinct from 'director';

-- تحديث supervision_reason لدعم 'director'
create or replace function public.supervision_reason(emp uuid)
returns text
language sql
stable
security definer
set search_path to 'pg_catalog'
as $function$
  select coalesce(
    case p.admin_role
      when 'developer' then 'مطوّر النظام'
      when 'hr' then 'إشراف إدارة الموظفين'
      when 'director' then 'مدير المديرية'
      when 'general' then 'الإشراف العام'
      when 'finance' then 'إشراف المالية'
      when 'biometric' then 'إشراف البصمة'
      when 'media' then 'إشراف الإعلام'
      when 'capacities' then 'إشراف السعات'
      when 'it_supervisor' then 'إشراف تقنية المعلومات'
    end,
    case when p.role = 'admin' or nullif(trim(p.admin_role), '') is not null then 'إشراف التطبيق' end,
    case when p.is_training_supervisor then 'إشراف التدريب'
         when p.has_kiosk_access then 'إشراف البصمة البايومترية' end
  )
  from public.profiles p where p.id = emp and p.role in ('admin', 'user');
$function$;

-- تحديث protect_profile_privileged_columns لدعم 'director'
create or replace function public.protect_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_actor_id uuid := auth.uid();
    v_actor_base_role text;
    v_actor_role text;
    v_actor_gov text;
    v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
    v_trusted_schedule_rpc boolean := (coalesce(current_setting('app.trusted_schedule_rpc', true), '') = 'true');
    v_trusted_password_rpc boolean := (coalesce(current_setting('app.trusted_password_rpc', true), '') = 'true');
begin
    if tg_op = 'UPDATE' and public.is_attendance_exempt(old.administrative_status,
         old.admin_status_detachment_date, (now() at time zone 'Asia/Baghdad')::date)
       and (new.administrative_status is distinct from old.administrative_status or
            new.admin_status_detachment_date is distinct from old.admin_status_detachment_date)
       and not (new.administrative_status is not distinct from 'deceased'
         and old.administrative_status <> 'deceased' and new.admin_status_detachment_date is not null
         and new.admin_status_detachment_date <= (now() at time zone 'Asia/Baghdad')::date)
       and not (new.administrative_status = old.administrative_status is true
         and old.admin_status_detachment_date is null and new.admin_status_detachment_date is not null
         and new.admin_status_detachment_date <= (now() at time zone 'Asia/Baghdad')::date)
    then
      if old.administrative_status = 'deceased' or new.administrative_status is not null
         or new.admin_status_detachment_date is not null or new.admin_status_entity is not null
         or new.admin_status_order_number is not null or new.admin_status_order_date is not null
         or not exists (
           select from public.hr_movement_requests r where r.user_id = old.id
             and r.reason_type = 'admin_resumption' and r.status = 'approved_for_print'
             and r.finance_reviewer_id = v_actor_id and r.finance_reviewed_at = statement_timestamp()
             and r.effective_date = new.admin_status_return_date and r.governorate = old.governorate
         )
      then raise exception 'لا يمكن إنهاء الإعفاء أو تعديل بدايته إلا بمباشرة معتمدة' using errcode = '42501'; end if;
    elsif v_actor_id is not null and v_jwt_role <> 'service_role' and
        ((tg_op = 'INSERT' and new.administrative_status is not null) or
         (tg_op = 'UPDATE' and row(new.administrative_status, new.admin_status_detachment_date, new.admin_status_entity, new.admin_status_order_number, new.admin_status_order_date)
         is distinct from row(old.administrative_status, old.admin_status_detachment_date, old.admin_status_entity, old.admin_status_order_number, old.admin_status_order_date)))
        and not exists (select from public.profiles a where a.id = v_actor_id and a.role = 'admin'
          and (a.admin_role in ('developer', 'general', 'director', 'it_supervisor') or (a.admin_role = 'hr' and a.governorate = new.governorate)))
    then raise exception 'غير مصرح بتعديل الحالة الإدارية' using errcode = '42501'; end if;

    if v_actor_id is null or v_jwt_role = 'service_role' then
        return new;
    end if;

    if tg_op = 'UPDATE' and v_trusted_password_rpc and old.id = v_actor_id then
        if (
            new.role is not distinct from old.role
            and new.admin_role is not distinct from old.admin_role
            and new.governorate is not distinct from old.governorate
            and new.has_attendance_access is not distinct from old.has_attendance_access
            and new.has_kiosk_access is not distinct from old.has_kiosk_access
            and new.has_printer_access is not distinct from old.has_printer_access
            and new.is_printer_operator is not distinct from old.is_printer_operator
            and new.has_capacities_access is not distinct from old.has_capacities_access
            and new.can_access_promotion is not distinct from old.can_access_promotion
            and new.can_view_requests is not distinct from old.can_view_requests
            and new.is_promotion_lecturer is not distinct from old.is_promotion_lecturer
            and new.is_training_supervisor is not distinct from old.is_training_supervisor
            and new.job_number is not distinct from old.job_number
            and new.username is not distinct from old.username
            and new.email is not distinct from old.email
            and new.department_id is not distinct from old.department_id
            and new.work_schedule_id is not distinct from old.work_schedule_id
            and new.is_retired is not distinct from old.is_retired
            and new.primary_device_id is not distinct from old.primary_device_id
        ) then
            return new;
        end if;
    end if;

    select
        role,
        case when admin_role = 'it_supervisor' then 'developer'
             when admin_role = 'director' then 'general'
             else admin_role end,
        governorate
    into v_actor_base_role, v_actor_role, v_actor_gov
    from public.profiles
    where id = v_actor_id;

    if coalesce(v_actor_base_role, '') in ('kiosk', 'visitor') then
        raise exception 'Service accounts are not authorized to modify profiles' using errcode = '42501';
    end if;

    if tg_op = 'INSERT' then
        if v_actor_role not in ('developer', 'general', 'hr') then
            raise exception 'Unauthorized profile creation' using errcode = '42501';
        end if;
        if v_actor_role not in ('developer', 'general') and (new.role = 'admin' or new.admin_role is not null) then
            raise exception 'Unauthorized assignment of administrative role' using errcode = '42501';
        end if;
        return new;
    end if;

    if v_actor_role is null or v_actor_role not in ('developer', 'general', 'hr', 'biometric', 'hr_supervisor', 'attendance_supervisor') then
        if (
            new.role is not distinct from old.role
            and new.admin_role is not distinct from old.admin_role
            and new.governorate is not distinct from old.governorate
            and new.has_attendance_access is not distinct from old.has_attendance_access
            and new.has_kiosk_access is not distinct from old.has_kiosk_access
            and new.has_printer_access is not distinct from old.has_printer_access
            and new.is_printer_operator is not distinct from old.is_printer_operator
            and new.has_capacities_access is not distinct from old.has_capacities_access
            and new.can_access_promotion is not distinct from old.can_access_promotion
            and new.can_view_requests is not distinct from old.can_view_requests
            and new.is_promotion_lecturer is not distinct from old.is_promotion_lecturer
            and new.is_training_supervisor is not distinct from old.is_training_supervisor
            and new.job_number is not distinct from old.job_number
            and new.username is not distinct from old.username
            and new.email is not distinct from old.email
            and new.password is not distinct from old.password
            and new.password_hash is not distinct from old.password_hash
            and new.department_id is not distinct from old.department_id
            and new.is_retired is not distinct from old.is_retired
            and new.auth_revoked_at is not distinct from old.auth_revoked_at
            and not (new.primary_device_id is distinct from old.primary_device_id and old.primary_device_id is not null)
            and new.work_schedule_id is distinct from old.work_schedule_id
            and v_trusted_schedule_rpc
            and old.department_id is not null
            and public.is_department_supervisor(old.department_id)
        ) then
            return new;
        end if;

        if (
            new.role is distinct from old.role
            or new.admin_role is distinct from old.admin_role
            or new.governorate is distinct from old.governorate
            or new.has_attendance_access is distinct from old.has_attendance_access
            or new.has_kiosk_access is distinct from old.has_kiosk_access
            or new.has_printer_access is distinct from old.has_printer_access
            or new.is_printer_operator is distinct from old.is_printer_operator
            or new.has_capacities_access is distinct from old.has_capacities_access
            or new.can_access_promotion is distinct from old.can_access_promotion
            or new.can_view_requests is distinct from old.can_view_requests
            or new.is_promotion_lecturer is distinct from old.is_promotion_lecturer
            or new.is_training_supervisor is distinct from old.is_training_supervisor
            or new.job_number is distinct from old.job_number
            or new.username is distinct from old.username
            or new.email is distinct from old.email
            or new.password is distinct from old.password
            or new.password_hash is distinct from old.password_hash
            or new.department_id is distinct from old.department_id
            or new.work_schedule_id is distinct from old.work_schedule_id
            or new.is_retired is distinct from old.is_retired
            or new.auth_revoked_at is distinct from old.auth_revoked_at
            or (new.primary_device_id is distinct from old.primary_device_id and old.primary_device_id is not null)
        ) then
            raise exception 'Unauthorized modification of protected profile fields' using errcode = '42501';
        end if;
    elsif v_actor_role not in ('developer', 'general') then
        if (
            (new.admin_role is distinct from old.admin_role and new.admin_role is not null)
            or (new.role = 'admin' and old.role is distinct from 'admin')
            or (new.governorate is distinct from old.governorate)
            or (new.auth_revoked_at is distinct from old.auth_revoked_at)
        ) then
            raise exception 'Unauthorized elevation of administrative privileges or governorate' using errcode = '42501';
        end if;
        if v_actor_gov is not null and old.governorate is distinct from v_actor_gov then
            raise exception 'Cross-governorate profile modification is forbidden' using errcode = '42501';
        end if;
    end if;

    return new;
end;
$function$;

-- تحديث السياسات المباشرة الـ 17 لتشمل 'director' بجانب 'general'
do $$
declare
  v_pol record;
  v_roles text;
  v_qual text;
  v_chk text;
  v_sql text;
begin
  for v_pol in
    select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') like '%''general''%' or coalesce(with_check, '') like '%''general''%')
      and coalesce(qual, '') not like '%''director''%'
      and coalesce(with_check, '') not like '%''director''%'
      and coalesce(qual, '') not like '%get_my_admin_role%'
      and coalesce(with_check, '') not like '%get_my_admin_role%'
  loop
    select string_agg(quote_ident(r), ', ') into v_roles from unnest(v_pol.roles) as r;
    v_qual := v_pol.qual;
    v_chk  := v_pol.with_check;
    if v_qual is not null then
      v_qual := regexp_replace(v_qual, '=\s*''general''(::text)?', 'IN (''general'', ''director'')', 'g');
      if v_qual not like '%''director''%' then
        v_qual := replace(v_qual, '''general''', '''general'', ''director''');
      end if;
    end if;
    if v_chk is not null then
      v_chk := regexp_replace(v_chk, '=\s*''general''(::text)?', 'IN (''general'', ''director'')', 'g');
      if v_chk not like '%''director''%' then
        v_chk := replace(v_chk, '''general''', '''general'', ''director''');
      end if;
    end if;

    execute format('drop policy if exists %I on %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
    v_sql := format('create policy %I on %I.%I as %s for %s to %s',
      v_pol.policyname, v_pol.schemaname, v_pol.tablename,
      lower(v_pol.permissive), v_pol.cmd, coalesce(v_roles, 'public'));
    if v_qual is not null then
      v_sql := v_sql || ' using (' || v_qual || ')';
    end if;
    if v_chk is not null then
      v_sql := v_sql || ' with check (' || v_chk || ')';
    end if;
    execute v_sql;
  end loop;
end $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. إصلاح tof_resolve_approvers لمعاون مدير المديرية
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.tof_resolve_approvers(p_uid uuid)
returns table(lead_id uuid, alternate_id uuid, anchor_label text, anchor_dept_id uuid, is_director boolean)
language plpgsql
stable
security definer
set search_path to 'pg_catalog'
as $$
declare
  v_gov text;
  v_dept_id uuid;
  v_is_assistant boolean := false;
  v_assistant_dep uuid;
  v_assistant_dept_id uuid;
  v_dir_mgr uuid;
  v_chosen record;
  v_lead uuid;
  v_alt uuid;
begin
  if p_uid is null then
    return;
  end if;

  if public.tof_is_director(p_uid) then
    lead_id := null;
    alternate_id := null;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := null;
    is_director := true;
    return next;
    return;
  end if;

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), department_id
    into v_gov, v_dept_id
  from public.profiles
  where id = p_uid;

  if not found then
    return;
  end if;

  -- حالة 1: هل مقدم الطلب هو معاون مدير المديرية (عبر manager_id بصرف النظر عن profiles.department_id)؟
  select true,
         d.id,
         case when b.id is not null and b.id <> p_uid then b.id end
    into v_is_assistant, v_assistant_dept_id, v_assistant_dep
  from public.departments d
  left join public.profiles b
    on b.id = d.deputy_manager_id
   and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
   and b.is_retired is not true
   and coalesce(b.administrative_status, '') = ''
   and b.role not in ('visitor', 'kiosk')
  where btrim(d.name::text) = 'معاون مدير المديرية'
    and d.manager_id = p_uid
    and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
  limit 1;

  if coalesce(v_is_assistant, false) then
    select m.id into v_dir_mgr
    from public.departments d
    join public.profiles m
      on m.id = d.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    where btrim(d.name::text) = 'مدير المديرية'
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    limit 1;

    lead_id := coalesce(v_dir_mgr, v_assistant_dep);
    alternate_id := case when v_dir_mgr is not null and v_assistant_dep is not null and v_assistant_dep <> v_dir_mgr then v_assistant_dep end;
    anchor_label := 'مدير المديرية';
    anchor_dept_id := v_assistant_dept_id;
    is_director := false;
    if lead_id is not null then
      return next;
    end if;
    return;
  end if;

  if v_dept_id is null then
    return;
  end if;

  -- حالة 2: وحدة / شعبة / شعبة رئيسية / مجمع / قسم
  with recursive path as (
    select d.id, d.name::text as dname, d.parent_id, d.manager_id, d.deputy_manager_id, d.governorate,
           1 as depth, array[d.id] as seen
    from public.departments d
    where d.id = v_dept_id
      and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = v_gov
    union all
    select pd.id, pd.name::text, pd.parent_id, pd.manager_id, pd.deputy_manager_id, pd.governorate,
           t.depth + 1, t.seen || pd.id
    from path t
    join public.departments pd on pd.id = t.parent_id
     and coalesce(nullif(btrim(pd.governorate), ''), 'karbala') = v_gov
    where not pd.id = any(t.seen)
  ),
  enriched as (
    select p.id, p.dname, p.parent_id, btrim(par.name::text) as pname, p.manager_id as raw_mgr, p.depth,
           case when m.id is not null and m.id <> p_uid then m.id end as act_mgr,
           case when b.id is not null and b.id <> p_uid then b.id end as act_dep
    from path p
    left join public.departments par on par.id = p.parent_id
    left join public.profiles m
      on m.id = p.manager_id
     and coalesce(nullif(btrim(m.governorate), ''), 'karbala') = v_gov
     and m.is_retired is not true
     and coalesce(m.administrative_status, '') = ''
     and m.role not in ('visitor', 'kiosk')
    left join public.profiles b
      on b.id = p.deputy_manager_id
     and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
     and b.is_retired is not true
     and coalesce(b.administrative_status, '') = ''
     and b.role not in ('visitor', 'kiosk')
  ),
  anchor as (
    select min(depth) as d0
    from enriched
    where btrim(dname) like 'قسم%'
       or parent_id is null
       or pname in ('معاون مدير المديرية', 'مدير المديرية')
  )
  select e.*
    into v_chosen
  from enriched e, anchor a
  where e.depth >= coalesce(a.d0, 1)
    and not (e.depth = coalesce(a.d0, 1) and e.raw_mgr = p_uid)
    and (e.act_mgr is not null or e.act_dep is not null)
  order by e.depth asc
  limit 1;

  if not found then
    return;
  end if;

  v_lead := coalesce(v_chosen.act_mgr, v_chosen.act_dep);
  v_alt  := case when v_chosen.act_mgr is not null and v_chosen.act_dep is not null and v_chosen.act_dep <> v_chosen.act_mgr
                 then v_chosen.act_dep else null end;

  lead_id := v_lead;
  alternate_id := v_alt;
  anchor_label := btrim(v_chosen.dname);
  anchor_dept_id := v_chosen.id;
  is_director := false;
  return next;
end;
$$;
revoke all on function public.tof_resolve_approvers(uuid) from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. نافذة مهلة 24 ساعة (10:30 صباح اليوم التالي -> 10:30 الذي بعده) وحفظ الاستيضاح
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.attendance_inquiries
  add column if not exists countdown_start_at timestamptz,
  add column if not exists resolved_by_leave_id uuid references public.leave_requests(id) on delete set null,
  add column if not exists resolved_by_leave_at timestamptz;

drop function if exists public.tof_calc_inquiry_window(date);
create or replace function public.tof_calc_inquiry_window(p_issue_date date)
returns table(countdown_start_at timestamptz, deadline_at timestamptz)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_day1 date;
  v_day2 date;
begin
  v_day1 := public.get_next_official_work_day(p_issue_date);
  v_day2 := public.get_next_official_work_day(v_day1);
  countdown_start_at := ((v_day1::timestamp + time '10:30:00') at time zone 'Asia/Baghdad');
  deadline_at        := ((v_day2::timestamp + time '10:30:00') at time zone 'Asia/Baghdad');
  return next;
end;
$$;
revoke all on function public.tof_calc_inquiry_window(date) from public, anon, authenticated;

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
  v_win record;
begin
  if p_emp_id is null or public.tof_is_director(p_emp_id) then
    return null;
  end if;

  select full_name, coalesce(nullif(btrim(governorate), ''), 'karbala')
    into v_emp_name, v_gov
  from public.profiles where id = p_emp_id;
  if not found then return null; end if;

  v_admin_id := public.tof_find_inquiry_admin(p_emp_id);
  select * into v_win from public.tof_calc_inquiry_window(p_date);

  insert into public.attendance_inquiries (
    employee_id, governorate, record_date, source, source_request_id,
    planned_start, planned_end, actual_time, violation_minutes, reason_text,
    admin_recipient_id, countdown_start_at, deadline_at, status
  )
  values (
    p_emp_id, v_gov, p_date, p_source, p_req_id,
    p_planned_start, p_planned_end, p_actual_time, greatest(1, coalesce(p_violation_mins, 1)),
    p_reason_text, v_admin_id, v_win.countdown_start_at, v_win.deadline_at, 'draft'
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
        'source', p_source, 'status', 'draft',
        'countdown_start_at', v_win.countdown_start_at, 'deadline_at', v_win.deadline_at
      ),
      now()
    );
  else
    select * into v_app from public.tof_resolve_approvers(p_emp_id) limit 1;
    if v_app.lead_id is not null then
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
      values (
        v_app.lead_id, p_emp_id, 'tof_inquiry_draft',
        'استيضاح معلق (لا يوجد إداري معيّن للتشكيل)',
        v_msg, false,
        jsonb_build_object('inquiry_id', v_inq_id, 'role', 'admin', 'employee_id', p_emp_id,
          'employee_name', v_emp_name, 'record_date', p_date::text, 'source', p_source, 'missing_admin', true,
          'countdown_start_at', v_win.countdown_start_at, 'deadline_at', v_win.deadline_at),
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

-- تحديث tof_inquiry_send (AAL2 + عزل المحافظات + مهلة 10:30->10:30)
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
  v_win record;
  v_deadline timestamptz;
  v_emp_msg text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform public.core_require_aal2_if_enrolled();

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  if coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov
     and v_caller_role not in ('developer', 'it_supervisor') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if v_inq.admin_recipient_id is not null and v_inq.admin_recipient_id <> v_uid
     and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
    return jsonb_build_object('success', false, 'message', 'فقط إداري التشكيل المعيّن يملك إرسال هذا الاستيضاح');
  end if;

  if v_inq.admin_recipient_id is null and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
    select * into v_app from public.tof_resolve_approvers(v_inq.employee_id) limit 1;
    if v_uid is distinct from v_app.lead_id and v_uid is distinct from v_app.alternate_id then
      return jsonb_build_object('success', false, 'message', 'غير مصرح لك بإرسال هذا الاستيضاح');
    end if;
  end if;

  if v_inq.status <> 'draft' then
    return jsonb_build_object('success', false, 'message', 'تم إرسال هذا الاستيضاح مسبقاً');
  end if;

  select * into v_win from public.tof_calc_inquiry_window(v_inq.record_date);
  if now() > v_win.countdown_start_at then
    v_deadline := greatest(v_win.deadline_at, now() + interval '24 hours');
  else
    v_deadline := v_win.deadline_at;
  end if;

  update public.attendance_inquiries
  set status = 'sent',
      issued_by = v_uid,
      issued_at = now(),
      countdown_start_at = v_win.countdown_start_at,
      deadline_at = v_deadline
  where id = p_inquiry_id;

  update public.system_notifications
  set is_read = true
  where type = 'tof_inquiry_draft'
    and metadata->>'inquiry_id' = p_inquiry_id::text
    and is_read = false;

  v_emp_msg := format('بسبب %s في يوم %s، يرجى ذكر السبب وإرساله خلال 24 ساعة (تنتهي المهلة في %s الساعة 10:30 صباحاً).',
    v_inq.reason_text,
    v_inq.record_date::text,
    to_char((v_deadline at time zone 'Asia/Baghdad')::date, 'YYYY-MM-DD'));

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values (
    v_inq.employee_id, v_uid, 'tof_inquiry_request',
    'استيضاح إداري — يرجى الرد خلال 24 ساعة',
    v_emp_msg, false,
    jsonb_build_object(
      'inquiry_id', p_inquiry_id, 'role', 'employee',
      'countdown_start_at', v_win.countdown_start_at,
      'deadline_at', v_deadline, 'max_length', 256,
      'record_date', v_inq.record_date::text, 'source', v_inq.source
    ),
    now()
  );

  return jsonb_build_object(
    'success', true,
    'employee_id', v_inq.employee_id,
    'countdown_start_at', v_win.countdown_start_at,
    'deadline_at', v_deadline
  );
end;
$$;
revoke all on function public.tof_inquiry_send(uuid) from public, anon;
grant execute on function public.tof_inquiry_send(uuid) to authenticated;

-- تحديث tof_inquiry_answer لإرجاع المعرفات اللازمة للـ Push ضمن نفس المحافظة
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
  v_bio_ids uuid[] := '{}';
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
    v_bio_ids := array_append(v_bio_ids, v_bio.id);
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

  return jsonb_build_object(
    'success', true,
    'admin_recipient_id', v_admin_target,
    'biometric_ids', v_bio_ids,
    'employee_name', v_emp_name
  );
end;
$$;
revoke all on function public.tof_inquiry_answer(uuid, text) from public, anon;
grant execute on function public.tof_inquiry_answer(uuid, text) to authenticated;

-- تحديث tof_inquiry_ack (AAL2 + عزل المحافظات التام في فرع admin أيضاً)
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

  perform public.core_require_aal2_if_enrolled();

  select coalesce(nullif(btrim(governorate), ''), 'karbala'), coalesce(admin_role, '')
    into v_caller_gov, v_caller_role
  from public.profiles where id = v_uid;

  select * into v_inq from public.attendance_inquiries where id = p_inquiry_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'الاستيضاح غير موجود');
  end if;

  -- عزل المحافظات التام لكلا الدورين
  if v_caller_role not in ('developer', 'it_supervisor')
     and coalesce(nullif(btrim(v_inq.governorate), ''), 'karbala') <> v_caller_gov then
    raise exception 'Forbidden' using errcode = '42501';
  end if;

  if p_role = 'admin' then
    if v_uid is distinct from v_inq.issued_by and v_uid is distinct from v_inq.admin_recipient_id
       and v_caller_role not in ('developer', 'it_supervisor', 'general', 'director') then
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
    if v_caller_role not in ('biometric', 'attendance_supervisor', 'general', 'director', 'developer', 'it_supervisor') then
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

-- تحديث tof_escalate_overdue: لا يصعّد الاستيضاحات التي حُلّ يومها بإجازة لاحقة مع بقاء سجلها محفوظاً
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
      and resolved_by_leave_id is null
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

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. الأثر الرجعي ينظف الملاحظات ويحفظ الاستيضاح (reconcile_morning_leave)
-- ═══════════════════════════════════════════════════════════════════════════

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
  fix_mid boolean;
  late_from_tl boolean;
  v_late_mins int;
  cleaned text;
  v_is_full_day boolean;
begin
  select * into l from public.leave_requests where id = p_request and status = 'approved';
  if not found or l.leave_type not in ('time_off', 'time_leave', 'dispatch', 'regular', 'long_regular', 'sick') then
    return;
  end if;

  v_is_full_day := l.leave_type in ('dispatch', 'regular', 'long_regular', 'sick');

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
    fix_start := v_is_full_day
      or (l.time_off_subtype = 'shift_start' and l.leave_end_time is not null and rec.tin <= l.leave_end_time + interval '5 minutes');
    fix_end := v_is_full_day
      or (l.time_off_subtype = 'shift_end' and l.leave_start_time is not null and rec.tout is not null
          and rec.tout >= l.leave_start_time - interval '5 minutes'
          and (rec.check_out at time zone 'Asia/Baghdad')::date = rec.day);
    fix_mid := v_is_full_day or (l.time_off_subtype = 'mid_shift');
    late_from_tl := (not v_is_full_day and l.time_off_subtype = 'shift_start'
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

    if fix_mid then
      cleaned := regexp_replace(cleaned, 'عودة متأخرة من الزمنية [(][^)]*[)]', '', 'g');
      if v_is_full_day then
        cleaned := regexp_replace(cleaned, 'تأخير عودة من الزمنية [(][^)]*[)]', '', 'g');
        cleaned := regexp_replace(cleaned, 'خروج مبكر قبل الزمنية [(][^)]*[)]', '', 'g');
      end if;
    end if;

    cleaned := nullif(btrim(regexp_replace(cleaned, '(\s*\|\s*)+', ' | ', 'g'), ' |'), '');

    if cleaned is distinct from rec.notes then
      update public.attendance_records
      set notes = cleaned,
          status = case
            when (fix_end and rec.status = 'early_leave') or (fix_start and rec.status = 'late') or v_is_full_day then
              case
                when coalesce(cleaned, '') like '%مغادرة مبكرة (%' or coalesce(cleaned, '') like '%خروج مبكر قبل الزمنية (%' then 'early_leave'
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
      and ((fix_end and type in ('attendance_morning_early_leave', 'attendance_time_leave_early_exit'))
        or (fix_start and type in ('attendance_morning_late', 'attendance_morning_delay', 'attendance_time_leave_late_return')));

    -- حفظ الاستيضاحات المرسلة/المجابة دون حذف أو طمس؛ وتلغى المسودات غير المرسلة فقط
    if to_regclass('public.attendance_inquiries') is not null and (fix_start or fix_end or fix_mid) then
      update public.attendance_inquiries
      set status = case when status = 'draft' then 'canceled' else status end,
          resolved_by_leave_id = coalesce(resolved_by_leave_id, l.id),
          resolved_by_leave_at = coalesce(resolved_by_leave_at, now())
      where employee_id = l.user_id
        and record_date = rec.day
        and ((fix_start and source in ('morning_late', 'time_off_late_return'))
          or (fix_end and source in ('morning_early_leave', 'time_off_early_exit'))
          or (fix_mid and source in ('time_off_late_return', 'time_off_early_exit')));
    end if;
  end loop;
end $function$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. إعادة هندسة tof_on_punch_trigger (حماية D222 + تأجيل الاستيضاحات لنهاية اليوم)
-- ═══════════════════════════════════════════════════════════════════════════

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
  v_note_tag text;
  v_cleaned_notes text;
  v_has_active boolean;
  v_prev_shrink timestamptz;
begin
  if new.employee_id is null then return new; end if;
  if public.tof_is_director(new.employee_id) then return new; end if;

  v_day := coalesce((new.check_in at time zone 'Asia/Baghdad')::date, (new.created_at at time zone 'Asia/Baghdad')::date);
  if v_day is null then return new; end if;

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
    -- A) بداية الدوام (shift_start) على البصمة الأولى فقط (check_in)
    if v_req.time_off_subtype = 'shift_start' and v_idx = 1 then
      if v_punch_time <= v_req.leave_start_time then
        update public.leave_requests
        set status = 'canceled', cancellation_status = 'approved', time_duration_minutes = 0,
            cancellation_reason = 'تثبيت الحضور قبل بداية الإجازة الزمنية'
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'cancel_before_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, 0, v_last_ts)
        on conflict do nothing;

        insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
        values (new.employee_id, new.employee_id, 'tof_auto_adjusted',
          'تم إلغاء الإجازة الزمنية تلقائياً',
          format('تم تسجيل حضورك الساعة %s قبل بداية الإجازة الزمنية (%s)، فأُلغي الطلب تلقائياً لعدم الحاجة.', to_char(v_punch_time, 'HH24:MI'), to_char(v_req.leave_start_time, 'HH24:MI')),
          false, jsonb_build_object('request_id', v_req.id, 'record_date', v_day::text), now());

      elsif v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
        update public.leave_requests
        set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
        where id = v_req.id;

        insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
        values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
        on conflict do nothing;

      elsif v_punch_time > (v_req.leave_end_time + interval '5 minutes')::time and v_req.status = 'approved' then
        -- ملاحظة مبدئية فقط أثناء اليوم؛ الاستيضاح يُؤجّل للمحاكمة الليلية
        v_late_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_end_time)) / 60)::int);
        v_note_tag := format('تأخير عودة من الزمنية (%s دقيقة)', v_late_mins);
        v_cleaned_notes := coalesce(new.notes, '');
        if v_cleaned_notes not like '%تأخير عودة من الزمنية%' then
          v_cleaned_notes := nullif(btrim(v_cleaned_notes || ' | ' || v_note_tag, ' |'), '');
          update public.attendance_records set notes = v_cleaned_notes, status = 'late' where id = new.id;
        end if;
      end if;

    -- B) نهاية الدوام (shift_end): تقليص أو تحويل عند البصمة داخل النافذة فقط (حماية D222)
    elsif v_req.time_off_subtype = 'shift_end' and v_idx >= 2 then
      if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        select max(punch_time) into v_prev_shrink
        from public.tof_request_adjustments
        where request_id = v_req.id and action_kind = 'shrink_start';

        if v_prev_shrink is null then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        elsif v_last_ts > v_prev_shrink + interval '3 minutes' then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set time_off_subtype = 'mid_shift', leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'convert_end_to_mid', 'shift_end', 'mid_shift', v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        end if;
      end if;

    -- C) وسط الدوام (mid_shift): تقليص داخل النافذة فقط (والاستيضاح في المحاكمة الليلية)
    elsif v_req.time_off_subtype = 'mid_shift' and v_idx >= 2 then
      if v_punch_time > v_req.leave_start_time and v_punch_time < v_req.leave_end_time then
        select max(punch_time) into v_prev_shrink
        from public.tof_request_adjustments
        where request_id = v_req.id and action_kind = 'shrink_start';

        if v_prev_shrink is null then
          v_new_mins := greatest(1, floor(extract(epoch from (v_req.leave_end_time - v_punch_time)) / 60)::int);
          update public.leave_requests
          set leave_start_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_start', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_punch_time, v_req.leave_end_time, v_req.leave_end_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        elsif v_last_ts > v_prev_shrink + interval '3 minutes' then
          v_new_mins := greatest(1, floor(extract(epoch from (v_punch_time - v_req.leave_start_time)) / 60)::int);
          update public.leave_requests
          set leave_end_time = v_punch_time, time_duration_minutes = v_new_mins
          where id = v_req.id;

          insert into public.tof_request_adjustments(request_id, user_id, governorate, attendance_record_id, action_kind, old_subtype, new_subtype, old_start_time, new_start_time, old_end_time, new_end_time, old_minutes, new_minutes, punch_time)
          values (v_req.id, new.employee_id, v_gov, new.id, 'shrink_end', v_req.time_off_subtype, v_req.time_off_subtype, v_req.leave_start_time, v_req.leave_start_time, v_req.leave_end_time, v_punch_time, v_req.time_duration_minutes, v_new_mins, v_last_ts)
          on conflict do nothing;
        end if;
      end if;
    end if;
  end loop;

  return new;
end;
$$;
revoke all on function public.tof_on_punch_trigger() from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. ترقية evaluate_morning_shift_daily_attendance (المحاكمة الليلية وإطلاق الاستيضاحات)
-- ═══════════════════════════════════════════════════════════════════════════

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
  v_tl_start_req public.leave_requests%rowtype;
  v_tl_end_req public.leave_requests%rowtype;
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

      v_tl_start_req := null;
      v_tl_end_req := null;
      select * into v_tl_start_req
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and time_off_subtype = 'shift_start'
        and p_date between start_date and coalesce(end_date, start_date)
      order by leave_end_time desc nulls last limit 1;

      select * into v_tl_end_req
      from public.leave_requests
      where user_id = v_emp.id and status = 'approved' and leave_type in ('time_off', 'time_leave')
        and time_off_subtype = 'shift_end'
        and p_date between start_date and coalesce(end_date, start_date)
      order by leave_start_time asc nulls last limit 1;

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

        if date_trunc('minute', p_date + v_first_time)::time <= (v_on_time_limit + case when v_tl_start_req.id is not null then interval '5 minutes' else interval '0 minutes' end)::time then
          v_on_time_count := v_on_time_count + 1;
        else
          v_delayed_count := v_delayed_count + 1;
          v_eval_type := case when v_tl_start_req.id is not null then 'time_leave_late_return' else 'morning_delay' end;
          v_delay_mins := greatest(1, floor(extract(epoch from (v_first_time - v_on_time_limit)) / 60)::int);

          if v_tl_start_req.id is not null then
            if coalesce(v_att.notes, '') not like '%تأخير عودة من الزمنية%' then
              update public.attendance_records
              set status = 'late',
                  notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('تأخير عودة من الزمنية (%s دقيقة)', v_delay_mins), ' |'), '')
              where id = v_att.id;
            end if;
            perform public.tof_create_inquiry_draft(
              v_emp.id, p_date, 'time_off_late_return', v_tl_start_req.id,
              v_tl_start_req.leave_start_time, v_tl_start_req.leave_end_time, v_first_time, v_delay_mins,
              'العودة المتأخرة من الزمنية'
            );
          else
            v_notif_content := 'لديك تأخير بمقدار (' || v_delay_mins || ' دقيقة) في بداية الدوام ليوم ' ||
              v_date_str || '، وسيصلك استيضاح ورقي من قبل الإدارة، يرجى التوجه لإداري القسم للإجابة عليه بأسرع وقت.';
            if not exists (
              select 1 from public.system_notifications
              where recipient_id = v_emp.id and (metadata->>'record_date') = p_date::text and (metadata->>'eval_type') = v_eval_type
            ) then
              insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
              values (v_emp.id, 'attendance_morning_delay', 'تبليغ استيضاح: تأخير في بداية الدوام', v_notif_content, false,
                jsonb_build_object('type', 'morning_attendance_alert', 'eval_type', v_eval_type, 'record_date', p_date::text, 'delay_minutes', v_delay_mins));
              v_notifications_sent := v_notifications_sent + 1;
            end if;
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
          if date_trunc('minute', p_date + v_last_time)::time < (v_early_leave_limit - case when v_tl_end_req.id is not null then interval '5 minutes' else interval '0 minutes' end)::time then
            v_early_leave_count := v_early_leave_count + 1;
            v_early_mins := greatest(1, floor(extract(epoch from (v_early_leave_limit - v_last_time)) / 60)::int);

            if v_tl_end_req.id is not null then
              if coalesce(v_att.notes, '') not like '%خروج مبكر قبل الزمنية%' then
                update public.attendance_records
                set status = case when status = 'late' then status else 'early_leave' end,
                    notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('خروج مبكر قبل الزمنية (%s دقيقة)', v_early_mins), ' |'), '')
                where id = v_att.id;
              end if;
              perform public.tof_create_inquiry_draft(
                v_emp.id, p_date, 'time_off_early_exit', v_tl_end_req.id,
                v_tl_end_req.leave_start_time, v_tl_end_req.leave_end_time, v_last_time, v_early_mins,
                'الخروج المبكر قبل موعد الإجازة الزمنية'
              );
            else
              v_eval_type := 'morning_early_leave';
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
        end if;

        -- البصمات الوسطى تُدقق في المحاكمة الليلية فقط عند وجود إجازة زمنية معتمدة وسط الدوام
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
              v_mid_out time := ((v_punches_arr[2]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_mid_ret time := ((v_punches_arr[3]->>'time')::timestamptz at time zone 'Asia/Baghdad')::time;
              v_ret_late_mins int;
              v_mid_early_mins int;
            begin
              if v_mid_out < (v_time_leave.leave_start_time::time - interval '5 minutes')::time then
                v_mid_early_mins := greatest(1, floor(extract(epoch from (v_time_leave.leave_start_time::time - v_mid_out)) / 60)::int);
                perform public.tof_create_inquiry_draft(
                  v_emp.id, p_date, 'time_off_early_exit', v_time_leave.id,
                  v_time_leave.leave_start_time, v_time_leave.leave_end_time, v_mid_out, v_mid_early_mins,
                  'الخروج المبكر قبل موعد الإجازة الزمنية'
                );
              end if;
              if v_mid_ret > (v_tl_end + interval '5 minutes')::time and v_mid_ret < v_early_leave_limit then
                v_ret_late_mins := floor(extract(epoch from (v_mid_ret - v_tl_end)) / 60)::int;
                if v_ret_late_mins > 0 then
                  if coalesce(v_att.notes, '') not like '%عودة متأخرة من الزمنية%' then
                    update public.attendance_records
                    set notes = nullif(btrim(coalesce(notes, '') || ' | ' || format('عودة متأخرة من الزمنية (%s دقيقة)', v_ret_late_mins), ' |'), '')
                    where id = v_att.id;
                  end if;
                  perform public.tof_create_inquiry_draft(
                    v_emp.id, p_date, 'time_off_late_return', v_time_leave.id,
                    v_time_leave.leave_start_time, v_time_leave.leave_end_time, v_mid_ret, v_ret_late_mins,
                    'العودة المتأخرة من الزمنية'
                  );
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
