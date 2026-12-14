BEGIN;
-- One path per employee. Other appointments never become a second home.
CREATE FUNCTION public.reporting_path(emp uuid)
RETURNS TABLE(node uuid,label text,lvl int,depth int,lead_id uuid,alternate uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE path AS (
  SELECT d.*,ARRAY[d.id] seen FROM public.profiles p JOIN public.departments d
    ON d.id=p.department_id AND d.governorate=p.governorate WHERE p.id=emp
  UNION ALL
  SELECT d.*,t.seen||d.id FROM path t JOIN public.departments d
    ON d.id=t.parent_id AND d.governorate=t.governorate WHERE NOT d.id=ANY(t.seen)
 ), candidates AS (
  SELECT d.id,d.name::text,d.level,cardinality(d.seen) pos,
    CASE WHEN trim(d.name)='معاون مدير المديرية' THEN coalesce(b.id,m.id) ELSE coalesce(m.id,b.id) END selected,
    CASE WHEN trim(d.name)<>'معاون مدير المديرية' AND m.id IS NOT NULL AND b.id<>m.id THEN b.id END deputy
  FROM path d LEFT JOIN public.profiles m ON m.id=d.manager_id AND m.governorate=d.governorate
    AND m.is_retired IS NOT TRUE AND coalesce(m.administrative_status,'')='' AND m.role NOT IN ('visitor','kiosk')
  LEFT JOIN public.profiles b ON b.id=d.deputy_manager_id AND b.governorate=d.governorate AND b.id<>emp
    AND b.is_retired IS NOT TRUE AND coalesce(b.administrative_status,'')='' AND b.role NOT IN ('visitor','kiosk')
  WHERE d.manager_id IS DISTINCT FROM emp
 )
 SELECT * FROM candidates ORDER BY pos
$$;
REVOKE ALL ON FUNCTION public.reporting_path(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reporting_path(uuid) TO postgres;

CREATE OR REPLACE FUNCTION public.recovery_manager(emp uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT lead_id FROM public.reporting_path(emp) ORDER BY depth LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.core_resolve_approval_chain(p_user_id uuid)
RETURNS TABLE(manager_id uuid,manager_name text,dept_id uuid,dept_name text,dept_level integer,step_order integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE r record; used uuid[]:='{}';
BEGIN
 FOR r IN SELECT * FROM public.reporting_path(p_user_id) WHERE lead_id IS NOT NULL ORDER BY depth LOOP
   IF NOT r.lead_id=ANY(used) THEN
     used:=array_append(used,r.lead_id);
     manager_id:=r.lead_id;
     SELECT p.full_name INTO manager_name FROM public.profiles p WHERE p.id=r.lead_id;
     dept_id:=r.node; dept_name:=r.label; dept_level:=r.lvl; step_order:=cardinality(used);
     RETURN NEXT;
   END IF;
   EXIT WHEN r.lvl<=3;
 END LOOP;
 -- Preserve the existing explicit top-director approval exception only.
 IF cardinality(used)=0 THEN
   RETURN QUERY SELECT p.id,p.full_name::text,d.id,'الإدارة العليا'::text,1,1
    FROM public.profiles p JOIN public.departments d ON d.id=p.department_id AND d.governorate=p.governorate
    WHERE p.id=p_user_id AND d.manager_id=p.id AND d.parent_id IS NULL AND d.level=1;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_supervised_department_employees(p_department_id uuid)
RETURNS TABLE(id uuid,full_name text,job_number text,work_schedule_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_department_supervisor(p_department_id) OR NOT EXISTS(
  SELECT FROM public.profiles me JOIN public.departments d ON d.governorate=me.governorate WHERE d.id=p_department_id AND me.id=auth.uid()
 ) THEN RAISE insufficient_privilege; END IF;
 RETURN QUERY SELECT p.id,p.full_name::text,p.job_number::text,p.work_schedule_id
 FROM public.profiles p JOIN public.departments d ON d.id=p.department_id AND d.governorate=p.governorate
 WHERE p.id<>auth.uid() AND (d.id=p_department_id OR d.manager_id=p.id)
 AND (SELECT node FROM public.reporting_path(p.id) ORDER BY depth LIMIT 1)=p_department_id ORDER BY p.full_name;
END $$;
REVOKE ALL ON FUNCTION public.get_supervised_department_employees(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_supervised_department_employees(uuid) TO authenticated;

CREATE FUNCTION public.attendance_recipients(emp uuid)
RETURNS TABLE(primary_id uuid,backup_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH first_node AS (SELECT * FROM public.reporting_path(emp) WHERE lead_id IS NOT NULL ORDER BY depth LIMIT 1)
 SELECT CASE WHEN lvl=1 AND NOT EXISTS(SELECT FROM public.departments d JOIN public.profiles p ON p.governorate=d.governorate
   WHERE p.id=emp AND d.manager_id=emp AND trim(d.name)='معاون مدير المديرية')
   THEN public.recovery_officer(emp) ELSE lead_id END,
   CASE WHEN lvl>1 THEN alternate END FROM first_node
$$;
REVOKE ALL ON FUNCTION public.attendance_recipients(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_recipients(uuid) TO postgres;
CREATE FUNCTION public.my_attendance_recipients(emp uuid)
RETURNS TABLE(primary_id uuid,backup_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT r.* FROM public.attendance_recipients(emp) r WHERE auth.uid()=emp OR EXISTS(
 SELECT FROM public.profiles p JOIN public.profiles me ON me.governorate=p.governorate
 WHERE p.id=emp AND me.id=auth.uid() AND (public.is_privileged_user() OR public.is_department_supervisor(p.department_id)))
$$;
REVOKE ALL ON FUNCTION public.my_attendance_recipients(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_attendance_recipients(uuid) TO authenticated;

GRANT EXECUTE ON FUNCTION public.attendance_recipients(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.get_direct_supervisor_id(p_emp_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT primary_id FROM public.attendance_recipients(p_emp_id)),(
 SELECT b.id FROM public.profiles p JOIN public.profiles b ON b.governorate=p.governorate
 WHERE p.id=p_emp_id AND b.id<>p.id AND b.is_retired IS NOT TRUE AND b.admin_role IN ('biometric','attendance_supervisor','general')
 AND NOT EXISTS(SELECT FROM public.departments d WHERE d.manager_id=p.id AND d.level=1 AND d.governorate=p.governorate)
 ORDER BY CASE b.admin_role WHEN 'biometric' THEN 1 WHEN 'attendance_supervisor' THEN 2 ELSE 3 END LIMIT 1))
$$;
REVOKE ALL ON FUNCTION public.get_direct_supervisor_id(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_direct_supervisor_id(uuid) TO service_role;

-- Keep the installed shift evaluation rules intact. Stop on an unexpected function version.
DO $$
DECLARE def text; updated text; a int; b int;
BEGIN
 def:=pg_get_functiondef('public.closeout_prev_day_attendance(uuid,boolean)'::regprocedure);
 a:=strpos(def,'v_curr_dept := v_emp.department_id;');
 b:=strpos(def,'-- احتياط فقط إذا كان الموظف');
 IF a=0 OR b<=a THEN RAISE EXCEPTION 'Unexpected closeout implementation'; END IF;
 EXECUTE left(def,a-1)||'SELECT coalesce(array_remove(ARRAY[r.primary_id,r.backup_id],NULL),ARRAY[]::uuid[]) INTO v_recipients FROM public.attendance_recipients(p_employee_id) r;
    '||substr(def,b);
 def:=pg_get_functiondef('public.roster_evaluate_day(uuid,date)'::regprocedure);
 updated:=replace(def,'SELECT deputy_manager_id INTO v_dep_mgr FROM public.departments WHERE id = v_dept;',
 'SELECT backup_id INTO v_dep_mgr FROM public.attendance_recipients(p_emp);');
 IF updated=def THEN RAISE EXCEPTION 'Unexpected roster implementation'; END IF;
 EXECUTE updated;
 def:=pg_get_functiondef('public.trg_fn_fanout_duty_notif_to_deputy()'::regprocedure);
 a:=strpos(def,'SELECT d.deputy_manager_id INTO v_deputy_id');
 b:=strpos(def,'IF v_deputy_id IS NOT NULL THEN');
 IF a=0 OR b<=a THEN RAISE EXCEPTION 'Unexpected duty notification implementation'; END IF;
 EXECUTE left(def,a-1)||'SELECT r.alternate INTO v_deputy_id FROM public.reporting_path(NEW.sender_id) r
    WHERE r.lead_id=NEW.recipient_id ORDER BY r.depth LIMIT 1;
    '||substr(def,b);
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
