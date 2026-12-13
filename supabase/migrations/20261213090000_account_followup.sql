BEGIN;
CREATE TABLE public.account_events (
 employee uuid NOT NULL, actor uuid, kind text NOT NULL CHECK(kind IN ('change','request')),
 happened timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX account_events_history ON public.account_events(employee,happened DESC);
ALTER TABLE public.account_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.track_password_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public.account_events(employee,actor,kind) VALUES(NEW.id,auth.uid(),'change');
 RETURN NEW;
END $$;
CREATE TRIGGER account_password_changed AFTER UPDATE OF encrypted_password ON auth.users
 FOR EACH ROW WHEN (NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password)
 EXECUTE FUNCTION public.track_password_change();

CREATE FUNCTION public.account_followup(p_gov text,p_employee uuid DEFAULT NULL,p_request boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 me public.profiles;
 target public.profiles;
 recipient uuid;
 result jsonb;
BEGIN
 me:=public.core_require_role(ARRAY['developer','it_supervisor','general']);
 IF coalesce(me.admin_role,'') NOT IN ('developer','it_supervisor','general')
 OR (me.admin_role='general' AND me.governorate IS DISTINCT FROM p_gov) THEN
  RAISE insufficient_privilege;
 END IF;
 IF p_request THEN
  SELECT * INTO target FROM public.profiles WHERE id=p_employee AND governorate=p_gov
   AND is_retired IS NOT TRUE AND coalesce(role,'user') NOT IN ('visitor','kiosk') FOR UPDATE;
  IF NOT FOUND OR target.id=me.id THEN RAISE insufficient_privilege; END IF;
  IF EXISTS(SELECT FROM public.account_events WHERE employee=p_employee AND actor IS NOT NULL AND kind='request' AND happened>now()-interval '30 minutes') THEN
   RAISE EXCEPTION 'recent_request';
  END IF;
  SELECT id INTO recipient FROM public.profiles
   WHERE id<>p_employee AND is_retired IS NOT TRUE AND (governorate=p_gov OR admin_role='developer')
   AND ((position_title LIKE '%معاون مدير المديرية%' AND (role='admin' OR admin_role IN ('general','developer','hr'))) OR admin_role IN ('general','developer'))
   ORDER BY (position_title LIKE '%معاون مدير المديرية%') DESC NULLS LAST,(governorate=p_gov) DESC NULLS LAST,(admin_role='general') DESC NULLS LAST,id LIMIT 1;
  IF recipient IS NULL THEN RAISE EXCEPTION 'no_recipient'; END IF;
  INSERT INTO public.system_notifications(recipient_id,sender_id,type,title,content,metadata)
   VALUES(recipient,me.id,'forgot_password','طلب استعادة كلمة المرور',
    'أحال '||me.full_name||' طلب استعادة حساب '||target.full_name||' للتحقق من الهوية قبل الاستعادة.',
    jsonb_build_object('employee_id',target.id,'employee_name',target.full_name,'request_only',true,'requested_by',me.id));
  INSERT INTO public.account_events(employee,actor,kind) VALUES(target.id,me.id,'request');
 END IF;
 WITH population AS (
 SELECT p.id,p.full_name AS name,p.dept_text AS dept,u.last_sign_in_at AS login,
 EXISTS(SELECT FROM auth.mfa_factors f WHERE f.user_id=p.id AND f.status='verified') AS mfa,
 CASE WHEN r.last_attempt>now()-interval '15 minutes' AND r.last_attempt>coalesce(u.last_sign_in_at,'-infinity') THEN r.attempts END AS attempts,
 (SELECT max(happened) FROM public.account_events WHERE employee=p.id AND kind='change') AS changed,
 (SELECT max(happened) FROM public.account_events WHERE employee=p.id AND kind='request') AS requested,
 p.auth_revoked_at='2026-12-10 00:29:26.777135+03' AND u.updated_at=p.auth_revoked_at AND coalesce(u.last_sign_in_at,'-infinity')<p.auth_revoked_at AS rotated
 FROM public.profiles p JOIN auth.users u ON u.id=p.id
 LEFT JOIN public.api_rate_limits r ON r.ip_address='login:'||lower(trim(p.username))
 WHERE p.governorate=p_gov AND p.is_retired IS NOT TRUE AND coalesce(p.role,'user') NOT IN ('visitor','kiosk')
 AND (p_employee IS NULL OR p.id=p_employee)
 ), details AS (
 SELECT x.*,CASE WHEN requested>coalesce(greatest(login,changed),'-infinity') THEN 'طلب محال'
 WHEN rotated THEN 'تغيير أمني سابق' WHEN attempts>0 THEN 'محاولات بلا دخول لاحق' ELSE 'لا مؤشر حالياً' END AS state,
 (SELECT jsonb_agg(jsonb_build_object('at',e.happened,'kind',e.kind,'by',coalesce(t.full_name,'النظام أو جهة غير مسجلة')) ORDER BY e.happened DESC)
 FROM public.account_events e LEFT JOIN public.profiles t ON t.id=e.actor WHERE e.employee=x.id) AS history
 FROM population x)
 SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY (state='لا مؤشر حالياً'),name),'[]') INTO result FROM details d;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.track_password_change(),public.account_followup(text,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_followup(text,uuid,boolean) TO authenticated;
COMMIT;
