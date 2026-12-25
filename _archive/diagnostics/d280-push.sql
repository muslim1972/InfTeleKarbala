begin transaction read only;
\d public.push_log
select 'fn', p.proname, pg_get_function_identity_arguments(p.oid) from pg_proc p where pronamespace='public'::regnamespace and proname ~ 'push';
select 'cols', table_name, column_name from information_schema.columns where table_schema='public' and (column_name ~* 'push|onesignal' or table_name ~* 'push|device');
select 'log', event_type, count(*) from (select to_jsonb(l)->>'event_type' event_type from public.push_log l) x group by 2 order by 3 desc limit 15;
select 'active 7d', count(distinct actor_id) from public.system_notifications where created_at>now()-interval '7 days';
select pg_get_functiondef('public.push_flush'::regproc);
rollback;
