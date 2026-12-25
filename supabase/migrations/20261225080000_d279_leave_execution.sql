-- D279 / BE-LEV-04 — نفاذ الطلب عند صمت المدير، وإغلاق الشهر: طبقة معزولة ببادئة lvx_
-- العقد: bricks/LEV-04-leave-execution/BRICK.md
-- تقرأ طلبات LEV-02 (الزمنيات) و LEV-03 (الاعتيادية) ولا تنسخ منطقها. الحالة في القاعدة تبقى pending حتى القرار،
-- والمحركات تسأل دالة واحدة: هل الطلب محتسب الآن؟ (lvx_counts)
begin;
set local lock_timeout = '5s';

-- ── 1. المخطط ────────────────────────────────────────────────────────────────
alter table public.leave_requests
  add column if not exists starts_at timestamptz,
  add column if not exists manager_at timestamptz,
  add column if not exists effective_from timestamptz,
  add column if not exists auto_approved_at timestamptz;
comment on column public.leave_requests.starts_at is 'D279: لحظة بداية الزمنية أو الاعتيادية';
comment on column public.leave_requests.manager_at is 'D279: لحظة وصول الطلب إلى مدير القسم (بعد رد البديل أو انتهاء مهلته)';
comment on column public.leave_requests.effective_from is 'D279: نفاذ بلا رفض منذ هذه اللحظة. null = قُدّم بأقل من 30 دقيقة أو بأثر رجعي، فيبقى الرفض متاحاً حتى نهاية الشهر';
comment on column public.leave_requests.auto_approved_at is 'D279: اعتُمد آلياً لإغلاق تقرير الشهر';

-- silent: لم يرد البديل خلال 5 دقائق فعُدّ موافقاً
alter table public.leave_requests drop constraint if exists leave_requests_substitute_status_check;
alter table public.leave_requests add constraint leave_requests_substitute_status_check
  check (substitute_status = any (array['none', 'pending', 'approved', 'rejected', 'silent']));

create index if not exists lvx_pending_idx on public.leave_requests(starts_at)
  where status = 'pending' and leave_type in ('time_off', 'regular');

create table if not exists public.lvx_push_tickets (
  ticket uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.lvx_push_tickets enable row level security;
revoke all on public.lvx_push_tickets from public, anon, authenticated;

-- ── 2. القواعد ───────────────────────────────────────────────────────────────
-- هل يُحتسب الطلب في تقرير البصمة الآن؟ معتمد، أو بلغ موعده ولم يُرفض ولم يُسحب.
-- بلا SET عمداً لتُدمج داخل الاستعلام؛ لا تقرأ جدولاً.
create or replace function public.lvx_counts(p_status text, p_modification text, p_starts timestamptz)
returns boolean language sql stable as $$
  select coalesce(p_status = 'approved' or (p_status = 'pending' and p_starts <= now() and p_modification is distinct from 'canceled'), false)
$$;

create or replace function public.lvx_month(p_date date) returns text language sql immutable set search_path to 'pg_catalog' as $$
  select (array['كانون الثاني','شباط','آذار','نيسان','أيار','حزيران','تموز','آب','أيلول','تشرين الأول','تشرين الثاني','كانون الأول'])[extract(month from p_date)::int]
$$;

-- أول لحظة بعد شهر الطلب بتوقيت بغداد. يبدأ العمل بالإغلاق من كانون الأول 2026
create or replace function public.lvx_closes_at(p_date date) returns timestamptz language sql stable set search_path to 'pg_catalog' as $$
  select case when p_date >= date '2026-12-01' then (date_trunc('month', p_date::timestamp) + interval '1 month') at time zone 'Asia/Baghdad' end
$$;

create or replace function public.lvx_start(l public.leave_requests)
returns timestamptz language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare v timestamp; t time;
begin
  if l.leave_type = 'time_off' then
    v := l.start_date + coalesce(l.leave_start_time, time '08:00');
  elsif l.leave_shifts is not null then
    select min(w.s) into v from public.rlv_windows(l.user_id, l.start_date, l.leave_shifts) w;
  else
    select d.start_time::time into t from public.profiles p join public.work_schedules s on s.id = p.work_schedule_id
      join public.work_schedule_days d on d.schedule_id = s.id and d.day_of_week = extract(dow from l.start_date)::int
     where p.id = l.user_id and (s.type = 'special' or coalesce(s.name, '') like '%دوام خاص%') and d.start_time is not null limit 1;
    if t is null then select h.morning_start into t from public.get_effective_work_hours(l.start_date, public.rlv_gov(l.user_id)) h; end if;
    v := l.start_date + coalesce(t, time '08:00');
  end if;
  return coalesce(v, l.start_date + time '08:00') at time zone 'Asia/Baghdad';
end $$;

-- سبب منع قرار المدير على طلب معلق (null = مسموح). كل مسار قرار يمر بها.
create or replace function public.lvx_refusal(l public.leave_requests, p_action text)
returns text language sql stable security definer set search_path to 'pg_catalog' as $$
  select case
    when l.leave_type not in ('time_off', 'regular') or l.status <> 'pending' or l.starts_at is null then null
    when now() >= public.lvx_closes_at(l.start_date) then format('أُغلق تقرير شهر %s، والطلب معتمد لهذا الغرض.', public.lvx_month(l.start_date))
    when p_action = 'rejected' and l.effective_from <= now() then 'حلّ موعد الطلب قبل القرار فنفّذه الموظف، ولم يعد الرفض متاحاً. يمكنك الموافقة فقط.'
  end
$$;

-- ── 3. ختم التوقيت عند التقديم والوصول، ومنع الرفض بعد النفاذ ──────────────────
create or replace function public.lvx_stamp()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_block text;
begin
  -- ما قبل كانون الأول 2026 خارج القاعدة: تقاريره صدرت
  if new.start_date is null or new.start_date < date '2026-12-01' or coalesce(new.is_mandatory, false) then return new; end if;
  if tg_op = 'INSERT' then
    new.manager_at := null; new.effective_from := null; new.auto_approved_at := null; new.starts_at := null;
  elsif old.status = 'pending' and new.status = 'rejected' then
    v_block := public.lvx_refusal(old, 'rejected');
    if v_block is not null then raise exception '%', v_block using errcode = 'P0001'; end if;
  end if;
  if new.status <> 'pending' then return new; end if;

  if new.starts_at is null then
    new.starts_at := public.lvx_start(new);
  elsif new.start_date is distinct from old.start_date then     -- موعد جديد: تُحتسب المهلة من جديد
    new.starts_at := public.lvx_start(new); new.manager_at := null; new.effective_from := null;
  elsif (new.leave_start_time, new.leave_shifts) is distinct from (old.leave_start_time, old.leave_shifts)
        and coalesce(old.effective_from > now(), true) then      -- النافذ لا يتغير موعده بتقليص البصمة
    new.starts_at := public.lvx_start(new);
    if new.effective_from is not null then new.effective_from := new.starts_at; end if;
  end if;

  if new.manager_at is null and new.substitute_status is distinct from 'pending' then
    new.manager_at := now();
    new.effective_from := case when new.starts_at - date_trunc('minute', now()) >= interval '30 minutes' then new.starts_at end;
  end if;
  return new;
end $$;

-- ── 4. البطاقات والتنبيه الخارجي من المهام الدورية ────────────────────────────
create or replace function public.lvx_label(l public.leave_requests) returns text language sql stable security definer set search_path to 'pg_catalog' as $$
  select case l.leave_type when 'regular' then 'إجازة اعتيادية ' || public.rlv_period(l)
    else format('إجازة زمنية يوم %s من %s إلى %s', l.start_date, to_char(l.leave_start_time, 'HH24:MI'), to_char(l.leave_end_time, 'HH24:MI')) end
$$;

create or replace function public.lvx_card(p_to uuid, p_type text, p_title text, p_content text, l public.leave_requests, p_meta jsonb default '{}')
returns void language sql security definer set search_path to 'pg_catalog' as $$
  insert into public.system_notifications(recipient_id, sender_id, actor_id, type, title, content, is_read, metadata, created_at)
  select p_to, coalesce(auth.uid(), l.user_id), coalesce(auth.uid(), l.user_id), p_type, p_title, p_content, false,
    jsonb_build_object('request_id', l.id, 'leave_type', l.leave_type, 'time_off_subtype', l.time_off_subtype) || p_meta, now()
  where p_to is not null
$$;

-- الطلب ببديل يصل إلى المدير بنص واحد: اسم البديل فقط، سواء وافق أو انقضت مهلته
create or replace function public.lvx_manager_card(p_request uuid)
returns void language plpgsql security definer set search_path to 'pg_catalog' as $$
declare l public.leave_requests; v_name text; v_sub text;
begin
  select * into l from public.leave_requests where id = p_request;
  select full_name into v_name from public.profiles where id = l.user_id;
  select full_name into v_sub from public.profiles where id = l.substitute_id;
  insert into public.system_notifications(recipient_id, sender_id, actor_id, type, title, content, is_read, metadata, created_at)
  select l.supervisor_id, l.user_id, coalesce(auth.uid(), l.user_id), 'leave_request', case l.leave_type when 'regular' then 'طلب إجازة اعتيادية' else 'طلب إجازة زمنية' end,
    format('الموظف (%s) يطلب %s، والبديل (%s).', v_name, public.lvx_label(l), v_sub), false,
    jsonb_build_object('request_id', l.id, 'leave_type', l.leave_type, 'time_off_subtype', l.time_off_subtype, 'with_request', l.with_request,
      'employee_name', v_name, 'substitute_id', l.substitute_id, 'substitute_name', v_sub), now()
  where l.supervisor_id is not null;
end $$;

-- لا سر يُحفظ في القاعدة: تذكرة عشوائية لمرة واحدة، تستبدلها دالة الإرسال بهوية صاحب الحدث عبر service_role
create or replace function public.lvx_push(p_actor uuid)
returns void language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v uuid;
begin
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return; end if;
  delete from public.lvx_push_tickets where created_at < now() - interval '10 minutes';
  insert into public.lvx_push_tickets(actor_id) values (p_actor) returning ticket into v;
  execute 'select net.http_post(url := $1, body := $2, timeout_milliseconds := 5000)' using 'http://functions:9000/send-notification', jsonb_build_object('ticket', v);
exception when others then raise warning 'lvx_push: %', sqlerrm;   -- التنبيه الخارجي لا يعطل المهمة
end $$;

create or replace function public.lvx_redeem_ticket(p_ticket uuid)
returns uuid language sql security definer set search_path to 'pg_catalog' as $$
  delete from public.lvx_push_tickets where ticket = p_ticket and created_at > now() - interval '2 minutes' returning actor_id
$$;

-- ── 5. كل دقيقة: مهلة البديل، وحلول الموعد بلا قرار ────────────────────────────
create or replace function public.lvx_tick()
returns int language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare r record; l public.leave_requests; v_n int := 0; v_name text;
begin
  perform set_config('app.trusted_leave_rpc', 'true', true);
  for r in select id from public.leave_requests where status = 'pending' and leave_type in ('time_off', 'regular') and substitute_status = 'pending'
      and coalesce(is_mandatory, false) = false and coalesce(is_archived, false) = false and modification_type is distinct from 'canceled'
      and created_at <= now() - interval '5 minutes' and start_date >= date_trunc('month', public.rlv_today()) order by created_at limit 200
  loop
    begin
      update public.leave_requests set substitute_status = 'silent' where id = r.id and status = 'pending' and substitute_status = 'pending' returning * into l;
      if not found then continue; end if;
      select full_name into v_name from public.profiles where id = l.user_id;
      perform public.lvx_manager_card(l.id);
      update public.system_notifications set is_read = false, type = 'leave_fyi', title = 'للعلم: عُددت موافقاً على التكليف',
        content = format('مضت 5 دقائق دون رد، فعُددت بديلاً موافقاً عن (%s) في %s.', v_name, public.lvx_label(l)),
        metadata = metadata || jsonb_build_object('is_substitute_action', false, 'is_actionable', false, 'can_acknowledge', true)
       where recipient_id = l.substitute_id and type = 'substitute_request' and metadata->>'request_id' = l.id::text;
      perform public.lvx_card(l.user_id, 'lvx_info', 'وصل طلبك إلى مدير القسم', 'لم يرد البديل خلال 5 دقائق فعُدّ موافقاً، ووصل طلبك إلى مدير القسم وبديله.', l);
      perform public.lvx_push(l.user_id);
      v_n := v_n + 1;
    exception when others then raise warning 'lvx_tick % : %', r.id, sqlerrm; end;
  end loop;

  for l in select * from public.leave_requests x where x.status = 'pending' and x.leave_type in ('time_off', 'regular')
      and x.starts_at > now() - interval '10 minutes' and x.starts_at <= now() and x.created_at < x.starts_at and x.modification_type is distinct from 'canceled'
      and not exists (select 1 from public.system_notifications n where n.recipient_id = x.user_id and n.type = 'lvx_started'
        and n.created_at > now() - interval '1 day' and n.metadata->>'request_id' = x.id::text)
  loop
    begin
      perform public.lvx_card(l.user_id, 'lvx_started', 'حلّ موعد طلبك دون قرار',
        case when l.effective_from is not null then 'يمكنك التنفيذ الآن. يبقى الطلب بانتظار الموافقة، ولم يعد رفضه متاحاً.'
             else 'يمكنك التنفيذ، لكن الطلب وصل إلى المدير قبل موعده بأقل من 30 دقيقة، فله أن يرفضه حتى نهاية الشهر.' end, l);
      perform public.lvx_push(l.user_id);
    exception when others then raise warning 'lvx_tick % : %', l.id, sqlerrm; end;
  end loop;
  return v_n;
end $$;

-- ── 6. إغلاق الشهر: كل معلق يُعتمد، والمسحوب يُلغى ─────────────────────────────
create or replace function public.lvx_close()
returns int language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare r record; l public.leave_requests; v_n int := 0; v_month text; v_name text; v_to uuid; v_err text;
begin
  perform set_config('app.trusted_leave_rpc', 'true', true);
  for r in select id, modification_type, start_date, user_id from public.leave_requests where status = 'pending' and leave_type in ('time_off', 'regular')
      and coalesce(is_mandatory, false) = false and coalesce(is_archived, false) = false and start_date >= date '2026-12-01'
      and start_date < date_trunc('month', public.rlv_today()) order by created_at
  loop
    begin
      v_month := public.lvx_month(r.start_date);
      if r.modification_type = 'canceled' then
        update public.leave_requests set status = 'canceled', leave_status = 'canceled', cancellation_status = 'none', is_read_by_employee = true where id = r.id and status = 'pending';
        continue;
      end if;
      update public.leave_requests set status = 'approved', leave_status = 'approved', auto_approved_at = now(), is_read_by_employee = true,
        substitute_status = case when substitute_status = 'pending' then 'silent' else substitute_status end where id = r.id and status = 'pending';
      if not found then continue; end if;
      select * into l from public.leave_requests where id = r.id;
      if l.status <> 'approved' then continue; end if;            -- باشر دوامه أول يوم فأُلغيت
      select full_name into v_name from public.profiles where id = l.user_id;
      perform public.lvx_card(l.user_id, 'lvx_month_closed', 'اعتُمد طلبك', format('انتهى الشهر دون قرار من مدير القسم، فاعتُمد طلبك: %s.', public.lvx_label(l)), l);
      for v_to in select distinct i from unnest(array[l.supervisor_id, l.tof_deputy_id]) i where i is not null and i <> l.user_id loop
        perform public.lvx_card(v_to, 'lvx_month_closed', 'تم اعتماده لإغلاق تقرير شهر ' || v_month,
          format('طلب الموظف (%s): %s.', v_name, public.lvx_label(l)), l, jsonb_build_object('month_closed', v_month, 'employee_name', v_name));
      end loop;
      v_n := v_n + 1;
    exception when others then
      v_err := sqlerrm;
      raise warning 'lvx_close % : %', r.id, v_err;
      -- لا فشل صامت: موارد المحافظة تُبلَّغ، والمحاولة تتكرر كل ساعة
      perform public.ntf_put(p.id, 'system_alert', 'طلب لم يُغلق مع الشهر', format('تعذر اعتماد طلب إجازة للموظف (%s) عند إغلاق شهر %s: %s', (select full_name from public.profiles where id = r.user_id), v_month, v_err),
        jsonb_build_object('request_id', r.id), 'lvx_close_' || r.id)
      from public.profiles p where p.admin_role in ('hr', 'hr_supervisor') and p.is_retired is not true and public.rlv_gov(p.id) = public.rlv_gov(r.user_id);
    end;
  end loop;
  if to_regclass('cron.job_run_details') is not null then    -- سجل مهمة الدقيقة لا يتراكم
    execute $q$delete from cron.job_run_details d using cron.job j where j.jobid = d.jobid and j.jobname = 'lvx_tick' and d.end_time < now() - interval '2 days'$q$;
  end if;
  return v_n;
end $$;

-- ── 7. رفض بعد التنفيذ ────────────────────────────────────────────────────────
create or replace function public.lvx_reject_note(p_request uuid)
returns text language sql stable security definer set search_path to 'pg_catalog' as $$
  select case when l.starts_at <= now() then E'\nحلّ موعد الطلب قبل الرفض، لذلك يظهر في تقرير البصمة: '
    || case when l.leave_type = 'regular' then 'غائب.' when l.time_off_subtype = 'shift_start' then 'تأخير.' when l.time_off_subtype = 'shift_end' then 'مغادرة مبكرة.' else 'مغادرة أثناء الدوام.' end else '' end
  from public.leave_requests l where l.id = p_request
$$;

-- سجل الصباحي حُفظ بلا مخالفة لأن الطلب كان محتسباً؛ يُصحَّح من البصمات نفسها. المناوب يُحسب من جدوله ديناميكياً.
create or replace function public.lvx_restore_violation(l public.leave_requests)
returns void language plpgsql security definer set search_path to 'pg_catalog' as $$
declare r record; h record; s record; v_in time; v_out time; v_n int; v_from time; v_to time; v_notes text; v_status text;
begin
  if l.leave_type <> 'time_off' or public.tof_is_roster(l.user_id) then return; end if;
  select * into h from public.get_effective_work_hours(l.start_date, public.rlv_gov(l.user_id));
  v_from := coalesce(h.morning_start, time '08:00') + interval '30 minutes'; v_to := coalesce(h.morning_end, time '15:00') - interval '30 minutes';
  select d.start_time::time as a, d.end_time::time as b into s from public.profiles p join public.work_schedules w on w.id = p.work_schedule_id
    join public.work_schedule_days d on d.schedule_id = w.id and d.day_of_week = extract(dow from l.start_date)::int
   where p.id = l.user_id and (w.type = 'special' or coalesce(w.name, '') like '%دوام خاص%') and d.start_time is not null and d.end_time is not null limit 1;
  if s.a is not null then v_from := s.a; v_to := s.b; end if;
  select greatest(v_from, max(x.leave_end_time) filter (where x.time_off_subtype = 'shift_start')), least(v_to, min(x.leave_start_time) filter (where x.time_off_subtype = 'shift_end'))
    into v_from, v_to from public.leave_requests x where x.user_id = l.user_id and x.leave_type = 'time_off' and x.start_date = l.start_date and x.id <> l.id
     and public.lvx_counts(x.status, x.modification_type, x.starts_at);
  for r in select * from public.attendance_records a where a.employee_id = l.user_id and (coalesce(a.check_in, a.created_at) at time zone 'Asia/Baghdad')::date = l.start_date for update loop
    select min(x), max(x), count(*) into v_in, v_out, v_n from (select date_trunc('minute', t at time zone 'Asia/Baghdad')::time as x
      from public.tof_real_punches(r.raw_punches) t where (t at time zone 'Asia/Baghdad')::date = l.start_date) q;
    v_notes := coalesce(r.notes, ''); v_status := r.status;
    if l.time_off_subtype = 'shift_start' and v_in > v_from then
      v_notes := regexp_replace(v_notes, 'تأخير (عودة من الزمنية|صباحي) [(][^)]*[)]', '', 'g') || format(' | تأخير صباحي (%s دقيقة)', floor(extract(epoch from v_in - v_from) / 60)::int);
      v_status := 'late';
    elsif l.time_off_subtype = 'shift_end' and v_n > 1 and v_out < v_to then
      v_notes := regexp_replace(v_notes, '(خروج مبكر قبل الزمنية|مغادرة مبكرة) [(][^)]*[)]', '', 'g') || format(' | مغادرة مبكرة (%s دقيقة)', floor(extract(epoch from v_to - v_out) / 60)::int);
      v_status := case when r.status = 'late' then 'late' else 'early_leave' end;
    elsif l.time_off_subtype = 'mid_shift' and v_n > 2 then
      v_notes := v_notes || format(' | خروج أثناء الدوام بزمنية مرفوضة (%s–%s)', to_char(l.leave_start_time, 'HH24:MI'), to_char(l.leave_end_time, 'HH24:MI'));
    else continue; end if;
    update public.attendance_records set status = v_status, notes = nullif(btrim(regexp_replace(v_notes, '(\s*\|\s*)+', ' | ', 'g'), ' |'), '') where id = r.id;
  end loop;
end $$;

create or replace function public.lvx_on_reject()
returns trigger language plpgsql security definer set search_path to 'pg_catalog' as $$
declare v_name text; v_dept text; v_text text; v_n int;
begin
  begin perform public.lvx_restore_violation(new); exception when others then raise warning 'lvx_on_reject % : %', new.id, sqlerrm; end;
  select p.full_name, (select btrim(d.name::text) from public.departments d where d.id = p.department_id) into v_name, v_dept from public.profiles p where p.id = new.user_id;
  v_text := format('%s مقدمة من الموظف (%s) في (%s) وتم رفضها بعد التنفيذ. يرجى مراجعة الموضوع واتخاذ القرار المناسب.', public.lvx_label(new), v_name, coalesce(v_dept, 'تشكيل غير محدد'));
  perform public.lvx_card(p.id, 'lvx_rejected_late', 'رفض بعد التنفيذ', v_text, new, jsonb_build_object('employee_name', v_name)) from public.profiles p
   where p.admin_role in ('biometric', 'attendance_supervisor') and p.is_retired is not true and p.id <> new.user_id and public.rlv_gov(p.id) = public.rlv_gov(new.user_id);
  get diagnostics v_n = row_count;
  if v_n = 0 then   -- لا مشرف بصمة في المحافظة: مشرفو المستوى نفسه
    perform public.lvx_card(s.id, 'lvx_rejected_late', 'رفض بعد التنفيذ', v_text, new, jsonb_build_object('employee_name', v_name)) from public.ntf_supervisors(new.user_id) s;
  end if;
  return new;
end $$;

-- الطلب الذي حلّ موعده يبقى في السجل: لا يحذفه صاحبه من المتصفح
create or replace function public.lvx_guard_delete()
returns trigger language plpgsql set search_path to 'pg_catalog' as $$
begin
  if current_user in ('authenticated', 'anon') and old.user_id = auth.uid() and old.starts_at <= now() then
    raise exception 'حلّ موعد الطلب فلا يُحذف' using errcode = '42501';
  end if;
  return old;
end $$;

-- ── 8. حالة أزرار المدير بتوقيت الخادم (تحل محل rlv_can_return في الواجهة: طلب واحد عند الفتح) ──
create or replace function public.lvx_decision_state(p_request uuid)
returns jsonb language plpgsql stable security definer set search_path to 'pg_catalog' as $$
declare l public.leave_requests; v_sub text; v_returnable boolean;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into l from public.leave_requests where id = p_request and leave_type in ('time_off', 'regular');
  if not found or not (auth.uid() is not distinct from l.supervisor_id or auth.uid() is not distinct from l.tof_deputy_id
       or coalesce(public.get_my_admin_role(), '') in ('developer', 'general', 'it_supervisor', 'hr', 'hr_supervisor')) then return null; end if;
  select full_name into v_sub from public.profiles where id = l.substitute_id;
  v_returnable := l.leave_type = 'regular' or (l.time_off_subtype in ('shift_start', 'shift_end') and public.tof_is_roster(l.user_id));
  return jsonb_build_object('can_approve', public.lvx_refusal(l, 'approved') is null, 'can_reject', public.lvx_refusal(l, 'rejected') is null,
    'can_return', public.rlv_can_return(l.id), 'show_return', v_returnable and not coalesce(l.is_mandatory, false),
    'started', l.starts_at <= now(), 'short_notice', l.manager_at is not null and l.effective_from is null,
    'substitute_name', v_sub, 'month_closed', case when l.auto_approved_at is not null or (l.status = 'pending' and now() >= public.lvx_closes_at(l.start_date)) then public.lvx_month(l.start_date) end,
    'next_change_ms', case when l.starts_at > now() then ceil(extract(epoch from l.starts_at - now()) * 1000) end);
end $$;

-- ── 9. تعديل الدوال المشتركة (يتوقف الترحيل إن اختلف النص المتوقع) ─────────────
create or replace function pg_temp.d279(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $f$
declare f text := replace(pg_get_functiondef(p_fn), E'\r', '');
begin
  if position(replace(p_old, E'\r', '') in f) = 0 then raise exception 'D279: unexpected body of %: %', p_fn, left(p_old, 70); end if;
  execute replace(f, replace(p_old, E'\r', ''), replace(p_new, E'\r', ''));
end $f$;

select pg_temp.d279('public.rlv_guard_direct()', 'new.is_mandatory, new.created_at)', 'new.is_mandatory, new.created_at, new.starts_at, new.manager_at, new.effective_from, new.auto_approved_at)');
select pg_temp.d279('public.rlv_guard_direct()', 'old.is_mandatory, old.created_at)', 'old.is_mandatory, old.created_at, old.starts_at, old.manager_at, old.effective_from, old.auto_approved_at)');

-- 9-أ. المحركات تسأل lvx_counts
select pg_temp.d279('public.evaluate_morning_shift_daily_attendance(date)', $o$lr.status = 'approved'$o$, $n$public.lvx_counts(lr.status, lr.modification_type, lr.starts_at)$n$);
select pg_temp.d279('public.evaluate_morning_shift_daily_attendance(date)', $o$user_id = v_emp.id and status = 'approved'$o$, $n$user_id = v_emp.id and public.lvx_counts(status, modification_type, starts_at)$n$);
select pg_temp.d279('public.roster_evaluate_day(uuid,date)', $o$AND status = 'approved'$o$, $n$AND public.lvx_counts(status, modification_type, starts_at)$n$);
select pg_temp.d279('public.get_supervised_employee_monthly_report(uuid,integer,integer)', $o$l.status IN ('approved', 'active')$o$,
  $n$(l.status IN ('approved', 'active') OR public.lvx_counts(l.status, l.modification_type, l.starts_at))$n$);
select pg_temp.d279('public.rlv_shift_covered(uuid,date,text)', $o$l.status = 'approved'$o$, $n$public.lvx_counts(l.status, l.modification_type, l.starts_at)$n$);
select pg_temp.d279('public.tof_roster_evaluate()', $o$r.status = 'approved'$o$, $n$public.lvx_counts(r.status, r.modification_type, r.starts_at)$n$);
select pg_temp.d279('public.tof_on_punch_trigger()', $o$v_req.status = 'approved'$o$, $n$public.lvx_counts(v_req.status, v_req.modification_type, v_req.starts_at)$n$);
select pg_temp.d279('public.tof_roster_on_punch()', $o$r.status = 'approved'$o$, $n$public.lvx_counts(r.status, r.modification_type, r.starts_at)$n$);
select pg_temp.d279('public.ntf_substitute_prompt(text)', $o$q.status = 'approved'$o$, $n$public.lvx_counts(q.status, q.modification_type, q.starts_at)$n$);

-- 9-ب. القطع التلقائي للنافذ المعلق: لم يُخصم شيء بعد، فلا شيء يُعاد
select pg_temp.d279('public.rlv_on_punch()', $o$status = 'approved'$o$, $n$public.lvx_counts(status, modification_type, starts_at)$n$);
select pg_temp.d279('public.rlv_apply_cut(uuid)', $o$l.status <> 'approved'$o$, $n$not public.lvx_counts(l.status, l.modification_type, l.starts_at)$n$);
select pg_temp.d279('public.rlv_apply_cut(uuid)', $o$  v_unpaid := v_old_unpaid - v_new_unpaid;$o$,
$n$  v_unpaid := v_old_unpaid - v_new_unpaid;
  if l.status = 'pending' then v_paid := 0; v_unpaid := 0; v_new_unpaid := v_old_unpaid; end if; -- D279$n$);
select pg_temp.d279('public.rlv_punch_preview(uuid)', $o$x.status = 'approved'$o$, $n$public.lvx_counts(x.status, x.modification_type, x.starts_at)$n$);
select pg_temp.d279('public.rlv_punch_preview(uuid)', $o$'message', case when r.days = 0$o$, $n$'message', case when l.status = 'pending' then -- D279
        case when r.days = 0 then 'أنت في إجازة اعتيادية بانتظار الموافقة. تثبيت البصمة الآن يعني مباشرتك الدوام، فيُلغى الطلب كله.'
             else format('أنت في إجازة اعتيادية بانتظار الموافقة. تثبيت البصمة الآن يعني مباشرتك الدوام، فتصير الإجازة %s بدل %s.', r.days, l.days_count) end
      when r.days = 0$n$);

-- 9-ج. بوابة خروج المناوب: البديل مطلوب ولو كان الطلب بانتظار الموافقة
select pg_temp.d279('public.tof_roster_active_exit(uuid,timestamp with time zone)', $o$l.status = 'approved'$o$,
  $n$(l.status = 'approved' or (l.status = 'pending' and l.modification_type is distinct from 'canceled'))$n$);
select pg_temp.d279('public.tof_release_exit(uuid,text)', $o$l.status <> 'approved'$o$,
  $n$not (l.status = 'approved' or (l.status = 'pending' and l.modification_type is distinct from 'canceled'))$n$);
select pg_temp.d279('public.tof_exit_gate(uuid)', 'لديه زمنية معتمدة ويريد', 'لديه زمنية حلّ موعدها ويريد');

-- 9-د. قرار المدير
select pg_temp.d279('public.process_leave_approval(uuid,text,text)', $o$    IF p_action = 'rejected' THEN$o$,
$n$    IF public.lvx_refusal(v_request, p_action) IS NOT NULL THEN -- D279
        RETURN jsonb_build_object('success', false, 'code', 'LVX_LOCKED', 'message', public.lvx_refusal(v_request, p_action));
    END IF;

    IF p_action = 'rejected' THEN$n$);
select pg_temp.d279('public.process_leave_approval(uuid,text,text)', $o$    v_request RECORD;$o$, $n$    v_request public.leave_requests;$n$);
select pg_temp.d279('public.core_settle_request_approval(uuid,uuid,text,text)', $o$    insert into public.system_notifications (
        recipient_id, sender_id, type, title, content, is_read, metadata, created_at
    ) values (
        v_requester_id,$o$,
$n$    if p_action = 'rejected' and v_leave_type in ('time_off', 'regular') then -- D279
        v_emp_content := v_emp_content || coalesce(public.lvx_reject_note(p_request_id), '');
    end if;

    insert into public.system_notifications (
        recipient_id, sender_id, type, title, content, is_read, metadata, created_at
    ) values (
        v_requester_id,$n$);
select pg_temp.d279('public.handle_leave_state_machine()', $o$AND (COALESCE(NEW.is_mandatory, false) = false) THEN$o$,
$n$AND (COALESCE(NEW.is_mandatory, false) = false)
      AND NOT (NEW.auto_approved_at IS NOT NULL AND OLD.auto_approved_at IS NULL) THEN -- D279$n$);
select pg_temp.d279('public.rlv_can_return(uuid)', $o$and l.substitute_id is null$o$, $n$and l.substitute_id is null and l.effective_from > now()$n$);
select pg_temp.d279('public.cleanup_orphaned_leave_request(uuid)', $o$    -- 3. تنفيذ الحذف$o$,
$n$    IF EXISTS (SELECT 1 FROM public.leave_requests l WHERE l.id = p_request_id AND l.leave_type IN ('time_off', 'regular')) THEN -- D279
        RETURN json_build_object('success', false, 'message', 'الزمنيات والإجازات الاعتيادية تبقى في السجل ولا تُحذف.');
    END IF;

    -- 3. تنفيذ الحذف$n$);

-- 9-هـ. البديل: مهلة 5 دقائق، ونص واحد للمدير
select pg_temp.d279('public.respond_to_substitute_request(uuid,text,text)', $o$    IF COALESCE(v_req.substitute_status, '') <> 'pending' OR$o$,
$n$    IF v_req.substitute_status = 'silent' THEN -- D279
        RETURN jsonb_build_object('success', false, 'message', 'مضت مهلة الدقائق الخمس، فعُددت موافقاً ووصل الطلب إلى مدير القسم.');
    END IF;

    IF COALESCE(v_req.substitute_status, '') <> 'pending' OR$n$);
select pg_temp.d279('public.respond_to_substitute_request(uuid,text,text)', $o$        IF v_req.supervisor_id IS NOT NULL THEN
            IF v_req.leave_type = 'time_off' THEN$o$,
$n$        IF v_req.leave_type IN ('time_off', 'regular') THEN -- D279
            PERFORM public.lvx_manager_card(p_request_id);
        ELSIF v_req.supervisor_id IS NOT NULL THEN
            IF v_req.leave_type = 'time_off' THEN$n$);
select pg_temp.d279(f::regprocedure, 'يرجى الموافقة أو الاعتذار.', 'يرجى الموافقة أو الاعتذار خلال 5 دقائق، وبعدها تُعدّ موافقاً.')
from unnest(array['public.rlv_submit(date,int,text[],boolean,uuid,text,text[],uuid)', 'public.tof_roster_submit(date,text,text,time,uuid,text)']) f;
select pg_temp.d279(f::regprocedure, 'بعد موافقته يصل إلى مدير %s وبديله.', 'يصل إلى مدير %s وبديله بعد موافقته أو بعد 5 دقائق بلا رد.')
from unnest(array['public.rlv_submit(date,int,text[],boolean,uuid,text,text[],uuid)', 'public.tof_roster_submit(date,text,text,time,uuid,text)']) f;
select pg_temp.d279('public.notify_leave_deputy(leave_requests)', 'sender_id, type, title, content, is_read, metadata, created_at)', 'sender_id, actor_id, type, title, content, is_read, metadata, created_at)');
select pg_temp.d279('public.notify_leave_deputy(leave_requests)', $o$values(deputy, l.user_id, 'leave_request'$o$, $n$values(deputy, l.user_id, coalesce(auth.uid(), l.user_id), 'leave_request'$n$);

-- 9-و. النافذ لا يُسحب ولا يُستبدل؛ يُقلَّص بالبصمة كالمعتمد
select pg_temp.d279('public.rlv_modify(uuid,text,text)', $o$  if l.status = 'pending' then$o$,
$n$  if l.status = 'pending' and l.effective_from <= now() then -- D279
    return jsonb_build_object('success', false, 'message', 'بدأت الإجازة. إن باشرت الدوام فثبّت بصمتك وتُقلَّص تلقائياً.');
  end if;
  if l.status = 'pending' then$n$);
select pg_temp.d279('public.rlv_submit(date,int,text[],boolean,uuid,text,text[],uuid)', $o$(src.status = 'pending' and src.modification_type = 'canceled') then$o$,
  $n$(src.status = 'pending' and (src.modification_type = 'canceled' or src.effective_from <= now())) then$n$);

-- 9-ز. الشهر المغلق مغلق: لا استثناء لطلب مُعاد من شهر سابق
create or replace function public.rlv_min_date(p_uid uuid default null, p_source uuid default null)
returns date language sql stable security definer set search_path to 'pg_catalog' as $$ select date_trunc('month', public.rlv_today()::timestamp)::date $$;

-- 9-ح. السجلات والاستمارة
select pg_temp.d279('public.tof_get_my_history(date,date)', 'p.full_name::text as decider_name',
  $n$case when l.auto_approved_at is not null then 'النظام، لإغلاق تقرير شهر ' || public.lvx_month(l.start_date) else p.full_name::text end as decider_name$n$);
select pg_temp.d279('public.tof_get_my_history(date,date)', ') as decider_position', $n$) || case when l.auto_approved_at is null then '' end as decider_position$n$);
select pg_temp.d279('public.tof_roster_context(date)', $o$'substitute_status', l.substitute_status,$o$,
  $n$'substitute_status', l.substitute_status, 'starts_at', l.starts_at,$n$);
select pg_temp.d279('public.rlv_print_data(uuid)', $o$l.substitute_status = 'approved')$o$, $n$l.substitute_status in ('approved', 'silent'))$n$);
select pg_temp.d279('public.rlv_print_data(uuid)', $o$'approved_by', (select full_name from public.profiles where id = l.decided_by)$o$,
  $n$'approved_by', case when l.auto_approved_at is not null then 'اعتُمدت لإغلاق تقرير شهر ' || public.lvx_month(l.start_date) else (select full_name from public.profiles where id = l.decided_by) end$n$);

-- ── 10. الصلاحيات ───────────────────────────────────────────────────────────
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as f, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'lvx\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', r.f);
    if r.proname = 'lvx_decision_state' then execute format('grant execute on function %s to authenticated', r.f); end if;
    if r.proname = 'lvx_redeem_ticket' then execute format('grant execute on function %s to service_role', r.f); end if;
    if r.proname = 'lvx_counts' then execute format('grant execute on function %s to postgres, service_role', r.f); end if;
    -- دوال يملكها postgres تستدعيها
    if r.proname in ('lvx_refusal', 'lvx_manager_card') then execute format('grant execute on function %s to postgres', r.f); end if;
  end loop;
end $$;

-- ── 11. الطلبات القائمة ──────────────────────────────────────────────────────
-- ما حلّ موعده قبل هذا القرار: يُحتسب، ويبقى للمدير حق الرفض حتى نهاية الشهر لأنه لم يُبلَّغ بالقاعدة. وما لم يحل: القاعدة العادية.
set local session_replication_role = replica;
update public.leave_requests l set starts_at = public.lvx_start(l) where l.status = 'pending' and l.leave_type in ('time_off', 'regular')
  and coalesce(l.is_mandatory, false) = false and l.start_date >= date '2026-12-01';
update public.leave_requests l set manager_at = coalesce(l.substitute_action_at, l.created_at),
  effective_from = case when l.starts_at > now() and l.starts_at - coalesce(l.substitute_action_at, l.created_at) >= interval '30 minutes' then l.starts_at end
 where l.starts_at is not null and l.status = 'pending' and l.substitute_status is distinct from 'pending';
set local session_replication_role = origin;

drop trigger if exists ac_lvx_stamp on public.leave_requests;
create trigger ac_lvx_stamp before insert or update on public.leave_requests for each row
  when (new.leave_type in ('time_off', 'regular')) execute function public.lvx_stamp();
drop trigger if exists ac_lvx_guard_delete on public.leave_requests;
create trigger ac_lvx_guard_delete before delete on public.leave_requests for each row
  when (old.status = 'pending' and old.leave_type in ('time_off', 'regular')) execute function public.lvx_guard_delete();
drop trigger if exists zz_lvx_rejected on public.leave_requests;
create trigger zz_lvx_rejected after update of status on public.leave_requests for each row
  when (old.status = 'pending' and new.status = 'rejected' and new.leave_type in ('time_off', 'regular') and new.starts_at <= now()
    and new.returned_for_substitute is not true and new.substitute_status is distinct from 'rejected')
  execute function public.lvx_on_reject();

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('lvx_tick', '* * * * *', 'SELECT public.lvx_tick();');
    perform cron.schedule('lvx_close', '0 * * * *', 'SELECT public.lvx_close();');
  end if;
end $$;
notify pgrst, 'reload schema';
commit;
