#!/bin/bash
docker exec -i supabase-db psql -U postgres -tA <<'SQL'
SELECT 'TABLE', c.relname, c.relrowsecurity, c.reltuples::bigint,
 has_table_privilege('anon', c.oid, 'SELECT') anon_sel, has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE') anon_write
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='itpc' AND c.relkind IN ('r','v') ORDER BY 2;
SELECT 'POLICY', tablename, policyname, cmd, roles, left(coalesce(qual,''),90), left(coalesce(with_check,''),60) FROM pg_policies WHERE schemaname='itpc' ORDER BY 2;
SELECT 'FUNC', p.proname, p.prosecdef, has_function_privilege('anon', p.oid, 'EXECUTE') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='itpc';
SQL
grep -n 'PGRST_DB_SCHEMAS' /home/muslim/inftelekarbala/supabase/docker/.env /home/muslim/inftelekarbala/supabase/docker/docker-compose.yml
