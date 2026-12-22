-- D257. Only application supervision mandates enrollment. Preserve optional TOTP.
-- One-time account maintenance is deliberately separate from schema migrations.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE FUNCTION public.supervision_reason(emp uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(
  CASE p.admin_role WHEN 'developer' THEN 'مطوّر النظام' WHEN 'hr' THEN 'إشراف إدارة الموظفين'
  WHEN 'general' THEN 'الإشراف العام' WHEN 'finance' THEN 'إشراف المالية'
  WHEN 'biometric' THEN 'إشراف البصمة' WHEN 'media' THEN 'إشراف الإعلام'
  WHEN 'capacities' THEN 'إشراف السعات' WHEN 'it_supervisor' THEN 'إشراف تقنية المعلومات' END,
  CASE WHEN p.role='admin' OR nullif(trim(p.admin_role),'') IS NOT NULL THEN 'إشراف التطبيق' END,
  CASE WHEN p.is_training_supervisor THEN 'إشراف التدريب'
       WHEN p.has_kiosk_access THEN 'إشراف البصمة البايومترية' END)
 FROM public.profiles p WHERE p.id=emp AND p.role IN ('admin','user')
$$;
REVOKE ALL ON FUNCTION public.supervision_reason(uuid) FROM PUBLIC,anon,authenticated;
COMMIT;
