// Disposable application enrollment-policy fixture. No production connection.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
const read = name => readFileSync('supabase/migrations/' + name, 'utf8');
const run = s => db.exec(s);
const get = async s => (await db.query('select ' + s + ' as result')).rows[0].result;
try {
  await run(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE public.profiles(id uuid primary key,role text,admin_role text,governorate text,is_retired boolean default false,is_training_supervisor boolean default false,has_kiosk_access boolean default false);
    CREATE TABLE public.departments(id uuid primary key,manager_id uuid,governorate text,level integer);
    CREATE TABLE public.recovery_enrollment_required(employee uuid);
    CREATE TABLE auth.sessions(id uuid,user_id uuid,created_at timestamptz);
    CREATE TABLE auth.mfa_factors(user_id uuid,status text,created_at timestamptz);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE SQL AS $$select jsonb_build_object('session_id',auth.uid())$$;
    INSERT INTO public.profiles(id,role,admin_role,governorate) VALUES (auth.uid(),'admin','general','karbala'), (gen_random_uuid(),'admin','general','karbala');
    INSERT INTO public.departments VALUES(gen_random_uuid(),auth.uid(),'karbala',1);
    INSERT INTO auth.sessions VALUES(auth.uid(),auth.uid(),now()-interval '1 hour');
  `);
  await run(read('20261222100000_d257_supervision_scope.sql'));
  await run(read('20261223001000_d266_enrollment_policy.sql'));
  const stage = (u = 'auth.uid()') => get("public.supervisor_mfa_state("+u+",auth.uid(),'2027-01-01')");
  assert.equal(await stage(), 'enroll');
  await run("INSERT INTO enrollment_policy.director_opt_in(employee,office,decision) SELECT auth.uid(),id,'D266' FROM departments");
  assert.equal(await stage(),'ok');
  assert.equal(await get('my_enrollment_reason()'),null);
  assert.equal(await stage('(select id from profiles where id<>auth.uid())'),'enroll');
  assert.equal(await get('supervision_reason(auth.uid()) IS NOT NULL'),true);
  for(const role of ['anon','authenticated','service_role']) {
    assert.equal(await get("has_schema_privilege('"+role+"','enrollment_policy','usage')"),false);
    assert.equal(await get("has_table_privilege('"+role+"','enrollment_policy.director_opt_in','insert')"),false);
  }
  for (const sql of [
      "update departments set manager_id=null",
      "update profiles set admin_role='developer'",
      "update profiles set has_kiosk_access=true",
      "update profiles set governorate='other'",
      "update enrollment_policy.director_opt_in set revoked_at=now()",
      "insert into recovery_enrollment_required values(auth.uid())"
  ]) {
    await run("begin; " + sql);
    assert.equal(await stage(),'enroll',sql);
    assert.ok(await get('my_enrollment_reason()'));
    await run('rollback');
  }
  await run("insert into auth.mfa_factors values(auth.uid(),'verified',now())");
  assert.equal(await stage(),'restart');
  console.log('PASS D266 scope, peer, recovery, role change, office, revocation, verified enrollment restart, privileges');
} finally { await db.close(); }
