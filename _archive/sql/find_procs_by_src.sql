SELECT p.proname
FROM pg_proc p
JOIN pg_namespace n ON p.pronamespace = n.oid
WHERE n.nspname = 'public'
  AND (p.prosrc ILIKE '%معتمد من البديل%' OR p.prosrc ILIKE '%انفكاك%' OR p.prosrc ILIKE '%long_regular%');
