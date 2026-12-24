-- D272-B / BE-LEV-02 — تصحيحات على زمنيات الصباحي (D271) كشفتها المراجعة
-- 1) الحضور قبل بداية الزمنية كان يُسقط البصمة كلها بخطأ Unauthorized
-- 2) تقليص الزمنية أو إلغاؤها لا يعيد الدقائق إلى رصيد «كل 7 ساعات = يوم»
-- 3) طلبان متزامنان يتجاوزان سقف الساعتين
-- 4) خلل السجل المالي لموظف كان يمنع اعتماد زمنيات غيره (convert_cumulative_time)
-- 5) من يحسم الطلب أولاً يظهر اسمه في سجل إشعارات الطرف الآخر، سواء كان المدير أو البديل
begin;
set local lock_timeout = '5s';

do $$
declare f text; g text;
begin
  f := pg_get_functiondef('public.tof_on_punch_trigger()'::regprocedure);
  g := replace(f, 'set status = ''canceled'', cancellation_status = ''approved'', time_duration_minutes = 0', 'set status = ''canceled'', time_duration_minutes = 0');
  if g = f and position('cancellation_status = ''approved'', time_duration_minutes' in f) > 0 then raise exception 'Unexpected punch trigger'; end if;
  if g <> f then execute g; end if;

  f := pg_get_functiondef('public.tof_submit_morning(date,text,time,time,text)'::regprocedure);
  if position('pg_advisory_xact_lock' in f) = 0 then
    g := replace(f, 'select coalesce(sum(time_duration_minutes), 0)::int into v_existing',
      E'perform pg_advisory_xact_lock(hashtext(''tof:'' || v_uid::text));\n  select coalesce(sum(time_duration_minutes), 0)::int into v_existing');
    if g = f then raise exception 'Unexpected morning submit'; end if;
    execute g;
  end if;
end $$;

create or replace function public.tof_sync_cumulative()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_delta int;
begin
  -- الدقائق أُضيفت عند الاعتماد (is_deducted). نعيد الفرق عند التقليص، والكل عند الإلغاء.
  v_delta := (case when new.status = 'approved' and new.cancellation_status is distinct from 'approved'
                   then coalesce(new.time_duration_minutes, 0) else 0 end) - coalesce(old.time_duration_minutes, 0);
  if v_delta < 0 then
    update public.financial_records set cumulative_minutes_remaining = greatest(0, coalesce(cumulative_minutes_remaining, 0) + v_delta),
      last_modified_at = now() where user_id = new.user_id;
  end if;
  return new;
end $$;
revoke all on function public.tof_sync_cumulative() from public, anon, authenticated;
drop trigger if exists zz_tof_sync_cumulative on public.leave_requests;
create trigger zz_tof_sync_cumulative after update of time_duration_minutes, status, cancellation_status on public.leave_requests
  for each row when (new.leave_type = 'time_off' and old.status = 'approved' and old.is_deducted is true
    and old.cancellation_status is distinct from 'approved')
  execute function public.tof_sync_cumulative();

-- كل موظف في معاملة فرعية مستقلة: الخلل يبقى عنده وحده، ويُبلَّغ موارد محافظته، ويُعاد تلقائياً عند الاعتماد التالي
create or replace function public.convert_cumulative_time()
returns void language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare f record; v_days int; v_id uuid; v_gov text; v_err text; v_today date := (now() at time zone 'Asia/Baghdad')::date;
begin
  for f in select user_id, cumulative_minutes_remaining as mins from public.financial_records
           where cumulative_minutes_remaining >= 420 for update skip locked
  loop
    select coalesce(nullif(btrim(governorate), ''), 'karbala') into v_gov from public.profiles where id = f.user_id;
    begin
      v_days := f.mins / 420;
      insert into public.leave_requests (user_id, leave_type, start_date, end_date, days_count, status, leave_status, reason, is_deducted, converted_to_cumulative, created_at)
      values (f.user_id, 'cumulative_time', v_today, v_today, v_days, 'approved', 'approved', 'تحويل تلقائي للزمنيات المتراكمة (كل 7 ساعات = يوم)', true, true, now())
      returning id into v_id;
      update public.leave_requests set converted_to_cumulative = true
       where user_id = f.user_id and leave_type = 'time_off' and is_deducted = true and converted_to_cumulative = false;
      insert into public.leaves_details (user_id, year, leave_type, start_date, end_date, duration, created_at)
      values (f.user_id, extract(year from v_today)::int, 'cumulative_time', v_today, v_today, v_days, now());
      update public.financial_records set cumulative_minutes_remaining = f.mins % 420,
        remaining_leaves_balance = remaining_leaves_balance - v_days, last_modified_at = now() where user_id = f.user_id;
      insert into public.leave_history (leave_request_id, action_type, previous_balance, new_balance, actor_id, created_at)
      select v_id, 'cumulative_time_converted', remaining_leaves_balance + v_days, remaining_leaves_balance, f.user_id, now()
      from public.financial_records where user_id = f.user_id;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      select p.id, f.user_id, 'system_alert', 'تحويل زمنيات تراكمية',
        'تم تحويل ' || v_days || ' يوم إجازة اعتيادية للموظف لاكتمال ' || (v_days * 7) || ' ساعات زمنية.',
        jsonb_build_object('request_id', v_id, 'leave_type', 'cumulative_time', 'days', v_days), now()
      from public.profiles p where (p.role = 'admin' or p.admin_role = 'hr_supervisor') and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = v_gov;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      values (f.user_id, f.user_id, 'system_alert', 'تحويل زمنياتك التراكمية إلى إجازة',
        'تم اكتمال ' || (v_days * 7) || ' ساعات من رصيد زمنياتك، وحُوِّلت تلقائياً إلى ' || v_days || ' يوم إجازة اعتيادية وخُصمت من رصيدك.',
        jsonb_build_object('request_id', v_id, 'leave_type', 'cumulative_time', 'days', v_days), now());
    exception when others then
      v_err := sqlerrm;
      raise warning 'convert_cumulative_time: % (%)', f.user_id, v_err;
      insert into public.system_notifications (recipient_id, sender_id, type, title, content, metadata, created_at)
      select p.id, f.user_id, 'system_alert', 'سجل مالي يحتاج تصحيحاً',
        'تعذر تحويل الزمنيات المتراكمة للموظف (' || coalesce(e.full_name, '') || '). راجع سجله المالي ورصيد إجازاته: ' || v_err,
        jsonb_build_object('employee_id', f.user_id, 'kind', 'cumulative_failed'), now()
      from public.profiles p join public.profiles e on e.id = f.user_id
      where p.admin_role in ('hr', 'hr_supervisor', 'developer') and coalesce(nullif(btrim(p.governorate), ''), 'karbala') = v_gov
        and not exists (select 1 from public.system_notifications n where n.recipient_id = p.id
          and n.metadata->>'kind' = 'cumulative_failed' and n.metadata->>'employee_id' = f.user_id::text and n.is_read is false);
    end;
  end loop;
end $$;
revoke all on function public.convert_cumulative_time() from public, anon, authenticated;

do $$
declare f text := pg_get_functiondef('public.core_settle_request_approval(uuid,uuid,text,text)'::regprocedure); g text;
begin
  if position('D272' in f) = 0 then
    g := regexp_replace(f, 'and recipient_id <> p_approver_id\s+and is_read = false;', E'and recipient_id <> p_approver_id\n      and (case when v_leave_type = ''time_off'' then type = ''leave_request'' and created_at >= now() - interval ''60 days'' -- D272\n                else is_read = false end);');
    if g = f then raise exception 'Unexpected settle function'; end if;
    execute g;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
