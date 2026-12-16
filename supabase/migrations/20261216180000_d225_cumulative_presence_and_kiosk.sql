-- D225: Cumulative per-minute active user counter (app + kiosk) immune to immediate logout cascade.
begin;
set local lock_timeout = '3s';

create table if not exists monitor_private.minute_users (
  minute timestamptz not null,
  governorate text not null,
  user_id uuid not null,
  primary key (minute, governorate, user_id)
);
revoke all on table monitor_private.minute_users from public, anon, authenticated;

create or replace function monitor_private.record_minute_user(p_user_id uuid)
returns void
language sql
security definer
set search_path = pg_catalog
as $$
  insert into monitor_private.minute_users (minute, governorate, user_id)
  select date_trunc('minute', now()), p.governorate, p.id
  from public.profiles p
  where p.id = p_user_id and p.governorate is not null and p.governorate <> ''
  on conflict (minute, governorate, user_id) do nothing;
$$;
revoke all on function monitor_private.record_minute_user(uuid) from public, anon, authenticated;

-- Hook 1: Record every foreground app user in the cumulative minute table before any logout can cascade-delete presence.
create or replace function public.app_session_window(p_view uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
 u uuid := auth.uid();
 sid uuid := (auth.jwt()->>'session_id')::uuid;
 started timestamptz;
 t timestamptz := statement_timestamp();
 strong boolean;
 remaining int;
begin
 select created_at into started from auth.sessions where id = sid and user_id = u;
 if started is null or p_view is null then raise exception 'Login required' using errcode = '42501'; end if;
 perform public.core_require_aal2_if_enrolled();
 strong := coalesce(auth.jwt()->>'aal' = 'aal2', false)
   and exists(select from auth.mfa_factors where user_id = u and status = 'verified');
 remaining := floor(extract(epoch from (started + interval '48 hours' - t)))::int;
 if strong and remaining <= 0 then
   update public.app_session_presence set seen_at = t where session_id = sid and trusted
     and view_id = p_view and seen_at >= t - interval '3 minutes';
   if not found then raise exception 'Login required' using errcode = '42501'; end if;
 else
   insert into public.app_session_presence values(sid, p_view, t, strong)
   on conflict(session_id) do update set seen_at = t, view_id = p_view, trusted = strong;
 end if;
 perform monitor_private.record_minute_user(u);
 return jsonb_build_object('trusted', strong, 'seconds', case when strong then greatest(remaining, 0) else 0 end);
end $$;
revoke all on function public.app_session_window(uuid) from public, anon;
grant execute on function public.app_session_window(uuid) to authenticated;

-- Hook 2: Server-side trigger for kiosk/biometric punches (zero extra client/kiosk privileges).
create or replace function monitor_private.record_attendance_activity()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if new.employee_id is not null then
    perform monitor_private.record_minute_user(new.employee_id);
  end if;
  return new;
end $$;
revoke all on function monitor_private.record_attendance_activity() from public, anon, authenticated;

drop trigger if exists d225_attendance_presence_trg on public.attendance_records;
create trigger d225_attendance_presence_trg
  after insert or update of check_in, check_out, time_leave_out, time_leave_return, raw_punches
  on public.attendance_records
  for each row
  execute function monitor_private.record_attendance_activity();

-- Update minute sampler to store the union of cumulative minute_users + live app_session_presence.
create or replace function monitor_private.sample()
returns void
language sql
set search_path = pg_catalog
as $$
  with combined as (
    select date_trunc('minute', now()) as m, governorate, user_id
    from monitor_private.minute_users
    where minute = date_trunc('minute', now())
    union
    select date_trunc('minute', now()) as m, p.governorate, s.user_id
    from public.app_session_presence a
    join auth.sessions s on s.id = a.session_id
    join public.profiles p on p.id = s.user_id
    where a.seen_at >= now() - interval '90 seconds'
      and p.governorate is not null
  )
  insert into monitor_private.presence (minute, governorate, accounts)
  select m, governorate, count(distinct user_id)::int
  from combined
  group by m, governorate
  union all
  select date_trunc('minute', now()), '', 0
  on conflict (minute, governorate) do update
    set accounts = greatest(monitor_private.presence.accounts, excluded.accounts);
$$;
revoke all on function monitor_private.sample() from public, anon, authenticated;

-- Update monitor_minutes to query cumulative union for both current and historical minutes.
create or replace function public.monitor_minutes(p_gov text, p_requests time, p_accounts time)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
 t timestamptz := date_trunc('minute', now());
 d date := (now() at time zone 'Asia/Baghdad')::date;
 r timestamptz := coalesce((d + p_requests) at time zone 'Asia/Baghdad', t);
 a timestamptz := coalesce((d + p_accounts) at time zone 'Asia/Baghdad', t);
 n int;
 n_hist int;
 n_cum int;
 traffic monitor_private.traffic;
begin
 perform monitor_private.authorize(p_gov);
 if r > t or a > t or date_trunc('minute', r) <> r or date_trunc('minute', a) <> a then
  raise exception 'Invalid minute' using errcode = '22023';
 end if;
 select * into traffic from monitor_private.traffic
  where minute = r and sampled >= least(now(), r + interval '1 minute') - interval '25 seconds';

 if a = t then
  select count(distinct uid)::int into n from (
    select u.user_id as uid from monitor_private.minute_users u
      where u.minute = t and u.governorate = p_gov
    union
    select s.user_id as uid from public.app_session_presence v
      join auth.sessions s on s.id = v.session_id
      join public.profiles p on p.id = s.user_id
      where v.seen_at >= now() - interval '90 seconds' and p.governorate = p_gov
  ) active_now;
 else
  select count(distinct user_id)::int into n_cum
    from monitor_private.minute_users
    where minute = a and governorate = p_gov;
  select max(accounts) filter (where governorate = p_gov) into n_hist
    from monitor_private.presence
    where minute = a
    having count(*) > 0;
  if n_hist is null and n_cum = 0 then
    n := null;
  else
    n := greatest(coalesce(n_hist, 0), coalesce(n_cum, 0));
  end if;
 end if;

 return jsonb_build_object(
   'time', to_char(t at time zone 'Asia/Baghdad', 'HH24:MI'),
   'requests', traffic.requests,
   'peak', traffic.peak,
   'failures', traffic.failures,
   'sampled', traffic.sampled,
   'accounts', n,
   'connections', (
     select count(*) from pg_stat_activity
     where datname = current_database()
       and state = 'active'
       and backend_type = 'client backend'
       and pid <> pg_backend_pid()
   )
 );
end $$;
revoke all on function public.monitor_minutes(text, time, time) from public, anon;
grant execute on function public.monitor_minutes(text, time, time) to authenticated;

-- Extend retention cron job to also prune minute_users older than 2 days.
select cron.schedule('d224-retention', '*/5 * * * *', $job$
  delete from monitor_private.traffic where minute < now() - interval '2 days';
  delete from monitor_private.presence where minute < now() - interval '2 days';
  delete from monitor_private.minute_users where minute < now() - interval '2 days';
  delete from monitor_private.codes where issued < now() - interval '30 days';
$job$);

notify pgrst, 'reload schema';
commit;
