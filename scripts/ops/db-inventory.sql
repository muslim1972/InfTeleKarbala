\pset format unaligned
\pset tuples_only on
select case when n.nspname = 'public' then 'F|'||p.proname else 'F|'||n.nspname||'.'||p.proname end
from pg_proc p 
join pg_namespace n on n.oid=p.pronamespace 
left join pg_depend d on d.objid=p.oid and d.deptype='e' 
where n.nspname in ('public', 'itpc') and d.objid is null 
group by n.nspname, p.proname;

select case when n.nspname = 'public' then 'FO|'||p.proname||'|'||r.rolname||'|'||p.prosecdef else 'FO|'||n.nspname||'.'||p.proname||'|'||r.rolname||'|'||p.prosecdef end
from pg_proc p 
join pg_namespace n on n.oid=p.pronamespace 
join pg_roles r on r.oid=p.proowner
left join pg_depend d on d.objid=p.oid and d.deptype='e' 
where n.nspname in ('public', 'itpc') and d.objid is null 
group by n.nspname, p.proname, r.rolname, p.prosecdef;

select case when table_schema = 'public' then 'T|'||table_name else 'T|'||table_schema||'.'||table_name end
from information_schema.tables 
where table_schema in ('public', 'itpc');

select 'B|'||id from storage.buckets;

-- D255. A validated FK is not evidence that all previously imported days have parents.
SELECT 'SCHEDULE_LINKS|' || count(*) || '|' || (
  SELECT count(*)
  FROM pg_constraint c
  WHERE c.conrelid = 'public.work_schedule_days'::regclass
    AND c.confrelid = 'public.work_schedules'::regclass
    AND c.contype = 'f' AND c.convalidated AND c.confdeltype = 'c'
    AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'schedule_id')]
    AND c.confkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = c.confrelid AND attname = 'id')]
    AND 4 = (SELECT count(*) FROM pg_trigger t WHERE t.tgconstraint = c.oid AND t.tgisinternal AND t.tgenabled IN ('O','A'))
    AND NOT row_security_active(c.conrelid) AND NOT row_security_active(c.confrelid)
)
FROM public.work_schedule_days d
WHERE NOT EXISTS (SELECT FROM public.work_schedules s WHERE s.id=d.schedule_id);

-- Required read-only controls. No user records are selected.
select 'CONTROL|' || count(*) || '|' || (select count(*) from storage.buckets where public)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','itpc') and c.relkind in ('r','p') and not c.relrowsecurity;

select 'RPC_GUARD|'
  || (
    select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','itpc') and p.prosecdef and has_function_privilege('anon', p.oid, 'EXECUTE')
      and p.proname not in (
        'authenticate_training_student','get_active_training_poll','get_login_profile',
        'get_random_training_questions','get_server_time','kiosk_get_authorized_supervisors',
        'password_request_guard','redeem_staff_code','request_local_recovery',
        'rpc_handle_forgot_password','submit_training_exam','verify_continuity_letter'
      )
  )
  || '|'
  || (
    select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname = 'public'
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
      and p.proname in (
        'get_available_profiles','apply_due_long_leave_deductions','authenticate_user',
        'verify_password','check_rate_limit','core_settle_request_approval',
        'core_dispatch_request_notifications','evaluate_morning_shift_daily_attendance',
        'process_daily_attendance','convert_cumulative_time','revoke_user_sessions',
        'check_employee_exists_global','check_user_exists','get_promotion_lecturers'
      )
  );

-- D218. Include implicit PUBLIC privileges when a global default ACL is absent.
SELECT 'RPC_DEFAULTS|' || (
SELECT count(*) FROM (
  SELECT c.creator, a.grantee
  FROM (VALUES ('postgres'::regrole::oid), ('supabase_admin'::regrole::oid)) c(creator)
  CROSS JOIN (VALUES (0::oid), ('public'::regnamespace::oid), ('itpc'::regnamespace::oid)) s(ns)
  LEFT JOIN pg_default_acl d ON d.defaclrole=c.creator AND d.defaclobjtype='f' AND d.defaclnamespace=s.ns
  CROSS JOIN LATERAL aclexplode(coalesce(d.defaclacl,
    CASE WHEN s.ns=0 THEN acldefault('f',c.creator) END)) a
  WHERE a.privilege_type='EXECUTE' AND CASE WHEN a.grantee=0 THEN true
    ELSE pg_has_role('anon',a.grantee,'USAGE') OR pg_has_role('authenticated',a.grantee,'USAGE') END
) grants_to_clients
);

-- D219. Ensure PostgREST pgrst.db_pre_request hook remains executable by both anon and authenticated.
SELECT 'PRE_REQUEST_HOOK|' || (
  SELECT count(*)
  FROM pg_db_role_setting rs
  JOIN pg_roles r ON r.oid = rs.setrole
  CROSS JOIN LATERAL unnest(rs.setconfig) cfg
  CROSS JOIN LATERAL (SELECT split_part(cfg, '=', 2) AS fn_name) h
  WHERE r.rolname = 'authenticator'
    AND cfg LIKE 'pgrst.db_pre_request=%'
    AND (
      to_regprocedure(h.fn_name || '()') IS NULL
      OR NOT has_function_privilege('anon', to_regprocedure(h.fn_name || '()'), 'EXECUTE')
      OR NOT has_function_privilege('authenticated', to_regprocedure(h.fn_name || '()'), 'EXECUTE')
    )
);
