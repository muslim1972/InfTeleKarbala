-- D224. Aggregate server measurements only. No URLs, IP addresses or session IDs.
begin;
set local lock_timeout='3s';
create schema monitor_private;
revoke all on schema monitor_private from public,anon,authenticated;
create table monitor_private.traffic (
 minute timestamptz primary key, requests int not null, peak int not null,
 failures jsonb not null, sampled timestamptz not null
);
create table monitor_private.presence (
 minute timestamptz, governorate text, accounts int not null, primary key(minute,governorate)
);
create table monitor_private.codes (
 device uuid references public.kiosk_devices(id) on delete cascade,
 issued timestamptz not null, issuer uuid, suffix varchar(4) not null,
 primary key(device,issued)
);
create table monitor_private.resets (
 actor uuid not null, employee uuid not null, happened timestamptz default now(), cleared int not null
);
revoke all on all tables in schema monitor_private from public,anon,authenticated;
create function monitor_private.record_code() returns trigger language plpgsql security definer
set search_path=pg_catalog as $$
begin
 if tg_op='INSERT' or new.activation_code is distinct from old.activation_code then
   insert into monitor_private.codes values(new.id,clock_timestamp(),auth.uid(),right(new.activation_code,4));
 end if;
 return new;
end $$;
revoke all on function monitor_private.record_code() from public,anon,authenticated;
create trigger d224_kiosk_history after insert or update of activation_code on public.kiosk_devices
for each row execute function monitor_private.record_code();

-- The client already sends a visible-page pulse every 55–65 s.
create function monitor_private.sample() returns void language sql set search_path=pg_catalog as $$
 insert into monitor_private.presence
 select date_trunc('minute',now()),p.governorate,count(distinct s.user_id)
 from public.app_session_presence a join auth.sessions s on s.id=a.session_id
 join public.profiles p on p.id=s.user_id
 where a.seen_at>=now()-interval '90 seconds' and p.governorate is not null
 group by p.governorate
 union all select date_trunc('minute',now()),'',0
 on conflict(minute,governorate) do update set accounts=excluded.accounts;
$$;
revoke all on function monitor_private.sample() from public,anon,authenticated;
select monitor_private.sample();
select cron.schedule('d224-presence','* * * * *','select monitor_private.sample()');
select cron.schedule('d224-retention','*/5 * * * *',$job$
 delete from monitor_private.traffic where minute<now()-interval '2 days';
 delete from monitor_private.presence where minute<now()-interval '2 days';
 delete from monitor_private.codes where issued<now()-interval '30 days';
$job$);

create function monitor_private.authorize(g text) returns void language plpgsql set search_path=pg_catalog as $$
begin
 perform public.core_require_aal2_if_enrolled();
 if nullif(g,'') is null or not exists(select from public.profiles p where p.id=auth.uid()
   and (p.admin_role in ('developer','it_supervisor') or (p.admin_role='general' and p.governorate=g)))
 then raise exception 'Forbidden' using errcode='42501'; end if;
end $$;
revoke all on function monitor_private.authorize(text) from public,anon,authenticated;

create function public.monitor_minutes(p_gov text,p_requests time,p_accounts time)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare
 t timestamptz:=date_trunc('minute',now());
 d date:=(now() at time zone 'Asia/Baghdad')::date;
 r timestamptz:=coalesce((d+p_requests) at time zone 'Asia/Baghdad',t);
 a timestamptz:=coalesce((d+p_accounts) at time zone 'Asia/Baghdad',t);
 n int;
 traffic monitor_private.traffic;
begin
 perform monitor_private.authorize(p_gov);
 if r>t or a>t or date_trunc('minute',r)<>r or date_trunc('minute',a)<>a then
  raise exception 'Invalid minute' using errcode='22023';
 end if;
 select * into traffic from monitor_private.traffic where minute=r and sampled>=least(now(),r+interval '1 minute')-interval '25 seconds';
 if a=t then
  select count(distinct s.user_id) into n from public.app_session_presence v join auth.sessions s on s.id=v.session_id
   join public.profiles p on p.id=s.user_id where v.seen_at>=now()-interval '90 seconds' and p.governorate=p_gov;
 else
  select coalesce(max(accounts) filter(where governorate=p_gov),0) into n from monitor_private.presence
    where minute=a having count(*)>0;
 end if;
 return jsonb_build_object('time',to_char(t at time zone 'Asia/Baghdad','HH24:MI'),
 'requests',traffic.requests,'peak',traffic.peak,'failures',traffic.failures,'sampled',traffic.sampled,
 'accounts',n,'connections',(select count(*) from pg_stat_activity where datname=current_database()
   and state='active' and backend_type='client backend' and pid<>pg_backend_pid()));
end $$;
revoke all on function public.monitor_minutes(text,time,time) from public,anon;
grant execute on function public.monitor_minutes(text,time,time) to authenticated;

create function public.monitor_terminals(p_gov text,p_device uuid default null,p_days int default 10)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare k public.kiosk_devices;
begin
 perform monitor_private.authorize(p_gov);
 if p_days is null or p_days not in (10,20,30) then raise exception 'Invalid duration'; end if;
 if p_device is null then
  return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name),'[]'::jsonb)
   from public.kiosk_devices where governorate=p_gov);
 end if;
 select * into strict k from public.kiosk_devices where id=p_device and governorate=p_gov;
 return (
  with history as (
    select issued,issuer,suffix,row_number() over(order by issued desc) as position
    from monitor_private.codes where device=k.id and issued>=now()-make_interval(days=>p_days)
  ), entries as (
    select 1 as position,right(k.activation_code,4) as suffix,h.issued,h.issuer
    from (values(1)) v(n) left join history h on h.position=v.n and h.suffix=right(k.activation_code,4)
    union all
    select position,suffix,issued,issuer from history where position>1
  )
  select jsonb_agg(jsonb_build_object('code','******'||x.suffix,'issued',x.issued,
   'issuer',p.full_name,'current',x.position=1) order by x.position)
  from entries x left join public.profiles p on p.id=x.issuer
 );
end $$;
revoke all on function public.monitor_terminals(text,uuid,int) from public,anon;
grant execute on function public.monitor_terminals(text,uuid,int) to authenticated;

create or replace function public.admin_reset_user_rate_limit(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare target public.profiles; cleared_count int;
begin
 select * into strict target from public.profiles where id=p_user_id;
 perform monitor_private.authorize(target.governorate);
 if target.id=auth.uid() or (target.admin_role is not null and target.admin_role::text not in ('','employee'))
    or target.role is distinct from 'user' then raise exception 'Protected account' using errcode='42501'; end if;
 delete from public.api_rate_limits l where l.ip_address in
 ('login:'||nullif(lower(trim(target.username)),''),'login:'||nullif(lower(trim(target.job_number)),''))
 and not exists(select from public.profiles p where p.id<>target.id and
  l.ip_address in ('login:'||lower(trim(p.username)),'login:'||lower(trim(p.job_number))));
 get diagnostics cleared_count=row_count;
 insert into monitor_private.resets(actor,employee,cleared) values(auth.uid(),target.id,cleared_count);
 return jsonb_build_object('success',true,'cleared',cleared_count);
end $$;
revoke all on function public.admin_reset_user_rate_limit(uuid) from public,anon;
grant execute on function public.admin_reset_user_rate_limit(uuid) to authenticated;
-- One bounded test per operator per minute. Never store the payload.
create table monitor_private.transfer_limits (
 actor uuid, mode text, started timestamptz not null, primary key(actor,mode)
);
revoke all on monitor_private.transfer_limits from public,anon,authenticated;
create function public.monitor_transfer(p_gov text,p_mode text,p_body text default '')
returns text language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform monitor_private.authorize(p_gov);
 if p_mode is null or p_mode not in ('probe','upload','download') then raise exception 'Invalid test'; end if;
 insert into monitor_private.transfer_limits as limits values(auth.uid(),p_mode,now())
 on conflict(actor,mode) do update set started=now() where limits.started<=now()-interval '60 seconds';
 if not found then raise exception 'Wait before retry' using errcode='PT429'; end if;
 if p_mode='probe' and p_body='' then return 'ok'; end if;
 if p_mode='upload' and octet_length(p_body)=262144 then return 'received'; end if;
 if p_mode='download' and p_body='' then
  return (select string_agg(md5(gen_random_uuid()::text),'') from generate_series(1,8192));
 end if;
 raise exception 'Invalid test';
end $$;
revoke all on function public.monitor_transfer(text,text,text) from public,anon;
grant execute on function public.monitor_transfer(text,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
