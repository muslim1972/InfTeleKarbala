-- D274: إغلاق تزوير الإشعارات (BE-CORE-04)
-- قبل: أي مسجل دخول يُدرج أي إشعار لأي مستخدم، ويعدّل نوع إشعاره ونصه وبياناته.
-- بعد: لا إدراج من المتصفح. الهاتف يسمّي الحدث فقط، والخادم يحدد المستلمين والنص ويمنع التكرار.
begin;

create index if not exists idx_system_notifications_recipient_created on public.system_notifications(recipient_id, created_at desc);

-- ── 1. أدوات داخلية (بلا وصول من المتصفح) ─────────────────────────────────────
create or replace function public.ntf_put(p_to uuid, p_type text, p_title text, p_content text, p_meta jsonb, p_key text)
returns boolean language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_id uuid;
begin
  if p_to is null then return false; end if;
  -- قفل لكل مستلم وحدث: بصمتان متزامنتان لا تولدان إشعارين
  perform pg_advisory_xact_lock(hashtextextended(p_to::text || '|' || p_key, 274));
  if exists (select 1 from public.system_notifications n where n.recipient_id = p_to and n.created_at > now() - interval '3 days'
      and n.metadata->>'dedup_key' = p_key) then return false; end if;
  insert into public.system_notifications(recipient_id, type, title, content, is_read, metadata)
  values (p_to, p_type, p_title, p_content, false, coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('dedup_key', p_key, 'sent_by', auth.uid()))
  returning id into v_id;
  return v_id is not null; -- قد يحجبه مشغل المحافظة أو الإعفاء
end $$;

create or replace function public.ntf_minutes(p int)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case when p / 60 > 0 and p % 60 > 0 then format('%s ساعة و %s دقيقة', p / 60, p % 60)
              when p / 60 > 0 then format('%s ساعة', p / 60) else format('%s دقيقة', p % 60) end
$$;

-- إدارة البصمة: يطابق canAccessBiometricAdmin في الواجهة، ومقيد بالمحافظة عدا المشرف العام والمطور
create or replace function public.ntf_is_attendance_admin(p_employee uuid default null)
returns boolean language sql stable security definer set search_path to 'pg_catalog' as $$
  select exists (select 1 from public.profiles me where me.id = auth.uid() and coalesce(me.is_retired, false) = false
    and (me.admin_role in ('developer','it_supervisor','general','director','biometric','attendance_supervisor')
         or to_jsonb(me)->>'has_attendance_access' = 'true')
    and (p_employee is null or me.admin_role in ('developer','general')
         or exists (select 1 from public.profiles e where e.id = p_employee
              and coalesce(e.governorate,'karbala') = coalesce(me.governorate,'karbala'))))
$$;

-- المشرفون على البصمة: إداريو المحافظة + مدير تشكيل الموظف
create or replace function public.ntf_supervisors(p_employee uuid)
returns table(id uuid) language sql stable security definer set search_path to 'pg_catalog' as $$
  select a.id from public.profiles e join public.profiles a on a.governorate = coalesce(e.governorate, 'karbala')
   where e.id = p_employee and a.id <> e.id and a.admin_role in ('general','director','developer','biometric','attendance_supervisor')
  union
  select d.manager_id from public.profiles e join public.departments d on d.id = e.department_id
   where e.id = p_employee and d.manager_id is not null and d.manager_id <> e.id
$$;

-- ── 2. أحداث البصمة ───────────────────────────────────────────────────────────
-- p_detail يُقبل فقط إن طابق مسمى يوم معروفاً؛ لا يصل نص حر إلى أي مستلم.
create or replace function public.ntf_attendance(p_kind text, p_employee uuid, p_minutes int default null, p_detail text default null)
returns table(recipient_id uuid, title text, content text)
language plpgsql security definer set search_path to 'pg_catalog' as $$
declare
  e public.profiles; r public.attendance_records; h record; t record; q record; s record;
  v_day date := (now() at time zone 'Asia/Baghdad')::date; v_d text := v_day::text;
  v_type text; v_viol text; v_key text; v_mins text; v_punch text; v_label text; v_meta jsonb; v_title text; v_text text; v_out boolean; v_ret boolean; v_sum int;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into e from public.profiles where id = p_employee;
  if not found or coalesce(e.role, '') in ('kiosk', 'visitor') or (auth.uid() <> p_employee and not exists (
       select 1 from public.profiles me where me.id = auth.uid() and me.governorate = e.governorate
         and (public.is_privileged_user() or public.is_department_supervisor(e.department_id)))) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  select * into r from public.attendance_records a where a.employee_id = p_employee
     and a.created_at >= v_day::timestamp at time zone 'Asia/Baghdad' order by a.created_at desc limit 1;

  -- أ. تنبيهات التأخير والمغادرة ويوم العطلة: الموظف ثم المدير ثم بديله، ولا تصدر بلا بصمة فعلية اليوم
  if p_kind in ('morning_late', 'morning_late_after_guard', 'time_off_late', 'morning_early', 'time_off_early', 'off_day', 'early_morning') then
    if r.id is null then return; end if;
    select * into h from public.attendance_recipients(p_employee);
    if p_kind in ('off_day', 'early_morning') then
      v_type := case p_kind when 'off_day' then 'attendance_off_day_punch' else 'attendance_early_morning_punch' end;
      v_viol := case p_kind when 'off_day' then 'off_day_punch' else 'early_morning_punch' end;
      v_key := case p_kind when 'off_day' then 'attendance_off_day_' else 'attendance_early_morning_' end || p_employee || '_' || v_d;
      v_punch := to_char(r.check_in at time zone 'Asia/Baghdad', 'HH24:MI');
      if v_punch is null then return; end if;
      if p_kind = 'off_day' then
        v_label := btrim(p_detail);
        if v_label is null or not (v_label in ('عطلة رسمية', 'يوم تعويضي', 'يوم تعويضية معتمدة', 'تفرغ رسمي', 'يوم إجازته الاعتيادية', 'يوم إجازته المرضية',
             'يوم واجبه الرسمي', 'يوم إيفاده الرسمي', 'يوم إجازته الرسمية', 'يوم استراحته الرسمية', 'يوم استراحة حسب جدول المناوبة',
             'عطلة نهاية الأسبوع (الجمعة)', 'عطلة نهاية الأسبوع (السبت)')
           or exists (select 1 from public.official_holidays x where v_label = btrim('عطلة رسمية: ' || x.name))) then
          v_label := 'خارج أوقات الدوام الرسمي';
        end if;
      end if;
    else
      if p_minutes is null or p_minutes not between 1 and 1439 then raise exception 'Invalid minutes' using errcode = '22023'; end if;
      v_mins := public.ntf_minutes(p_minutes);
      v_type := case when p_kind like 'morning_late%' then 'attendance_morning_late' when p_kind = 'time_off_late' then 'attendance_time_off_late'
                     when p_kind = 'morning_early' then 'attendance_morning_early_leave' else 'attendance_time_off_early' end;
      v_viol := case p_kind when 'time_off_late' then 'morning_late_after_time_off' when 'morning_early' then 'morning_early_leave'
                     when 'time_off_early' then 'morning_early_time_off' else p_kind end;
      v_key := p_employee || '_' || v_d || '_' || case when p_kind like 'morning_late%' then 'morning_late' else p_kind end;
      v_punch := to_char((case when p_kind like 'morning_late%' then r.check_in when p_kind = 'time_off_late' then coalesce(r.time_leave_return, r.check_in)
                     when p_kind = 'morning_early' then r.check_out else coalesce(r.check_out, r.time_leave_out) end) at time zone 'Asia/Baghdad', 'HH24:MI');
      if v_punch is null then return; end if;
    end if;
    v_meta := jsonb_strip_nulls(jsonb_build_object('type', 'morning_attendance_alert', 'violation_type', v_viol, 'employee_id', p_employee,
      'employee_name', e.full_name, 'record_date', v_d, 'minutes', p_minutes, 'punch_time', v_punch, 'requires_explanation', p_kind not in ('off_day', 'early_morning')));
    if p_kind in ('off_day', 'early_morning') then v_meta := v_meta - 'minutes'; end if;

    for t in select * from (values ('emp', p_employee), ('mgr', h.primary_id), ('dep', h.backup_id)) x(who, id)
      where x.id is not null and (x.who = 'emp' or x.id <> p_employee) and not (x.who = 'dep' and x.id is not distinct from h.primary_id)
        and not (x.who = 'emp' and p_kind in ('off_day', 'early_morning'))
    loop
      if t.who = 'emp' then
        v_title := case when p_kind like 'morning_late%' then '⚠️ تنبيه تأخير عن الدوام الصباحي' when p_kind = 'time_off_late' then '⚠️ تأخير بعد الإجازة الزمنية'
                        when p_kind = 'morning_early' then '⚠️ مغادرة مبكرة من الدوام الصباحي' else '⚠️ مغادرة مبكرة قبل استحقاق الإجازة الزمنية' end;
        v_text := format(case when p_kind like 'morning_late%' then 'لديك تأخير عن الدوام الصباحي ليوم %s بمقدار %s'
                              when p_kind = 'time_off_late' then 'لديك تأخير عن الدوام الصباحي بعد الزمنية ليوم %s بمقدار %s'
                              when p_kind = 'morning_early' then 'لديك مغادرة مبكرة من الدوام الصباحي ليوم %s بمقدار %s'
                              else 'لديك مغادرة مبكرة من الدوام الصباحي للزمنية ليوم %s بمقدار %s' end, v_d, v_mins)
                  || '، لذا توجب تقديم استيضاح للمسؤول المباشر خلال 24 ساعة';
      else
        v_title := case when p_kind like 'morning_late%' then '⚠️ تأخر موظف عن البصمة الصباحية' when p_kind = 'time_off_late' then '⚠️ تأخر موظف بعد الإجازة الزمنية'
                        when p_kind = 'morning_early' then '⚠️ مغادرة مبكرة لموظف عن نهاية الدوام' when p_kind = 'time_off_early' then '⚠️ مغادرة موظف قبل استحقاق الزمنية'
                        when p_kind = 'off_day' then '📋 تسجيل بصمة حضور في غير أوقات الدوام الرسمي' else '⚠️ تسجيل بصمة حضور قبل الدوام الرسمي' end
                   || case when t.who = 'dep' and p_kind not in ('off_day', 'early_morning') then ' (كبديل مسؤول)' else '' end;
        v_text := case
          when p_kind like 'morning_late%' then format('تأخر الموظف (%s) ليوم %s بمقدار %s عن البصمة الصباحية، لذا يرجى توجيه استيضاح للموظف لبيان أسباب التأخير', e.full_name, v_d, v_mins)
          when p_kind = 'time_off_late' then format('تأخر الموظف (%s) ليوم %s بمقدار %s عن البصمة بعد الزمنية، لذا يرجى توجيه استيضاح للموظف لبيان أسباب التأخير', e.full_name, v_d, v_mins)
          when p_kind = 'morning_early' then format('غادر الموظف (%s) ليوم %s قبل نهاية الدوام الصباحي بمقدار %s عن بصمة نهاية الدوام، لذا يرجى توجيه استيضاح للموظف لبيان أسباب المغادرة', e.full_name, v_d, v_mins)
          when p_kind = 'time_off_early' then format('غادر الموظف (%s) ليوم %s بمقدار %s قبل وقت استحقاق الزمنية، لذا يرجى توجيه استيضاح للموظف لبيان أسباب المغادرة', e.full_name, v_d, v_mins)
          when p_kind = 'off_day' then format('ثبت الموظف (%s) بصمة حضور في الساعة %s من اليوم %s، علماً أن هذا اليوم هو %s، للتفضل بالاطلاع مع التقدير', e.full_name, v_punch, v_d, v_label)
          else format('ثبت الموظف (%s) بصمة حضور في الساعة %s في اليوم %s قبل الدوام الرسمي، للتفضل بالاطلاع مع التقدير', e.full_name, v_punch, v_d) end;
      end if;
      if public.ntf_put(t.id, v_type, v_title, v_text, v_meta, v_key || case t.who when 'emp' then '_emp' else '_' || t.who || '_' || t.id end) then
        recipient_id := t.id; title := v_title; content := v_text; return next;
      end if;
    end loop;
    return;
  end if;

  -- ب. إشعارات علم للمشرفين. الحدث يُتحقق منه في القاعدة لا من الهاتف
  if p_kind = 'official_duty' then
    select case l.leave_type when 'dispatch' then 'إيفاد' else 'واجب رسمي' end into v_label from public.leave_requests l where l.user_id = p_employee
      and l.status = 'approved' and l.leave_type in ('duty', 'dispatch') and v_day between l.start_date and coalesce(l.end_date, l.start_date) limit 1;
    if v_label is null then return; end if;
    v_title := '📋 دوام في يوم إجازة رسمية معتمد';
    v_text := format('الموظف (%s) ثبت بصمته اليوم وهو في (%s) معتمد — الوضع طبيعي ومتوقع.', e.full_name, v_label);
    v_meta := jsonb_build_object('type', 'official_duty_punch', 'employee_id', p_employee, 'employee_name', e.full_name, 'leave_label', v_label, 'record_date', v_d);
    v_key := 'official_duty_' || p_employee || '_' || v_d;
  elsif p_kind = 'midnight_audit' then
    if not exists (select 1 from public.work_schedules w join public.work_schedule_days d on d.schedule_id = w.id where w.id = e.work_schedule_id
        and w.type = 'roster' and d.is_night and d.day_of_week in (extract(dow from v_day)::int, extract(dow from v_day - 1)::int)) then return; end if;
    v_title := '⚠️ تدقيق حضور منتصف الليل (شفت خفر)';
    v_text := format('لم يثبت الموظف حضوره في الخفارة عند الساعة 00:00 (23:30–00:30) — الموظف: (%s) بتاريخ %s.', e.full_name, v_d);
    v_meta := jsonb_build_object('type', 'midnight_audit_alert', 'employee_id', p_employee, 'employee_name', e.full_name, 'record_date', v_d);
    v_key := 'midnight_audit_' || p_employee || '_' || v_d;
  elsif p_kind = 'time_leave_missing' then
    if r.check_out is null then return; end if;
    select bool_or(l.time_off_subtype is distinct from 'shift_start' and coalesce(r.time_leave_out, r.time_leave_out_2, case when l.time_off_subtype = 'shift_end' then r.check_out end) is null),
           bool_or(l.time_off_subtype is distinct from 'shift_end' and coalesce(r.time_leave_return, r.time_leave_return_2, case when l.time_off_subtype = 'shift_start' then r.check_in end) is null),
           sum(coalesce(l.time_duration_minutes, 0)) into v_out, v_ret, v_sum
      from public.leave_requests l where l.user_id = p_employee and l.leave_type = 'time_off' and l.status in ('approved', 'pending')
       and l.with_request is distinct from false and v_day between l.start_date and coalesce(l.end_date, l.start_date);
    if not coalesce(v_out, false) and not coalesce(v_ret, false) then return; end if;
    v_label := 'طلب إجازة زمنية' || case when v_sum > 0 then format(' (%s دقيقة)', v_sum) else '' end || ' لكنه لم يثبت بصمة '
      || case when v_out and v_ret then 'خروج أو عودة' when v_out then 'خروج' else 'عودة' end;
    v_title := '⏱️ نقص بصمات إجازة زمنية';
    v_text := format('الموظف (%s): %s.', e.full_name, v_label);
    v_meta := jsonb_build_object('type', 'time_leave_missing', 'employee_id', p_employee, 'employee_name', e.full_name, 'message', v_label);
    v_key := 'time_leave_missing_' || p_employee || '_' || v_d;
  elsif p_kind in ('pending_request', 'rejected_leave') then
    if p_kind = 'pending_request' then select * into h from public.attendance_recipients(p_employee); end if;
    for q in select l.id, l.leave_type, l.time_duration_minutes from public.leave_requests l where l.user_id = p_employee
        and l.with_request is distinct from false
        and ((p_kind = 'pending_request' and l.status = 'pending' and v_day between l.start_date and coalesce(l.end_date, l.start_date))
          or (p_kind = 'rejected_leave' and l.status = 'rejected' and l.start_date = v_day)) limit 5
    loop
      v_label := case q.leave_type when 'regular' then 'إجازة اعتيادية' when 'long_regular' then 'إجازة اعتيادية طويلة' when 'sick' then 'إجازة مرضية / فحص طبي'
        when 'duty' then 'واجب رسمي' when 'dispatch' then 'إيفاد' when 'time_off' then 'إجازة زمنية' else 'إجازة' end;
      if p_kind = 'pending_request' then
        v_title := '🕓 بصمة موظف لديه طلب قيد المراجعة';
        v_text := format('الموظف (%s) ثبت بصمته ولديه طلب (%s)%s قيد المراجعة والخاص بيوم اليوم.', e.full_name, v_label,
          case when q.leave_type = 'time_off' then format(' (%s دقيقة)', coalesce(q.time_duration_minutes, 0)) else '' end);
      else
        v_title := '↩️ بصمة بعد رفض طلب إجازة';
        v_text := format('الموظف (%s) ثبت بصمته اليوم بعد رفض طلبه لـ(%s) — للعلم والمتابعة.', e.full_name, v_label);
      end if;
      for s in select x.id from public.ntf_supervisors(p_employee) x
        union select u from unnest(case when p_kind = 'pending_request' then array[h.primary_id, h.backup_id] else '{}'::uuid[] end) u where u is not null and u <> p_employee
      loop
        v_meta := jsonb_build_object('type', case p_kind when 'pending_request' then 'pending_request_punch' else 'rejected_leave_punch' end,
          'request_id', q.id, 'employee_id', p_employee, 'employee_name', e.full_name, 'leave_label', v_label);
        if p_kind = 'pending_request' and s.id = h.backup_id and h.primary_id is not null and h.primary_id <> s.id then
          v_meta := v_meta || jsonb_build_object('deputy_for', h.primary_id, 'is_deputy_copy', true);
        end if;
        if public.ntf_put(s.id, 'system', v_title, v_text, v_meta, p_kind || '_' || q.id || '_' || v_d) then
          recipient_id := s.id; title := v_title; content := v_text; return next;
        end if;
      end loop;
    end loop;
    return;
  else
    raise exception 'Unknown notification kind' using errcode = '22023';
  end if;

  for s in select x.id from public.ntf_supervisors(p_employee) x loop
    if public.ntf_put(s.id, 'system', v_title, v_text, v_meta, v_key) then
      recipient_id := s.id; title := v_title; content := v_text; return next;
    end if;
  end loop;
end $$;

-- ── 3. البديل: مطالبة بالبصمة عند مغادرة الأصيل وعودته ──────────────────────────
create or replace function public.ntf_substitute_prompt(p_action text)
returns boolean language plpgsql security definer set search_path to 'pg_catalog' as $$
declare l record; v_day date := (now() at time zone 'Asia/Baghdad')::date;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_action is null or p_action not in ('check_in', 'check_out') then raise exception 'Unknown action' using errcode = '22023'; end if;
  select q.id, q.substitute_id, coalesce(p.full_name, 'الزميل الأصيل') as name into l from public.leave_requests q join public.profiles p on p.id = q.user_id
   where q.user_id = auth.uid() and q.status = 'approved' and q.leave_type = 'time_off' and q.start_date = v_day and q.substitute_id is not null
     and exists (select 1 from public.attendance_records a where a.employee_id = q.user_id and a.created_at >= v_day::timestamp at time zone 'Asia/Baghdad'
       and case p_action when 'check_in' then a.time_leave_out else a.time_leave_return end is not null)
   order by q.created_at desc limit 1;
  if not found then return false; end if;
  return public.ntf_put(l.substitute_id, 'substitute_action_prompt',
    case p_action when 'check_in' then '⚠️ مطالبة بالبصمة — بدء تغطية المناوبة كبديل' else '✅ عودة الزميل الأصيل — تثبيت بصمة الانصراف' end,
    format(case p_action when 'check_in' then 'قام الزميل الأصيل (%s) بتثبيت بصمة مغادرة لبدء إجازته الزمنية. يرجى تثبيت بصمة حضورك لتغطية مقر المناوبة فوراً.'
      else 'عاد الزميل الأصيل (%s) وثبّت بصمة عودته من الإجازة الزمنية. يرجى تثبيت بصمة انصرافك لإنهاء فترة التغطية كبديل.' end, l.name),
    jsonb_build_object('request_id', l.id, 'role', 'substitute', 'action', p_action), 'substitute_' || p_action || '_' || l.id);
end $$;

-- ── 4. إشعارات الإدارة للموظف ─────────────────────────────────────────────────
create or replace function public.ntf_admin_notice(p_kind text, p_employee uuid, p_ref uuid default null, p_date date default null)
returns table(recipient_id uuid, title text, content text)
language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_meta jsonb; v_key text; v_role text := public.get_my_admin_role();
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  perform public.core_require_aal2_if_enrolled();
  if p_kind in ('device_revoked', 'device_review') then
    if not public.ntf_is_attendance_admin(p_employee) or not exists (select 1 from public.device_change_requests d where d.id = p_ref and d.employee_id = p_employee) then
      raise exception 'Forbidden' using errcode = '42501'; end if;
    title := case p_kind when 'device_revoked' then 'تم إلغاء توثيق جهازك' else 'مراجعة الإدارة بخصوص توثيق الجهاز' end;
    content := case p_kind when 'device_revoked' then 'قام المشرف بإلغاء توثيق جهازك الحالي لتسجيل البصمة. يرجى توثيق الجهاز مجدداً عند الحضور القادم.'
      else 'لطفا ... تنسب مراجعة السيد معاون مدير المديرية . في هذا اليوم لأتمام الاجراء بشكل اصولي' end;
    v_meta := jsonb_build_object('type', p_kind); v_key := p_kind || '_' || p_ref || '_' || (now() at time zone 'Asia/Baghdad')::date;
  elsif p_kind = 'leave_conflict' then
    -- نفس صلاحية تعديل سجل البصمة (attendance_update_policy)
    if v_role is null or not (v_role in ('developer', 'general') or (v_role in ('hr', 'hr_supervisor', 'biometric', 'attendance_supervisor')
        and exists (select 1 from public.profiles x where x.id = p_employee and x.governorate = public.get_my_governorate())))
       or p_date is null or not exists (select 1 from public.attendance_records a where a.employee_id = p_employee
         and a.created_at >= p_date::timestamp at time zone 'Asia/Baghdad' and a.created_at < (p_date + 1)::timestamp at time zone 'Asia/Baghdad') then
      raise exception 'Forbidden' using errcode = '42501'; end if;
    title := '⚠️ قرار إداري على بصمة يوم إجازتك';
    content := 'اعتمد المشرف بصمتك المسجلة في يوم إجازة معتمدة لديك، واعتُبرت ساعات هذا اليوم غير محتسبة ضمن ساعات العمل. يجب مراجعة الإدارة لحل الاشكال واحتساب البصمة اصولياً.';
    v_meta := jsonb_build_object('type', 'conflict_approved_notice', 'employee_id', p_employee, 'record_date', p_date);
    v_key := 'leave_conflict_' || p_employee || '_' || p_date;
  else raise exception 'Unknown notification kind' using errcode = '22023'; end if;
  if public.ntf_put(p_employee, 'system', title, content, v_meta, v_key) then recipient_id := p_employee; return next; end if;
end $$;

-- ── 5. تذكير جداول المناوبة: للمسؤول المباشر حصراً، مرة في اليوم لكل جدول ─────────
create or replace function public.ntf_roster_reminders()
returns table(recipient_id uuid, title text, content text)
language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_day date := (now() at time zone 'Asia/Baghdad')::date; g record; me public.profiles;
begin
  if not public.ntf_is_attendance_admin() then raise exception 'Forbidden' using errcode = '42501'; end if;
  select * into me from public.profiles where id = auth.uid();
  title := '⏰ تذكير: تحديث جدول دوام المناوبة';
  for g in
    select w.id, w.valid_until, m.boss, count(*) n, string_agg(p.full_name, '، ' order by p.full_name) names
    from public.work_schedules w join public.profiles p on p.work_schedule_id = w.id join public.departments d on d.id = p.department_id
    left join public.departments u on u.id = d.parent_id
    cross join lateral (select coalesce(case when d.manager_id = p.id then d.deputy_manager_id else d.manager_id end, nullif(u.manager_id, p.id)) boss) m
    where w.type = 'roster' and w.valid_until is not null and m.boss is not null
      and (extract(dow from v_day) in (4, 5) or w.valid_until - v_day between 0 and 3)
      and not (coalesce(p.is_retired, false) and (p.retirement_date is null or v_day >= p.retirement_date))
      and not attendance_private.silent_employee(array[p.id], v_day)
      and (me.admin_role in ('developer', 'general') or coalesce(p.governorate, 'karbala') = coalesce(me.governorate, 'karbala'))
    group by w.id, w.valid_until, m.boss
  loop
    content := format('يجب تحديث جدول دوام %s (%s) أو سيتم اعتماد الجدول الحالي للأسبوع القادم تلقائياً.', case when g.n = 1 then 'الموظف' else 'الموظفين' end, g.names);
    if public.ntf_put(g.boss, 'system', title, content, jsonb_build_object('schedule_id', g.id, 'valid_until', g.valid_until, 'type', 'roster_expiry_reminder'),
         format('roster_reminder_%s_%s_%s_%s', g.id, g.valid_until, g.boss, v_day)) then
      recipient_id := g.boss; return next;
    end if;
  end loop;
end $$;

-- ── 6. الإغلاق ────────────────────────────────────────────────────────────────
drop policy if exists "Authenticated can insert notifications" on public.system_notifications;
revoke all on public.system_notifications from public, anon, authenticated;
grant select on public.system_notifications to authenticated;
grant update (is_read) on public.system_notifications to authenticated; -- علامة القراءة فقط، والسياسة تقصرها على صاحبها

do $$ declare f record; begin
  for f in select p.oid::regprocedure sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'ntf\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('ntf_attendance', 'ntf_substitute_prompt', 'ntf_admin_notice', 'ntf_roster_reminders') then
      execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
  -- صمام أمان: يتوقف الترحيل إن بقي أي منفذ إدراج
  if has_table_privilege('authenticated', 'public.system_notifications', 'insert') or has_table_privilege('anon', 'public.system_notifications', 'select,insert,update,delete')
     or has_column_privilege('authenticated', 'public.system_notifications', 'metadata', 'update')
     or exists (select 1 from pg_policy where polrelid = 'public.system_notifications'::regclass and polcmd in ('a', '*')) then
    raise exception 'D274: notification table still writable'; end if;
  -- أي دالة بصلاحية المستدعي متاحة للمستخدم وتكتب إشعاراً ستتعطل: أوقف الترحيل بدل كسرها بصمت
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and not p.prosecdef and p.prosrc ~* 'insert\s+into\s+(public\.)?system_notifications'
      and has_function_privilege('authenticated', p.oid, 'execute')) then raise exception 'D274: invoker function still inserts notifications'; end if;
end $$;
commit;
