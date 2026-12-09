#!/bin/bash
# C8: تنظيف مراجع وحذف الحسابات التجريبية الـ 16 + تدوير كلمات مرور جميع حسابات 123456 بكلمات قوية عشوائية
set -e
docker exec -i supabase-db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -tA <<'SQL'
BEGIN;

CREATE TEMP TABLE _test_ids AS
SELECT id FROM public.profiles
WHERE id = ANY (ARRAY[
  '1a6be572-f400-4389-8852-75e1cc5254a5'::uuid,
  '80a7053d-0f73-410c-a827-2b9fadcd8209'::uuid,
  'b818b2d5-6552-4c0a-9b58-c328f26f1af7'::uuid,
  '5fe1c541-04f6-486a-b074-128bd5a64afb'::uuid,
  'dd947e98-1199-4cdd-822b-963c5f518106'::uuid,
  '0b68b05a-7bd8-41d7-b3ef-23df82fa59d5'::uuid,
  'a2e73bbb-7f2a-4a05-aa19-56b794f46054'::uuid,
  'df7e815c-b11c-4fab-9be5-5d4253ce8c7e'::uuid,
  '4b16b87b-04ba-4bc7-8958-462f74b8c073'::uuid,
  'b53b076e-9a84-4122-b1c5-0c105fd1c6cf'::uuid,
  '16b5d298-3f1a-4987-a28c-da16b5389cc6'::uuid,
  'dacc72fc-d425-4ed4-b13d-310c855896aa'::uuid,
  '599e32f0-96c2-489d-9de4-3e0a34860008'::uuid,
  'fda64d07-c3c3-48e0-8124-b93b34c00a36'::uuid,
  '26113edc-cc2a-4c8d-b074-272c069a3849'::uuid,
  'f4896a33-a708-442b-941c-e235cf42f009'::uuid
]);

-- 1) فك الارتباط / حذف المراجع الأجنبية للـ 16 حساباً تجريبياً فقط ديناميكياً
DO $$
DECLARE
  fk RECORD;
  v_nullable BOOLEAN;
BEGIN
  FOR fk IN
    SELECT
      con.conrelid::regclass AS tbl,
      ns.nspname AS sch,
      cl.relname AS tbl_name,
      att.attname AS col
    FROM pg_constraint con
    JOIN pg_class cl ON cl.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = cl.relnamespace
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = con.conkey[1]
    WHERE con.contype = 'f'
      AND con.confrelid IN ('public.profiles'::regclass, 'auth.users'::regclass)
      AND con.conrelid NOT IN ('public.profiles'::regclass)
  LOOP
    SELECT attnotnull = false INTO v_nullable
    FROM pg_attribute
    WHERE attrelid = fk.tbl AND attname = fk.col;

    IF v_nullable AND fk.col IN ('created_by', 'updated_by', 'manager_id', 'deputy_manager_id', 'approved_by_id', 'printed_by_id', 'supervisor_id', 'substitute_id', 'actor_id', 'sender_id') THEN
      EXECUTE format('UPDATE %s SET %I = NULL WHERE %I IN (SELECT id FROM _test_ids)', fk.tbl, fk.col, fk.col);
    ELSE
      EXECUTE format('DELETE FROM %s WHERE %I IN (SELECT id FROM _test_ids)', fk.tbl, fk.col);
    END IF;
  END LOOP;
END $$;

DELETE FROM public.profiles WHERE id IN (SELECT id FROM _test_ids);
DELETE FROM auth.users WHERE id IN (SELECT id FROM _test_ids);

-- 2) تدوير كلمات مرور جميع الحسابات الحقيقية المتبقية ذات كلمة 123456
DO $$
DECLARE
  r RECORD;
  v_up TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_lo TEXT := 'abcdefghjkmnpqrstuvwxyz';
  v_di TEXT := '23456789';
  v_sy TEXT := '@#!$%&*';
  v_pw TEXT;
  v_bytes BYTEA;
BEGIN
  FOR r IN
    SELECT p.id, p.full_name, p.username, p.job_number, p.role, coalesce(p.admin_role,'') AS admin_role, coalesce(p.governorate,'') AS governorate
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    WHERE u.encrypted_password = extensions.crypt('123456', u.encrypted_password)
    ORDER BY p.governorate, p.admin_role DESC, p.full_name
  LOOP
    v_bytes := extensions.gen_random_bytes(10);
    v_pw :=
      substr(v_up, (get_byte(v_bytes,0) % length(v_up)) + 1, 1) ||
      substr(v_lo, (get_byte(v_bytes,1) % length(v_lo)) + 1, 1) ||
      substr(v_di, (get_byte(v_bytes,2) % length(v_di)) + 1, 1) ||
      substr(v_sy, (get_byte(v_bytes,3) % length(v_sy)) + 1, 1) ||
      substr(v_lo, (get_byte(v_bytes,4) % length(v_lo)) + 1, 1) ||
      substr(v_di, (get_byte(v_bytes,5) % length(v_di)) + 1, 1) ||
      substr(v_up, (get_byte(v_bytes,6) % length(v_up)) + 1, 1) ||
      substr(v_di, (get_byte(v_bytes,7) % length(v_di)) + 1, 1) ||
      substr(v_lo, (get_byte(v_bytes,8) % length(v_lo)) + 1, 1) ||
      substr(v_sy, (get_byte(v_bytes,9) % length(v_sy)) + 1, 1);

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(v_pw, extensions.gen_salt('bf')),
        updated_at = now()
    WHERE id = r.id;

    UPDATE public.profiles
    SET auth_revoked_at = now()
    WHERE id = r.id;

    DELETE FROM auth.sessions WHERE user_id = r.id;
    DELETE FROM auth.refresh_tokens WHERE user_id::uuid = r.id;

    RAISE NOTICE 'ROTATED|%|%|%|%|%|%|%', r.full_name, coalesce(r.username,''), coalesce(r.job_number,''), r.role, r.admin_role, r.governorate, v_pw;
  END LOOP;
END $$;

COMMIT;
SQL
