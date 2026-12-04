SELECT p.proname, pg_get_functiondef(p.oid)
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public'
  AND (pg_get_functiondef(p.oid) ILIKE '%معتمد من البديل%' OR p.proname ILIKE '%leave%' OR p.proname ILIKE '%movement%' OR p.proname ILIKE '%release%');
