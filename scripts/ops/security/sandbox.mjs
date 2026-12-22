import {PGlite} from '@electric-sql/pglite'
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {validateStrongPassword} from '../../../src/utils/passwordPolicy.ts'
const db=new PGlite({extensions:{pgcrypto}})
import { generateKeyPairSync, sign } from 'node:crypto';
import { attestation, required, decide, local } from './verdict.mjs';
import { enrollmentDeadline, isSupervisor } from '../../../src/components/auth/supervision.ts';
const read = prefix => {
  const names=fs.readdirSync('supabase/migrations').filter(s=>s.startsWith(prefix));
  assert.equal(names.length,1);
  return fs.readFileSync('supabase/migrations/'+names[0],'utf8').replaceAll('\r','');
};
const exec=s=>db.exec(s)
const get=async(s,params)=> (await db.query('select '+s+' as result',params)).rows[0].result
const uid='11111111-1111-4111-8111-111111111111'
const sid='22222222-2222-4222-8222-222222222222'
const results=[];
async function test(id, fn) {
  try {
    await fn();
    results.push({id,status:'PASS'});
  } catch (e) {
    results.push({id,status:e.code==='ERR_ASSERTION'?'FAIL':'ERROR',code:e.code || 'unknown'});
  }
}
try {
await exec(`create role supabase_admin superuser;create role anon;create role authenticated;create role service_role;create role authenticator;
create schema auth; create schema extensions; create extension pgcrypto schema extensions;
create table auth.users(id uuid primary key,encrypted_password text,updated_at timestamptz);
create table auth.sessions(id uuid primary key,user_id uuid,created_at timestamptz default now());
create table auth.refresh_tokens(session_id uuid,user_id text);
create table auth.mfa_factors(user_id uuid,status text,created_at timestamptz default now()-interval '1 day');
create table public.profiles(id uuid primary key,role text,admin_role text,full_name text,job_number text,is_retired boolean,governorate text,password_hash text,password text,updated_at timestamptz,auth_revoked_at timestamptz,is_training_supervisor boolean,has_kiosk_access boolean,has_attendance_access boolean);
create function auth.uid() returns uuid language sql as $$select '${uid}'::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id','${sid}','role','authenticated','aal',current_setting('test.aal',true))$$;
create function hash_password(text) returns text language sql as $$select extensions.crypt($1,extensions.gen_salt('bf',4))$$;
create function revoke_user_sessions(uuid) returns void language sql as $$delete from auth.sessions where user_id=$1$$;
insert into auth.users values('${uid}',hash_password('12345678'));insert into auth.sessions values('${sid}','${uid}');
insert into profiles values('${uid}','admin','general','تجربة','20',false,'karbala');
insert into profiles values(gen_random_uuid(),'user',null,'اختبار','21',false,'karbala');`)
await exec(read('202612111730'));
const role=read('202612100515').split('CREATE OR REPLACE FUNCTION public.core_require_role')[1].split('$function$;')[0];
await exec('CREATE OR REPLACE FUNCTION public.core_require_role'+role+'$function$;');
await exec(read('202612111815').split('CREATE OR REPLACE FUNCTION public.rpc_sync')[0]);
// Substitute only the wall clock in this ephemeral database for boundary tests.
await exec("set test.clock='2026-12-27 20:59:59+00'");
await exec(read('202612122030').replaceAll('statement_timestamp()', "current_setting('test.clock')::timestamptz"));
const stage = () => get("supervisor_mfa_state(auth.uid(),(auth.jwt()->>'session_id')::uuid,current_setting('test.clock')::timestamptz)");

await exec(read('20261222100000'));
await test('notice.scope',async()=>{
  const ordinary=[{role:'user'},{role:'kiosk',admin_role:'general'},{role:'visitor'},
    {role:'user',has_attendance_access:true},{role:'user',admin_role:'   '}];
  const supervisors=[{role:'admin'},{role:'user',is_training_supervisor:true},{role:'user',has_kiosk_access:true},
    ...['developer','general','finance','hr','biometric','media','it_supervisor','capacities'].map(admin_role=>({role:'user',admin_role}))];
  await exec('BEGIN');
  try {
    for(const p of [...ordinary,...supervisors]){
      const expected=supervisors.includes(p);
      assert.equal(isSupervisor(p),expected);
      await db.query('UPDATE profiles SET role=$1,admin_role=$2,is_training_supervisor=$3,has_kiosk_access=$4,has_attendance_access=$5 WHERE id=auth.uid()',
        [p.role,p.admin_role??null,!!p.is_training_supervisor,!!p.has_kiosk_access,!!p.has_attendance_access]);
      assert.equal(await get('supervision_reason(auth.uid()) IS NOT NULL'),expected);
    }
  } finally { await exec('ROLLBACK'); }
});
await test('notice.boundary',async()=>{
  assert.equal(enrollmentDeadline, Date.parse('2026-12-27T21:00:00Z'));
  assert.equal(await stage(),'warn');
  assert.equal(await get("password_gate('12345678')"),'change');
  await exec("truncate public.password_assessments;set test.clock='2026-12-27 21:00:00+00'");
  assert.equal(await stage(),'enroll');
  assert.equal(await get("password_gate('12345678')"),'enroll');
  await assert.rejects(get('password_request_guard()'),{code:'42501'});
  await exec("set test.clock='2026-12-27 20:59:59+00'");
});
await test('notice.clock',async()=>assert.equal(await get("has_function_privilege('authenticated','supervisor_mfa_state(uuid,uuid,timestamptz)','execute')"),false));
await test('policy.parity',async()=>{
  const invalid=['a'.repeat(71)+'1!', 'عربي1234!','aaaa1234','abc1234?','a12345!','A١٢٣٤٥٦!','1234567!','a1!😀😀😀😀','abcdefgh','Karbala@@','12345678'];
  for(const p of invalid){
    assert.equal(validateStrongPassword(p).valid,false);
    await assert.rejects(get('core_validate_strong_password($1)',[p]),{code:'22000'});
  }
  for(const sym of '~!@#$%^&*'){
    const p='a123456'+sym;
    assert.ok(validateStrongPassword(p).valid);
    await get('core_validate_strong_password($1)',[p]);
  }
});
await test('session.rollout',async()=>{
  assert.equal(await get('password_gate()'),'ok');
  await get('password_request_guard()');
});
await exec("delete from auth.sessions;insert into auth.sessions values('"+sid+"','"+uid+"')");
const denied = expr=>assert.rejects(get(expr),{code:'42501'});
await test('session.unknown',async()=>{
  assert.equal(await get('password_gate()'),'login');
  await denied('password_request_guard()');
});
await test('password.weak',async()=>{
  assert.equal(await get("password_gate('12345678')"),'change');
  assert.equal(await get('password_gate()'),'change');
  await denied('password_request_guard()');
});
await exec("insert into auth.mfa_factors values('"+uid+"','verified'),('"+uid+"','verified');");
await test('mfa.required',()=>denied('password_gate()'));
await exec("set test.aal='aal2'");
await test('notice.verified',async()=>assert.equal(await stage(),'ok'));
await test('report.totals',async()=>{
  const stats=await get("security_stats('karbala','weak')");
  assert.deepEqual([stats.weak,stats.mfa,stats.unknown,stats.rows.length],[1,1,1,1]);
  assert.deepEqual(Object.keys(stats.rows[0]).sort(),['job','name']);
  assert.deepEqual((await get("security_stats('karbala')")).rows,[]);
});
await test('report.region',()=>denied("security_stats('najaf')"));
await exec("update profiles set admin_role=null,role='user'");
await test('report.role',()=>denied("security_stats('karbala')"));
await test('role.guard',()=>denied("core_require_role(ARRAY['general'])"));
await test('password.reject',()=>assert.rejects(get("secure_change_password('abcd1234')"),{code:'22000'}));
await test('password.rotate',async()=>assert.equal(await get("secure_change_password('Abc1234!')"),true));
await test('session.revoked',()=>denied('password_gate()'));
await exec("insert into auth.sessions values('"+sid+"','"+uid+"')");
await test('session.restore',async()=>{
  assert.equal(await get("password_gate('Abc1234!')"),'ok');
  await get('password_request_guard()');
});
await test('policy.privileges',async()=>{
  for (const fn of ['password_gate(text)','security_stats(text,text)']){
    assert.equal(await get("has_function_privilege('anon',$1,'EXECUTE')",[fn]),false);
    assert.equal(await get("has_function_privilege('authenticated',$1,'EXECUTE')",[fn]),true);
  }
});
for(const [id,t] of [['rls.assessments','password_assessments'],['rls.rollout','password_rollout_sessions']])
  await test(id,async()=>{
    assert.equal(await get("(select relrowsecurity from pg_class where oid=$1::regclass)",[t]),true);
    for(const role of ['anon','authenticated'])
      assert.equal(await get("has_table_privilege($1::name,$2::text,'select,insert,update,delete')",[role,t]),false);
  });
await test('notice.session',async()=>{
  await exec("set test.clock='2026-12-28 00:00:00+00'");
  assert.equal(await stage(),'ok');
  await exec("delete from auth.mfa_factors; update profiles set role='admin',admin_role='general' where id=auth.uid()");
  assert.equal(await get("password_gate('Abc1234!')"),'enroll');
  await denied('finish_supervisor_enrollment()');
  await exec("insert into auth.refresh_tokens select id,user_id::text from auth.sessions;insert into auth.mfa_factors values(auth.uid(),'verified',clock_timestamp())");
  assert.equal(await get('password_gate()'),'restart');
  await denied('password_request_guard()');
  assert.equal(await get('finish_supervisor_enrollment()'),true);
  assert.equal(await get('(select count(*) from auth.refresh_tokens)'),0);
  await denied('password_gate()');
});
await test('notice.newLogin',async()=>{
  await exec("insert into auth.sessions values('"+sid+"','"+uid+"',clock_timestamp()+interval '1 second');set test.aal='aal1'");
  await denied('password_gate()');
  await exec("set test.aal='aal2'");
  assert.equal(await get("password_gate('Abc1234!')"),'ok');
  await get('password_request_guard()');
});
await exec("create table public.mfa_trusted_sessions(user_id uuid, token_hash text, revoked_at timestamptz, expires_at timestamptz);");
await exec(read('202612130200'));
const view='33333333-3333-4333-8333-333333333333';
const pulse=()=>get('app_session_window($1)',[view]);
const cookie=key=>get("app_cookie_window(auth.uid(),'test',$1)",[key]);
await test('lifetime.initial',async()=>{
  const w=await pulse();
  assert.ok(w.trusted && w.seconds>=172795 && w.seconds<=172802);
  await exec("insert into mfa_trusted_sessions select user_id,'test',null,created_at+interval '48 hours',id from auth.sessions");
  assert.ok((await cookie(view))>0);
});
await test('lifetime.open',async()=>{
  await exec("update auth.sessions set created_at=now()-interval '49 hours'; update mfa_trusted_sessions set expires_at=now()-interval '1 hour'");
  assert.equal((await pulse()).seconds,0);
  assert.equal(await cookie(view),-1);
  assert.equal(await get('cleanup_expired_mfa_48h_sessions()'),0);
});
await test('lifetime.newView',async()=>{
  assert.equal(await cookie(uid),0);
  await denied("app_session_window(auth.uid())");
});
await test('lifetime.closed',async()=>{
  await exec("update app_session_presence set seen_at=now()-interval '4 minutes'");
  assert.equal(await cookie(view),0);
  await assert.rejects(pulse(),{code:'42501'});
  assert.equal(await get("cleanup_expired_mfa_48h_sessions()"),1);
});
await test('lifetime.untrusted',async()=>{
  await exec("delete from auth.mfa_factors; insert into auth.sessions values('"+sid+"','"+uid+"');set test.aal='aal1'");
  assert.equal((await pulse()).trusted,false);
  await exec("update app_session_presence set seen_at=now()-interval '6 minutes'");
  assert.equal(await get("cleanup_expired_mfa_48h_sessions()"),1);
});
// Static contracts are supplementary, not proof of end-to-end enforcement.
await test('attendance.owner',()=>{
  const sql=read('202612110715');
  assert.ok(sql.includes('v_caller_id = p_employee_id'));
  assert.ok(sql.includes('IF NOT v_is_privileged AND NOT v_is_kiosk AND NOT v_is_self_employee THEN'));
});
await test('profile.fields',()=>{
  const sql=read('202612100230').split('FUNCTION public.protect_profile_privileged_columns')[1].split('$function$;')[0];
  for(const field of ['role','admin_role','governorate','has_kiosk_access']) assert.ok(sql.includes('NEW.'+field+' IS NOT DISTINCT FROM OLD.'+field));
});
await exec('create table departments(id uuid primary key);insert into departments values(gen_random_uuid());create table v_dept1 as select id from departments;');
await test('dept.cleanup',async()=>{
  await exec(read('202612130100'));
  assert.equal(await get("to_regclass('public.v_dept1') is null"),true);
  assert.equal(await get('(select count(*) from departments)'),1);
});
await test('dept.preserve',async()=>{
  await exec('create table v_dept1 as select id from departments; insert into v_dept1 values(gen_random_uuid());');
  await assert.rejects(exec(read('202612130100')),{code:'P0001'});
  await exec('rollback');
  assert.equal(await get('(select count(*) from v_dept1)'),2);
});
const pass={id:'x',status:'PASS'};
await test('decision.errors',()=>{
  assert.equal(decide(['x'],[pass]).ok,true);
  for (const status of ['ERROR','FAIL','INCONCLUSIVE','NOT TESTED',null,'BLOCKED'])
    assert.equal(decide(['x'],[{id:'x',status}]).ok,false);
});
await test('decision.missing',()=>assert.equal(decide(['x','y'],[pass]).ok,false));
await test('decision.duplicates',()=>assert.equal(decide(['x'],[pass,pass]).ok,false));
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const now=Date.now();
const fixture = Buffer.from(JSON.stringify({
  schema:1,reviewedAt:new Date(now).toISOString(),scope:'InfTeleKarbala',candidate:'fixture',
  results:required.map(id=>({id,status:'PASS',environment:'fixture',expected:'sample',actual:'sample',evidenceSha256:'a'.repeat(64)}))
}));
const signature=sign(null,fixture,privateKey);
await test('decision.signature',()=>{
  assert.ok(attestation(fixture,signature,publicKey,'fixture',now).ok);
  assert.throws(()=>attestation(fixture,Buffer.alloc(64),publicKey,'fixture',now));
});
await test('decision.scope',()=>assert.throws(()=>attestation(fixture,signature,publicKey,'other',now)));
await test('decision.expiry',()=>assert.throws(()=>attestation(fixture,signature,publicKey,'fixture',now+8*86400000)));
await test('privacy.session',()=>{
  const source=fs.readFileSync('src/context/AuthContext.tsx','utf8');
  assert.doesNotMatch(source,/setItem\(\s*['"]cached_app_user/);
  assert.match(fs.readFileSync('src/utils/offlineReadCache.ts','utf8'),/face_descriptor:\s*null/);
});
await test('rpc.defaults',async()=>{
  await exec(`reset role; create schema if not exists itpc;
    alter default privileges for role postgres in schema public grant execute on functions to anon,authenticated,service_role;
    create function public.d218_existing() returns int language sql as 'select 1';`);
  const migration=read('20261215060000');
  await exec(migration);
  await exec(migration);
  const allowed=(role,fn)=>get("has_function_privilege($1::name,$2::text,'EXECUTE')",[role,fn+'()']);
  assert.equal(await allowed('anon','public.d218_existing'),true);
  for(const owner of ['postgres','supabase_admin']) for(const schema of ['public','itpc']){
    const name=schema+'.d218_'+owner;
    await exec(`set role ${owner}; create function ${name}() returns int language sql as 'select 1'; reset role;`);
    for(const role of ['anon','authenticated']) assert.equal(await allowed(role,name),false);
    assert.equal(await allowed(owner,name),true);
    if(owner==='postgres' && schema==='public') assert.equal(await allowed('service_role',name),true);
    await exec(`grant execute on function ${name}() to authenticated`);
    assert.equal(await allowed('authenticated',name),true);
    assert.equal(await allowed('anon',name),false);
  }
});
} finally { await db.close(); }
const summary=decide(local,results);
console.log(JSON.stringify({results,summary}));
if (!summary.ok) process.exitCode=1;
