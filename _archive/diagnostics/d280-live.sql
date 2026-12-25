begin transaction read only;
select 'result', coalesce(result,'(null)'), count(*), max(sent_at) from public.push_log where sent_at > now()-interval '6 hours' group by 2 order by 3 desc;
select 'job', j.jobname, d.status, count(*), max(d.end_time) from cron.job_run_details d join cron.job j using(jobid) where j.jobname like 'lvx%' and d.end_time>now()-interval '3 hours' group by 2,3;
select 'rights', r, has_function_privilege(r,'public.push_result(uuid,jsonb)','execute') from unnest(array['anon','authenticated','service_role']) r;
rollback;
