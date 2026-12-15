import {PGlite} from '@electric-sql/pglite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const db = new PGlite()
const read = name=>readFileSync(new URL(name,import.meta.url),'utf8')
const run = sql=>db.exec(sql)
const value=async sql=>Object.values((await db.query(sql)).rows[0])[0]
let n=0
const deny=async sql=>{await assert.rejects(run(sql),{code:'42501'});n++}
try {
await run(`
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA itpc;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS int LANGUAGE sql AS 'select 1';
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TABLE profiles(id int primary key,role text,admin_role text,governorate text,has_capacities_access boolean,label text);
CREATE TABLE leave_requests(user_id int,status text,is_deducted boolean,days_count int);
INSERT INTO profiles VALUES (1,'user',null,'A',false,'a'),(2,'user',null,'B',false,'b');
INSERT INTO leave_requests VALUES(1,'pending',false,2);
CREATE POLICY fixture ON profiles FOR ALL TO authenticated USING(true) WITH CHECK(true);
CREATE POLICY fixture ON leave_requests FOR ALL TO authenticated USING(true) WITH CHECK(true);
GRANT ALL ON profiles,leave_requests TO authenticated;
GRANT UPDATE(label) ON profiles TO authenticated;
CREATE FUNCTION get_available_profiles() RETURNS int LANGUAGE sql AS 'select 0';
CREATE FUNCTION revoke_user_sessions(uuid) RETURNS int LANGUAGE sql AS 'select 0';
CREATE FUNCTION can_access_attendance_settings(uuid) RETURNS boolean LANGUAGE sql AS 'select false';
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC,anon;
CREATE FUNCTION before_guard() RETURNS int LANGUAGE sql AS 'select 0';
`)
assert.equal(await value("select has_function_privilege('anon','before_guard()','execute')"),true)
await run(read('guard.sql'))
await run(read('guard.sql'))
await run("CREATE FUNCTION after_guard() RETURNS int LANGUAGE sql AS 'select 0'; SET ROLE authenticated")
await deny("select after_guard()")
await deny("select get_available_profiles()")
assert.equal(await value("select can_access_attendance_settings(null)"),false)
for(const expr of ["role='staff'","admin_role='staff'","governorate='B'","has_capacities_access=true","id=3"])
 await deny("update profiles set "+expr+" where id=1")
assert.equal(await value("update profiles set label='ok' where id=1 returning label"),'ok')
assert.equal((await db.query("update profiles set label='x' where id=2 returning id")).rows.length,0)
for(const expr of ["is_deducted=true","status='approved'","days_count=3","user_id=2"])
 await deny("update leave_requests set "+expr)
await deny("insert into leave_requests values(2,'pending',false,1)")
await deny("delete from leave_requests")
await run("insert into leave_requests values(1,'pending',false,1); reset role; set role anon")
await deny("select can_access_attendance_settings(null)")
await deny("select after_guard()")
await run("reset role")
await run(read('columns.sql'))
await run("set role authenticated")
await deny("update profiles set label='x'")
await deny("insert into leave_requests values(1,'pending',false,1)")
await run("reset role")
assert.equal(await value("select count(*) from profiles where role='user' and admin_role is null and not has_capacities_access and ((id=1 and label='ok' and governorate='A') or (id=2 and label='b' and governorate='B'))"),2)
assert.equal(await value("select sum(days_count)::int from leave_requests where user_id=1 and status='pending' and not is_deducted"),3)
await run(`
CREATE SCHEMA storage;
CREATE TABLE storage.buckets(id text,public boolean);
INSERT INTO storage.buckets VALUES('attendance-snapshots',false);
CREATE TABLE storage.objects(id uuid primary key,bucket_id text);
INSERT INTO storage.objects SELECT gen_random_uuid(),'attendance-snapshots';
CREATE TABLE auth.users(id uuid primary key);
INSERT INTO auth.users SELECT gen_random_uuid();
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture ON storage.objects FOR ALL USING(true);
GRANT USAGE ON SCHEMA storage,auth TO authenticated,anon;
GRANT SELECT,UPDATE,DELETE ON storage.objects TO authenticated,anon;
DROP POLICY d217_profile_update ON profiles;
DROP POLICY d217_leave_create ON leave_requests;
DROP POLICY d217_leave_update ON leave_requests;
DROP FUNCTION auth.uid();
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'select current_setting(''fixture.uid'')::uuid';
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
SELECT set_config('fixture.uid',id::text,false) FROM auth.users;
`)
await run(read('storage.sql'))
const visible=()=>value('select count(*)::int from storage.objects')
await run('set role authenticated')
assert.equal(await visible(),0)
await run("reset role; insert into d217_private.snapshot_readers select id,auth.uid(),now()+interval '1 hour' from storage.objects; set role authenticated")
assert.equal(await visible(),1)
assert.equal((await db.query('delete from storage.objects returning id')).rows.length,0)
await run('reset role; set role anon')
assert.equal(await visible(),0)
await run("reset role; update d217_private.snapshot_readers set expires_at=now(); set role authenticated")
assert.equal(await visible(),0)
await run("reset role")
await run(read('acceptance.sql'))
await assert.rejects(run('select pg_temp.assert_complete()'),{code:'P0001'})
await run(`insert into observations
 select id,case expected when 'MIN' then '200_MIN' when 'EMPTY' then '200[]'
 when 'TLS' then 'HANDSHAKE_REJECTED' when 'OK' then 'SQL_OK' else expected end,
 0,0,true,(select jsonb_object_agg(k,true) from unnest(required) as t(k)),repeat('a',64) from plan;
 select pg_temp.assert_complete();
 update observations set protected_rows=1 where id='C12';
 update observations set facts='{}' where id='C5';
 update observations set actual='200' where id='C7';
 update observations set positive_control=false where id='C1';
 update observations set unauthorized_effects=1 where id='C23';`)
assert.equal(await value("select count(*)::int from verdict where status='FAIL'"),5)
await assert.rejects(run('select pg_temp.assert_complete()'),{code:'P0001'})
console.log('PASS synthetic only. Storage and evidence checks passed. Schema-only default reproduced. 42501 assertions:',n)
} catch(e){ console.error(e.message,e.code);process.exitCode=1 } finally {await db.close()}
