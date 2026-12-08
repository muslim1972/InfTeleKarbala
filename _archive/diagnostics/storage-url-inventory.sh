#!/bin/bash
# جرد قراءة فقط: الأعمدة النصية التي تخزن روابط تخزين عامة
docker exec -i supabase-db psql -U postgres -tA <<'SQL'
DO $$
DECLARE r record; n bigint;
BEGIN
 FOR r IN SELECT table_schema s, table_name t, column_name c FROM information_schema.columns
   WHERE table_schema='public' AND data_type IN ('text','character varying','jsonb','ARRAY') LOOP
   EXECUTE format('SELECT count(*) FROM %I.%I WHERE %I::text LIKE %L', r.s, r.t, r.c, '%/storage/v1/object/%') INTO n;
   IF n>0 THEN RAISE NOTICE '%.% = %', r.t, r.c, n; END IF;
 END LOOP;
END $$;
SELECT bucket_id, count(*), pg_size_pretty(sum((metadata->>'size')::bigint)) FROM storage.objects GROUP BY 1 ORDER BY 2 DESC;
SELECT policyname, cmd, roles, left(coalesce(qual,''),140) FROM pg_policies WHERE schemaname='storage' AND cmd IN ('SELECT','ALL') ORDER BY 1;
SQL
echo "=== nginx-frontend headers ==="; grep -nE 'add_header|location|include' /home/muslim/inftelekarbala/nginx-frontend/nginx.conf /home/muslim/inftelekarbala/nginx-frontend/security-headers.conf | cut -c1-220
