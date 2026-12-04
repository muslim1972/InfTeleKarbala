SELECT jobid, jobname, schedule, command FROM cron.job;
SELECT p.proname
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (p.proname ILIKE '%roster%' OR p.proname ILIKE '%shift%' OR p.proname ILIKE '%night%' OR p.proname ILIKE '%attendance%');
