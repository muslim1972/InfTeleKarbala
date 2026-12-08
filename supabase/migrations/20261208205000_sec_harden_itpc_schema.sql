-- المرحلة E: تحصين مخطط itpc (تطبيق band) — سحب صلاحيات anon وتقييد سياسات كتب المطالبة المالية
BEGIN;

-- 1. سحب كافة المنح من دور anon على مخطط itpc
REVOKE ALL ON SCHEMA itpc FROM anon;
REVOKE ALL ON ALL TABLES IN SCHEMA itpc FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA itpc FROM anon;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA itpc FROM anon;

-- منح الاستخدام للمصادق عليهم ودور الخدمة فقط
GRANT USAGE ON SCHEMA itpc TO authenticated, service_role;

-- 2. تقييد سياسات contract_demand_letters بـ itpc.get_my_role() IN ('admin', 'user') بدلاً من true
DROP POLICY IF EXISTS allow_all_demand_letters_select ON itpc.contract_demand_letters;
DROP POLICY IF EXISTS allow_all_demand_letters_insert ON itpc.contract_demand_letters;
DROP POLICY IF EXISTS allow_all_demand_letters_update ON itpc.contract_demand_letters;
DROP POLICY IF EXISTS allow_all_demand_letters_delete ON itpc.contract_demand_letters;

CREATE POLICY allow_all_demand_letters_select ON itpc.contract_demand_letters
  FOR SELECT TO authenticated
  USING ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

CREATE POLICY allow_all_demand_letters_insert ON itpc.contract_demand_letters
  FOR INSERT TO authenticated
  WITH CHECK ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

CREATE POLICY allow_all_demand_letters_update ON itpc.contract_demand_letters
  FOR UPDATE TO authenticated
  USING ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()))
  WITH CHECK ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

CREATE POLICY allow_all_demand_letters_delete ON itpc.contract_demand_letters
  FOR DELETE TO authenticated
  USING ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

-- 3. تقييد سياسات demand_letter_logs بـ itpc.get_my_role() IN ('admin', 'user') بدلاً من true
DROP POLICY IF EXISTS allow_all_demand_letter_logs_select ON itpc.demand_letter_logs;
DROP POLICY IF EXISTS allow_all_demand_letter_logs_insert ON itpc.demand_letter_logs;

CREATE POLICY allow_all_demand_letter_logs_select ON itpc.demand_letter_logs
  FOR SELECT TO authenticated
  USING ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

CREATE POLICY allow_all_demand_letter_logs_insert ON itpc.demand_letter_logs
  FOR INSERT TO authenticated
  WITH CHECK ((itpc.get_my_role() = ANY (ARRAY['admin'::text, 'user'::text])) AND (governorate = public.get_my_governorate()));

COMMIT;

NOTIFY pgrst, 'reload schema';
