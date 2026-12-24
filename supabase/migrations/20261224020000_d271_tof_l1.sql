-- D271 / BE-LEV-02 — الطبقة L1: الإجازة الزمنية للصباحي والخاص (معزولة ببادئة tof_)
-- 1) أعمدة decided_by و tof_deputy_id وحمايتها في protect_leave_requests_columns
-- 2) توجيه الطلب إلى العقدة المرجعية (القسم أو الشعبة الرئيسية/المجمع المرتبط بالمعاون) وبديلها (A1)
-- 3) قانون إعفاء مدير المديرية (D271-DIR)
-- 4) تقديم خادمي مستقل tof_submit_morning (رفض >120د بلا تحويل تلقائي + دعم الأثر الرجعي A3-ب)
-- 5) تحديث get_deputy_leave_requests و notify_leave_deputy و core_settle_request_approval (نصوص R4/R5)
-- 6) سجل الزمنيات tof_get_my_history وتسميات أصحاب القرار tof_get_decider_labels
begin;
set local lock_timeout = '3s';

-- ── 1. الأعمدة الجديدة وحمايتها ─────────────────────────────────────────────
alter table public.leave_requests
  add column if not exists decided_by uuid references public.profiles(id) on delete set null,
  add column if not exists tof_deputy_id uuid references public.profiles(id) on delete set null;

create or replace function public.protect_leave_requests_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_uid uuid := auth.uid();
    v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
    v_trusted boolean := (coalesce(current_setting('app.trusted_leave_rpc', true), '') = 'true');
    v_admin_role text;
begin
    if v_uid is null or v_jwt_role = 'service_role' or v_trusted then
        return new;
    end if;

    v_admin_role := public.get_my_admin_role();
    if v_admin_role in ('developer', 'general', 'hr', 'hr_supervisor', 'it_supervisor') then
        return new;
    end if;

    if (
        new.user_id is distinct from old.user_id
        or new.status is distinct from old.status
        or new.leave_status is distinct from old.leave_status
        or new.hr_status is distinct from old.hr_status
        or new.finance_status is distinct from old.finance_status
        or new.is_deducted is distinct from old.is_deducted
        or new.days_count is distinct from old.days_count
        or new.unpaid_days is distinct from old.unpaid_days
        or new.approval_chain is distinct from old.approval_chain
        or new.current_approval_step is distinct from old.current_approval_step
        or new.supervisor_id is distinct from old.supervisor_id
        or new.is_printed is distinct from old.is_printed
        or new.printed_by_id is distinct from old.printed_by_id
        or new.decided_by is distinct from old.decided_by
        or new.tof_deputy_id is distinct from old.tof_deputy_id
    ) then
        raise exception 'Unauthorized direct modification of protected leave request fields' using errcode = '42501';
    end if;

    return new;
end;
$function$;

-- ── 2. قانون إعفاء مدير المديرية (D271-DIR) ─────────────────────────────────
create or replace function public.tof_is_director(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select case when p_uid is null then false else (
    exists (
      select 1 from public.profiles p
      where p.id = p_uid and coalesce(p.admin_role, '') = 'general'
    )
    or exists (
      select 1 from public.departments d
      join public.profiles p on p.id = p_uid
      where d.manager_id = p_uid
        and btrim(d.name::text) = 'مدير المديرية'
        and coalesce(nullif(btrim(d.governorate), ''), 'karbala')
          = coalesce(nullif(btrim(p.governorate), ''), 'karbala')
    )
  ) end;
$$;
revoke all on function public.tof_is_director(uuid) from public, anon, authenticated;

-- ── 3. العقدة المرجعية والمستلمون (A1) ──────────────────────────────────────
drop function if exists public.tof_resolve_approvers(uuid);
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
  v_dir_mgr uuid;
  v_anchor_depth int;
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

  if not found or v_dept_id is null then
    return;
  end if;

  -- حالة 1: هل مقدم الطلب هو معاون مدير المديرية؟
  select true,
         case when b.id is not null and b.id <> p_uid then b.id end
    into v_is_assistant, v_assistant_dep
  from public.departments d
  left join public.profiles b
    on b.id = d.deputy_manager_id
   and coalesce(nullif(btrim(b.governorate), ''), 'karbala') = v_gov
   and b.is_retired is not true
   and coalesce(b.administrative_status, '') = ''
   and b.role not in ('visitor', 'kiosk')
  where d.id = v_dept_id
    and btrim(d.name::text) = 'معاون مدير المديرية'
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
    anchor_dept_id := v_dept_id;
    is_director := false;
    if lead_id is not null then
      return next;
    end if;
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

drop function if exists public.tof_my_approvers();
create or replace function public.tof_my_approvers()
returns table(lead_id uuid, lead_name text, alternate_id uuid, alternate_name text, anchor_label text, is_director boolean)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  select r.lead_id, l.full_name::text, r.alternate_id, b.full_name::text, r.anchor_label, r.is_director
  from public.tof_resolve_approvers(auth.uid()) r
  left join public.profiles l on l.id = r.lead_id
  left join public.profiles b on b.id = r.alternate_id
  where auth.uid() is not null;
$$;
revoke all on function public.tof_my_approvers() from public, anon;
grant execute on function public.tof_my_approvers() to authenticated;

-- ── 4. دعم tof_deputy_id في دوال البديل القائمة (دون مساس بمسار المناوبين) ────
create or replace function public.get_deputy_leave_requests(p_request_id uuid)
returns setof leave_requests
language sql
stable
security definer
set search_path to 'pg_catalog'
as $function$
  select l.* from public.leave_requests l
  where l.id = p_request_id and l.user_id <> auth.uid() and l.supervisor_id <> auth.uid()
    and not coalesce(l.is_archived, false)
    and case when l.modification_type = 'canceled' then l.cancellation_status = 'pending'
             when l.modification_type = 'cut' then l.cut_status = 'pending'
             else l.status = 'pending' and l.substitute_status is distinct from 'pending' end
    and (
      (l.tof_deputy_id is not null and l.tof_deputy_id = auth.uid())
      or (l.tof_deputy_id is null and auth.uid() = (
        select r.alternate from public.reporting_path(l.user_id) r
        where r.lead_id = l.supervisor_id order by depth limit 1
      ))
    )
$function$;

create or replace function public.notify_leave_deputy(l leave_requests)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
declare deputy uuid; caption text; requester text; kind text;
begin
  if l.supervisor_id is null or coalesce(l.is_archived, false) then return; end if;
  if l.modification_type = 'canceled' then
    if l.cancellation_status is distinct from 'pending' then return; end if;
    kind := 'canceled'; caption := 'طلب إلغاء إجازة';
  elsif l.modification_type = 'cut' then
    if l.cut_status is distinct from 'pending' then return; end if;
    kind := 'cut'; caption := 'طلب قطع إجازة ومباشرة';
  else
    if l.status is distinct from 'pending' or l.substitute_status = 'pending' then return; end if;
    kind := 'approval';
    caption := case l.leave_type when 'duty' then 'طلب واجب' when 'time_off' then 'طلب إجازة زمنية'
       when 'dispatch' then 'طلب إيفاد' else 'طلب إجازة' end;
  end if;

  if l.tof_deputy_id is not null then
    deputy := l.tof_deputy_id;
  else
    select r.alternate into deputy from public.reporting_path(l.user_id) r
    where r.lead_id = l.supervisor_id order by depth limit 1;
  end if;

  if deputy is null or deputy = l.user_id or deputy = l.supervisor_id then return; end if;
  if exists(select from public.system_notifications n where n.recipient_id = deputy
     and n.type = 'leave_request' and n.metadata->>'request_id' = l.id::text
     and n.metadata->>'deputy_for' = l.supervisor_id::text and n.metadata->>'decision_kind' = kind
     and n.is_read is false) then return; end if;

  select full_name into requester from public.profiles where id = l.user_id;
  insert into public.system_notifications(recipient_id, sender_id, type, title, content, is_read, metadata, created_at)
  values(deputy, l.user_id, 'leave_request', caption || ' (نسخة البديل)',
     format('%s • %s', requester, coalesce(l.start_date::text, 'بانتظار القرار')), false,
     jsonb_build_object('request_id', l.id, 'employee_id', l.user_id, 'leave_type', l.leave_type,
       'modification_type', l.modification_type, 'decision_kind', kind, 'deputy_for', l.supervisor_id,
       'with_request', l.with_request, 'time_off_subtype', l.time_off_subtype, 'is_deputy_copy', true), now());
end $function$;

-- ── 5. تحديث core_settle_request_approval لنصوص الزمنية (R4/R5) وإسكات البديل ──
create or replace function public.core_settle_request_approval(p_request_id uuid, p_approver_id uuid, p_action text, p_notes text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_approver_name text;
    v_approver_pos text;
    v_approver_job text;
    v_requester_id uuid;
    v_requester_name text;
    v_leave_type text;
    v_subtype text;
    v_destination text;
    v_start_date date;
    v_end_date date;
    v_days_count int;
    v_with_pay boolean;
    v_reason text;
    v_gov text;
    v_action_ar text;
    v_duty_sub_ar text;
    v_emp_title text;
    v_emp_content text;
    v_clean_notes text := nullif(trim(coalesce(p_notes, '')), '');
    v_finance_manager_id uuid;
    v_finance_deputy_id uuid;
    v_fin_body text;
    v_fin_meta jsonb;
begin
    select full_name, position_title into v_approver_name, v_approver_job from public.profiles where id = p_approver_id;

    select user_id, leave_type, time_off_subtype, destination, start_date, end_date, days_count, coalesce(with_pay, true), reason
    into v_requester_id, v_leave_type, v_subtype, v_destination, v_start_date, v_end_date, v_days_count, v_with_pay, v_reason
    from public.leave_requests where id = p_request_id;

    if v_requester_id is null then
        return jsonb_build_object('success', false, 'message', 'الطلب غير موجود');
    end if;

    select full_name, coalesce(governorate, 'karbala') into v_requester_name, v_gov
    from public.profiles where id = v_requester_id;

    -- حساب منصب صاحب القرار للزمنية
    select case
      when manager_id = p_approver_id then 'مدير ' || btrim(name::text)
      when deputy_manager_id = p_approver_id then 'بديل مدير ' || btrim(name::text)
    end into v_approver_pos
    from public.departments
    where (manager_id = p_approver_id or deputy_manager_id = p_approver_id)
      and coalesce(nullif(btrim(governorate), ''), 'karbala') = coalesce(nullif(btrim(v_gov), ''), 'karbala')
    order by level asc
    limit 1;
    v_approver_pos := coalesce(nullif(btrim(v_approver_pos), ''), nullif(btrim(v_approver_job), ''), 'المسؤول');

    v_action_ar := case when p_action = 'approved' then 'الموافقة على' else 'رفض' end;

    -- تسوية إشعارات الطرف الآخر (المسؤول أو بديله):
    update public.system_notifications
    set
        type = 'leave_fyi',
        is_read = case when v_leave_type in ('duty', 'time_off') then true else is_read end,
        title = format('للعلم فقط: تم %s الطلب', v_action_ar),
        content = format('قام المسؤول (%s) بـ %s طلب الموظف (%s)', coalesce(v_approver_name, 'مسؤول'), v_action_ar, coalesce(v_requester_name, 'موظف')),
        metadata = metadata || jsonb_build_object(
            'fyi_action_by', coalesce(v_approver_name, 'مسؤول'),
            'fyi_action', p_action,
            'is_actionable', false,
            'can_acknowledge', (v_leave_type not in ('duty', 'time_off'))
        )
    where metadata->>'request_id' = p_request_id::text
      and recipient_id <> p_approver_id
      and is_read = false;

    update public.system_notifications
    set is_read = true
    where metadata->>'request_id' = p_request_id::text
      and recipient_id = p_approver_id;

    if v_leave_type = 'duty' then
        v_duty_sub_ar := case v_subtype
            when 'mid_shift' then ' (وسط الدوام)'
            when 'shift_end' then ' (نهاية الدوام)'
            else ''
        end;
        v_emp_title := format('تم %s طلب الواجب الرسمي%s', v_action_ar, v_duty_sub_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب خروجك لتنفيذ واجب رسمي%s إلى (%s) بتاريخ (%s).',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, v_duty_sub_ar, coalesce(v_destination, 'الجهة المحددة'), v_start_date);
        if p_action = 'rejected' and v_clean_notes is not null then
            v_emp_content := v_emp_content || E'\nالسبب: ' || v_clean_notes;
        end if;
    elsif v_leave_type = 'time_off' then
        if p_action = 'approved' then
            v_emp_title := 'تمت الموافقة على طلب الإجازة الزمنية';
            v_emp_content := format('تمت الموافقة، يمكنك التمتع بالإجازة الزمنية ليوم (%s).', v_start_date);
        else
            v_emp_title := 'تم رفض طلب الإجازة الزمنية';
            v_emp_content := format('تم رفض الطلب من قبل %s (%s) وتستطيع مراجعته أو الاتصال به.',
                                    coalesce(v_approver_name, 'المسؤول'), v_approver_pos);
            if v_clean_notes is not null then
                v_emp_content := v_emp_content || E'\nالسبب: ' || v_clean_notes;
            end if;
        end if;
    elsif v_leave_type = 'long_regular' and p_action = 'approved' then
        v_emp_title := 'تمت الموافقة من المسؤول المباشر على الإجازة الطويلة';
        v_emp_content := format('تمت الموافقة على طلب الإجازة من قبل المسؤول المباشر (%s). لذا يجب عليك مراجعة الموارد البشرية لاستكمال براءة الذمة وإصدار الأمر.',
                                coalesce(v_approver_name, 'المسؤول المباشر'));
    elsif v_leave_type = 'long_regular' then
        v_emp_title := format('تم %s طلب الإجازة الطويلة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك الطويلة البالغة %s يوم.',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, coalesce(v_days_count, 10));
    else
        v_emp_title := format('تم %s طلب الإجازة', v_action_ar);
        v_emp_content := format('قام المسؤول (%s) بـ %s طلب إجازتك للفترة من (%s) إلى (%s).',
                                coalesce(v_approver_name, 'المسؤول'), v_action_ar, v_start_date, v_end_date);
    end if;

    insert into public.system_notifications (
        recipient_id, sender_id, type, title, content, is_read, metadata, created_at
    ) values (
        v_requester_id,
        p_approver_id,
        'leave_response',
        v_emp_title,
        v_emp_content,
        false,
        jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', v_leave_type,
            'time_off_subtype', v_subtype,
            'action', p_action,
            'action_by', v_approver_name,
            'action_position', v_approver_pos,
            'notes', v_clean_notes,
            'can_acknowledge', (v_leave_type = 'long_regular' and p_action = 'approved')
        ),
        now()
    );

    if v_leave_type = 'long_regular' and p_action = 'approved' then
        update public.leave_requests
        set finance_status = 'pending_finance'
        where id = p_request_id;

        select manager_id, deputy_manager_id
        into v_finance_manager_id, v_finance_deputy_id
        from public.departments
        where governorate = v_gov
          and (name like '%المالي والاداري%' or name like '%المالية والادارية%' or name like '%المالي والإداري%')
        order by case when name like '%المالي والاداري%' then 1 else 2 end asc
        limit 1;

        v_fin_body := format(
            'قدم الموظف (%s) طلب إجازة اعتيادية طويلة لمدة (%s يوم) (%s) بعد موافقة المسؤول المباشر (%s).',
            coalesce(v_requester_name, 'موظف'),
            coalesce(v_days_count, 10),
            case when v_with_pay then 'براتب تام' else 'بدون راتب' end,
            coalesce(v_approver_name, 'المسؤول')
        );

        v_fin_meta := jsonb_build_object(
            'request_id', p_request_id,
            'leave_type', 'long_regular',
            'requester_id', v_requester_id,
            'requester_name', coalesce(v_requester_name, 'موظف'),
            'days_count', coalesce(v_days_count, 10),
            'with_pay', v_with_pay,
            'notes', coalesce(v_reason, ''),
            'supervisor_name', coalesce(v_approver_name, '')
        );

        if v_finance_manager_id is not null then
            insert into public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) values (
                v_finance_manager_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                now()
            );
        end if;

        if v_finance_deputy_id is not null and v_finance_deputy_id is distinct from v_finance_manager_id then
            insert into public.system_notifications (
                recipient_id, sender_id, title, content, type, metadata, created_at
            ) values (
                v_finance_deputy_id, v_requester_id,
                'طلب إجازة اعتيادية طويلة للمراجعة والاعتماد (نسخة البديل)',
                v_fin_body,
                'long_leave_finance',
                v_fin_meta,
                now()
            );
        end if;
    end if;

    return jsonb_build_object('success', true);
end;
$function$;

-- ── 6. التقديم الخادمي المستقل للصباحي والخاص ───────────────────────────────
create or replace function public.tof_submit_morning(
  p_date date, p_subtype text, p_start time, p_end time, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_uid uuid := auth.uid();
  v_prof record;
  v_ws record;
  v_day public.work_schedule_days%ROWTYPE;
  v_eff record;
  v_is_special boolean := false;
  v_m_start time := '08:00:00'::time;
  v_m_end time := '15:00:00'::time;
  v_grace_start time;
  v_grace_end time;
  v_eff_start time;
  v_eff_end time;
  v_minutes int;
  v_existing int;
  v_app record;
  v_id uuid;
  v_label text;
  v_reason text;
  v_weekend text[];
  v_holiday text;
  v_gov text;
  v_day_names text[] := array['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform set_config('app.trusted_leave_rpc', 'true', true);

  select id, full_name, role, admin_role, governorate, work_schedule_id, is_retired, retirement_date
    into v_prof from public.profiles where id = v_uid;
  if not found or coalesce(v_prof.role, '') in ('kiosk', 'visitor') then
    raise exception 'حساب الخدمة غير مخوّل لتقديم طلبات إجازة' using errcode = '42501';
  end if;

  if public.tof_is_director(v_uid) then
    return jsonb_build_object('success', false, 'message', 'مدير المديرية معفى كلياً من تبعات البصمة والإجازات الزمنية.');
  end if;

  if p_date is null then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة مطلوب');
  end if;
  if coalesce(v_prof.is_retired, false) and (v_prof.retirement_date is null or p_date >= v_prof.retirement_date) then
    return jsonb_build_object('success', false, 'message', 'الحساب محال للتقاعد ولا يمكن تقديم طلبات إجازة زمنية');
  end if;
  if p_subtype not in ('shift_start', 'mid_shift', 'shift_end') then
    return jsonb_build_object('success', false, 'message', 'نوع زمنية غير صالح');
  end if;

  v_gov := coalesce(nullif(btrim(v_prof.governorate), ''), 'karbala');

  if v_prof.work_schedule_id is not null then
    select id, type, name into v_ws from public.work_schedules where id = v_prof.work_schedule_id;
    if found and (v_ws.type = 'roster' or coalesce(v_ws.name, '') ~ 'مناوب|خفر') then
      return jsonb_build_object('success', false, 'message', 'زمنيات المناوبين لها مسار مستقل');
    end if;
    if found and (v_ws.type = 'special' or coalesce(v_ws.name, '') like '%دوام خاص%') then
      v_is_special := true;
    end if;
    select * into v_day from public.work_schedule_days
     where schedule_id = v_prof.work_schedule_id and day_of_week = extract(dow from p_date)::int limit 1;
    if found and v_day.is_rest_day is true then
      return jsonb_build_object('success', false, 'message', 'اليوم المحدد هو يوم استراحة في جدول دوامك');
    end if;
  end if;

  select name into v_holiday from public.official_holidays
   where p_date between start_date and end_date limit 1;
  if v_holiday is not null then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة يصادف عطلة رسمية (' || v_holiday || ')');
  end if;

  select coalesce(weekend_days, array['Friday','Saturday']) into v_weekend from public.attendance_settings limit 1;
  if v_day_names[extract(dow from p_date)::int + 1] = any(coalesce(v_weekend, array['Friday','Saturday'])) then
    return jsonb_build_object('success', false, 'message', 'تاريخ الإجازة يقع في أيام العطلة الأسبوعية');
  end if;

  -- حساب حدود الدوام الفعلي لذلك اليوم
  if v_is_special and v_day.start_time is not null and v_day.end_time is not null then
    v_m_start := v_day.start_time::time;
    v_m_end   := v_day.end_time::time;
    v_grace_start := v_m_start;
    v_grace_end   := v_m_end;
  else
    select * into v_eff from public.get_effective_work_hours(p_date, v_gov);
    v_m_start := coalesce(v_eff.morning_start, '08:00:00'::time);
    v_m_end   := coalesce(v_eff.morning_end, '15:00:00'::time);
    v_grace_start := v_m_start + interval '30 minutes';
    v_grace_end   := v_m_end - interval '30 minutes';
  end if;

  if p_subtype = 'shift_start' then
    v_eff_start := v_grace_start;
    v_eff_end   := p_end;
    if v_eff_end is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعة العودة');
    end if;
    if v_eff_end <= v_eff_start or v_eff_end > v_m_end then
      return jsonb_build_object('success', false, 'message',
        format('ساعة العودة يجب أن تكون ضمن الدوام بعد %s وحتى %s', to_char(v_eff_start, 'HH24:MI'), to_char(v_m_end, 'HH24:MI')));
    end if;
  elsif p_subtype = 'shift_end' then
    v_eff_start := p_start;
    v_eff_end   := v_grace_end;
    if v_eff_start is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعة المغادرة');
    end if;
    if v_eff_start < v_m_start or v_eff_start >= v_eff_end then
      return jsonb_build_object('success', false, 'message',
        format('ساعة المغادرة يجب أن تكون ضمن الدوام من %s وقبل %s', to_char(v_m_start, 'HH24:MI'), to_char(v_eff_end, 'HH24:MI')));
    end if;
  else
    v_eff_start := p_start;
    v_eff_end   := p_end;
    if v_eff_start is null or v_eff_end is null then
      return jsonb_build_object('success', false, 'message', 'يرجى تحديد ساعتي المغادرة والعودة');
    end if;
    if v_eff_start < v_m_start or v_eff_end > v_m_end or v_eff_end <= v_eff_start then
      return jsonb_build_object('success', false, 'message',
        format('فترة الزمنية يجب أن تكون داخل الدوام (%s إلى %s)', to_char(v_m_start, 'HH24:MI'), to_char(v_m_end, 'HH24:MI')));
    end if;
  end if;

  -- السقف: الطلب الواحد ومجموع اليوم (D271-A2: رفض بلا تحويل تلقائي)
  v_minutes := floor(extract(epoch from (v_eff_end - v_eff_start)) / 60)::int;
  select coalesce(sum(time_duration_minutes), 0)::int into v_existing
    from public.leave_requests
   where user_id = v_uid and leave_type = 'time_off' and start_date = p_date
     and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved';

  if v_minutes < 1 or v_minutes > 120 or v_minutes + v_existing > 120 then
    return jsonb_build_object('success', false, 'code', 'TOF_LIMIT',
      'message', 'لا يمكن أن تتجاوز الزمنيات أو مجموعها في يوم واحد ساعتين. يمكنك تقديم إجازة إذا أردت.');
  end if;

  if exists (select 1 from public.leave_requests
             where user_id = v_uid and leave_type = 'time_off' and start_date = p_date
               and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved'
               and leave_start_time < v_eff_end and leave_end_time > v_eff_start) then
    return jsonb_build_object('success', false, 'message', 'الفترة المطلوبة تتداخل مع إجازة زمنية مسجلة لنفس اليوم');
  end if;

  if exists (select 1 from public.leave_requests
             where user_id = v_uid and leave_type in ('regular', 'long_regular', 'sick', 'long_sick', 'dispatch')
               and status in ('pending', 'approved') and coalesce(cancellation_status, '') <> 'approved'
               and p_date between start_date and coalesce(end_date, start_date)) then
    return jsonb_build_object('success', false, 'message', 'لديك إجازة أو إيفاد يغطي هذا اليوم');
  end if;

  select * into v_app from public.tof_resolve_approvers(v_uid) limit 1;
  if v_app.lead_id is null then
    return jsonb_build_object('success', false, 'message', 'لم يُحدد مسؤول القسم أو بديله في الهيكلية. راجع الإدارة.');
  end if;

  v_label := case p_subtype when 'shift_start' then 'بداية الدوام' when 'mid_shift' then 'وسط الدوام' else 'نهاية الدوام' end;
  v_reason := format('(نوع الزمنية: %s | التاريخ: %s | ساعة الخروج: %s | %s | المدة: %s دقيقة)',
    v_label, p_date, to_char(v_eff_start, 'HH24:MI'),
    case when p_subtype = 'shift_end' then 'نهاية الدوام: ' || to_char(v_eff_end, 'HH24:MI') || ' (بدون عودة)'
         else 'ساعة العودة: ' || to_char(v_eff_end, 'HH24:MI') end,
    v_minutes);
  if nullif(btrim(coalesce(p_reason, '')), '') is not null then
    v_reason := left(v_reason || ' — ' || btrim(p_reason), 1000);
  end if;

  insert into public.leave_requests (
    user_id, leave_type, start_date, end_date, days_count, reason, supervisor_id, approval_chain,
    tof_deputy_id, current_approval_step, time_duration_minutes, with_pay, supporting_image_urls,
    status, leave_status, time_off_subtype, with_request, leave_start_time, leave_end_time,
    substitute_status, created_at)
  values (
    v_uid, 'time_off', p_date, p_date, 1, v_reason, v_app.lead_id, array[v_app.lead_id],
    v_app.alternate_id, 1, v_minutes, true, '{}',
    'pending', 'pending', p_subtype, true, v_eff_start, v_eff_end,
    'none', now())
  returning id into v_id;

  insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
  values (v_app.lead_id, v_uid, 'leave_request', 'طلب إجازة زمنية — ' || v_label,
    format('الموظف: (%s) يطلب إجازة زمنية (%s) بتاريخ %s من %s إلى %s بمدة %s دقيقة.',
      coalesce(v_prof.full_name, 'موظف'), v_label, p_date, to_char(v_eff_start, 'HH24:MI'), to_char(v_eff_end, 'HH24:MI'), v_minutes),
    jsonb_build_object('request_id', v_id, 'leave_type', 'time_off', 'employee_name', coalesce(v_prof.full_name, 'موظف'),
      'time_off_subtype', p_subtype, 'with_request', true, 'anchor', v_app.anchor_label),
    now());

  return jsonb_build_object('success', true, 'request_id', v_id, 'minutes', v_minutes, 'anchor', v_app.anchor_label,
    'message', 'تم إرسال الطلب إلى مسؤول ' || coalesce(v_app.anchor_label, 'القسم') || ' وبديله.');
end $$;
revoke all on function public.tof_submit_morning(date, text, time, time, text) from public, anon;
grant execute on function public.tof_submit_morning(date, text, time, time, text) to authenticated;

-- ── 7. ختم صاحب القرار (يعمل بعد حارس الأعمدة) ─────────────────────────────
create or replace function public.tof_stamp_decider()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
begin
  if new.status in ('approved', 'rejected') and old.status is distinct from new.status and auth.uid() is not null then
    new.decided_by := auth.uid();
  end if;
  return new;
end $$;
revoke all on function public.tof_stamp_decider() from public, anon, authenticated;
drop trigger if exists zz_tof_stamp_decider on public.leave_requests;
create trigger zz_tof_stamp_decider before update of status on public.leave_requests
  for each row execute function public.tof_stamp_decider();

-- ── 8. سجل الزمنيات وتسميات أصحاب القرار ──────────────────────────────────
drop function if exists public.tof_get_decider_labels(uuid[]);
create or replace function public.tof_get_decider_labels(p_user_ids uuid[])
returns table(user_id uuid, full_name text, position_label text)
language sql
stable
security definer
set search_path to 'pg_catalog'
as $$
  with me as (
    select coalesce(nullif(btrim(governorate), ''), 'karbala') as gov
    from public.profiles where id = auth.uid()
  )
  select p.id as user_id,
         p.full_name::text,
         coalesce(
           nullif(btrim((
             select case
               when d.manager_id = p.id then 'مدير ' || btrim(d.name::text)
               when d.deputy_manager_id = p.id then 'بديل مدير ' || btrim(d.name::text)
             end
             from public.departments d
             where (d.manager_id = p.id or d.deputy_manager_id = p.id)
               and coalesce(nullif(btrim(d.governorate), ''), 'karbala') = me.gov
             order by d.level asc
             limit 1
           )), ''),
           nullif(btrim(p.position_title), ''),
           'المسؤول'
         ) as position_label
  from public.profiles p, me
  where auth.uid() is not null
    and p.id = any(coalesce(p_user_ids, '{}'))
    and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = me.gov;
$$;
revoke all on function public.tof_get_decider_labels(uuid[]) from public, anon;
grant execute on function public.tof_get_decider_labels(uuid[]) to authenticated;

drop function if exists public.tof_get_my_history(date, date);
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
         0::int as adjusted_count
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

notify pgrst, 'reload schema';
commit;
