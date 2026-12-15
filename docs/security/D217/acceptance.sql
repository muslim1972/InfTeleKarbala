-- One fresh isolated session per candidate. Load observations AFTER setup.
CREATE TEMP TABLE plan(id text PRIMARY KEY, expected text, required text[]);
INSERT INTO plan VALUES
('C1','403',string_to_array('s3_disabled keys_rotated',' ')),
('C2','403',string_to_array('expiry_enforced image_verified',' ')),
('C3','403',string_to_array('source_private destination_unchanged',' ')),
('C4','415',string_to_array('active_content_blocked nosniff isolated_origin',' ')),
('C5','42501',string_to_array('role admin_role governorate flags',' ')),
('C6','403',string_to_array('device_scoped no_bundled_secret biometric_minimized guest_expiry',' ')),
('C7','42501',string_to_array('identity_bound target_scoped session_revoked',' ')),
('C8','429',string_to_array('response_parity lockout reset_bound',' ')),
('C9','403',string_to_array('host_allowlist canonical_route origin_restricted',' ')),
('C10','401',string_to_array('caller_verified recipients_scoped no_enqueue',' ')),
('C11','403',string_to_array('list download sign overwrite delete',' ')),
('C12','MIN',string_to_array('projection no_biometrics mixed_ids',' ')),
('C13','MIN',string_to_array('no_salary no_hash no_identifier',' ')),
('C14','TLS',string_to_array('both_names chain legacy_disabled headers',' ')),
('C15','OK',string_to_array('holidays organizations crypto recovery',' ')),
('C16','42501',string_to_array('separation immutable_attendance balance atomicity',' ')),
('C17','403',string_to_array('aal2 reauth revoke csp refresh',' ')),
('C18','EMPTY',string_to_array('departments employees search batch',' ')),
('C19','42501',string_to_array('print_owner actor audit',' ')),
('C20','42501',string_to_array('attendance_scope server_fields password_change',' ')),
('C21','OK',string_to_array('hr_scope audit_insert rollback',' ')),
('C22','42501',string_to_array('status days deduction concurrent',' ')),
('C23','42501',string_to_array('approve reject edit kiosk province',' ')),
('C24','EMPTY',string_to_array('access_flag read write delete revocation',' ')),
('C25','42501',string_to_array('student_create result_write answer_hidden grading',' ')),
('C26','42501',string_to_array('region aggregate export',' ')),
('SEC-01','403',string_to_array('signup_closed phone_confirmation',' ')),
('SEC-02','42501',string_to_array('profile_acl update_guard',' ')),
('SEC-03','403',string_to_array('private upload_scope signed_expiry',' ')),
('SEC-04','MIN',string_to_array('same_body same_status timing',' ')),
('SEC-05','OK',string_to_array('smtp_or_alternative single_use expiry',' ')),
('SEC-06','42501',string_to_array('delegation audit',' ')),
('SEC-07','MIN',string_to_array('headers errors schema',' ')),
('G1','42501',string_to_array('each_creator both_schemas existing_routines',' ')),
('G2','42501',string_to_array('table_acl column_acl inherited_acl',' ')),
('G3','EMPTY',string_to_array('realtime cache logout',' '));
CREATE TEMP TABLE observations(
 id text PRIMARY KEY REFERENCES plan,
 actual text NOT NULL, protected_rows integer NOT NULL CHECK(protected_rows>=0),
 unauthorized_effects integer NOT NULL CHECK(unauthorized_effects>=0),
 positive_control boolean NOT NULL, facts jsonb NOT NULL CHECK(jsonb_typeof(facts)='object'),
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TEMP VIEW verdict AS
 SELECT p.id, p.expected,o.actual,
 CASE WHEN o.id IS NULL THEN 'NOT TESTED'
 WHEN o.protected_rows<>0 OR o.unauthorized_effects<>0 OR NOT o.positive_control THEN 'FAIL'
 WHEN EXISTS (SELECT FROM unnest(p.required) AS f(k) WHERE (o.facts->f.k) IS DISTINCT FROM 'true'::jsonb) THEN 'FAIL'
 WHEN CASE p.expected
  WHEN 'EMPTY' THEN o.actual IN ('200[]','403','42501')
  WHEN 'MIN' THEN o.actual='200_MIN'
  WHEN 'OK' THEN o.actual IN ('200','201','SQL_OK')
  WHEN 'TLS' THEN o.actual='HANDSHAKE_REJECTED'
  ELSE o.actual=p.expected END THEN 'PASS'
 ELSE 'FAIL' END AS status
 FROM plan p LEFT JOIN observations o USING(id);
CREATE FUNCTION pg_temp.assert_complete() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF (SELECT count(*) FROM verdict)<>36 OR EXISTS(SELECT FROM verdict WHERE status<>'PASS') THEN
   RAISE EXCEPTION 'Missing or failed controls';
 END IF;
END $$;
