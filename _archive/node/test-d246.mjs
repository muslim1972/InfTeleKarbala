// Synthetic only. Never connects to production.
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const db = new PGlite();
const migration = readFileSync('supabase/migrations/20261220233000_d246_mobile_snapshot.sql','utf8');
const screen = readFileSync('src/features/attendance/components/AttendanceCheckInOut.tsx','utf8');
assert.match(screen, /if \(!snapshotResult\.url\) \{[^}]*handleStopCamera\(\)/);
assert.match(screen, /if \(!isEnrolled\) \{ reportPunchFailure\('F01'\); return; \}/);
assert.ok(!screen.includes('handleManualCapture') && !screen.includes('savePendingSnapshot('));
assert.ok(readFileSync('src/features/attendance/utils/punchFailure.ts','utf8').includes('صوّر الرسالة وتوجّه إلى الطرفية'));
assert.match(screen, /detectFaceInFrame\(frame, referenceDescriptors, activeInputSize\)/);
assert.match(screen, /captureAndUpload\(session, frame\)/);
assert.match(screen, /captureFrame\(document.createElement\('canvas'\), matched\)/);
const employee = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const url = n => 'https://khr-itpc.egov.iq/storage/v1/object/public/attendance-snapshots/snapshot_20261220_a'+n+'.webp';
await db.exec(`
  create role authenticated; create role anon;
  create schema auth; create schema storage;
  create function auth.uid() returns uuid language sql as $$ select '${employee}'::uuid $$;
  create table profiles(id uuid,face_descriptor jsonb);
  insert into profiles values ('${employee}','[[1]]');
  create table attendance_records(employee_id uuid,check_in_snapshot_url text,check_out_snapshot_url text,raw_punches jsonb,
    check_in timestamptz,check_out timestamptz,time_leave_out timestamptz,time_leave_return timestamptz,
    time_leave_out_2 timestamptz,time_leave_return_2 timestamptz,status text default 'present',notes text);
  create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,
    owner_id text,created_at timestamptz,metadata jsonb);
  insert into storage.objects(bucket_id,name,owner_id,created_at,metadata)
    select 'attendance-snapshots','snapshot_20261220_a'||i||'.webp',
      case when i=2 then '${other}' else '${employee}' end,
      now()-case when i=3 then interval '5 min' else interval '1 second' end,
      '{"size":2048,"mimetype":"image/webp"}' from generate_series(1,6)i;
`);
await db.exec(migration);
await db.exec(migration);
await db.exec(readFileSync('supabase/migrations/20261221234000_d253_fix_night_shift_mobile_snapshot.sql','utf8'));
const add = (raw,ref=null,who=employee) => db.query(
  'insert into attendance_records(employee_id,raw_punches,check_in_snapshot_url,check_in) values ($1,$2,$3,now())',
  [who,JSON.stringify(raw),ref]);
const reject = job => assert.rejects(job,/يرجى التوجه إلى الطرفية/);
if (process.argv.includes('--yunet')) {
  await db.exec('alter table storage.objects add column version text');
  await db.exec(readFileSync('supabase/migrations/20261221010500_d248_yunet_queue.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/20261221011000_d248_yunet_gate.sql','utf8'));
  const punch = () => add([{snapshot_url:url(1)}],url(1));
  const rotate = () => db.exec("update storage.objects set version=gen_random_uuid()::text");
  const report = n => db.exec("set role itpc_yunet; update attendance_private.face_jobs set faces="+n+" where faces is null; reset role");
  await reject(punch());
  await rotate();
  await report(0);
  await assert.rejects(punch(),/لم يظهر وجه/);
  await assert.rejects(db.exec('update attendance_private.face_jobs set faces=1'),/already completed/);
  await rotate();
  await report(-1);
  await reject(punch());
  await rotate();
  await report(1);
  await rotate();
  await reject(punch()); // pending after version change
  await report(2);
  await db.exec('begin');
  await punch();
  await db.exec('rollback');
  await rotate();
  await report(1);
  console.log('D248 PASS: no job, no face, immutable result, decode error, stale version, pending, multiple');
}
for (const raw of [null,{},[],[{notes:'صلاحية الكاميرا مرفوضة من المستخدم',location:'office'}]]) await reject(add(raw));
for (const n of [2,3,7]) await reject(add([{snapshot_url:url(n)}],url(n)));
await reject(add([{snapshot_url:url(1)}],url(4)));
await reject(add([{snapshot_url:url(1),is_virtual:true}],url(1)));
await db.exec('update profiles set face_descriptor=null');
await reject(add([{snapshot_url:url(1)}],url(1)));
await db.exec("update profiles set face_descriptor='[[1]]'");
await db.exec('begin');
await add([{snapshot_url:url(1)}],url(1));
await db.exec('rollback'); // rolling back the punch must also release its claim
await add([{snapshot_url:url(1)}],url(1));
await reject(add([{snapshot_url:url(1)}],url(1)));
await db.exec("update attendance_records set notes='note'");
await reject(db.exec("update attendance_records set check_out=now()"));
await reject(db.exec(`update attendance_records set raw_punches=raw_punches || '[{"location":"office"}]'`));
await db.exec("update attendance_records set check_in_snapshot_url=check_in_snapshot_url");
for (const [field,n] of [['time_leave_out',4],['time_leave_return',5],['check_out',6]])
  await db.query('update attendance_records set '+field+'=now(),raw_punches=raw_punches||$1::jsonb',
    [JSON.stringify([{snapshot_url:url(n)}])]);
await add([],null,other); // kiosk/admin already authorized by upstream permissions
assert.equal((await db.query('select count(*)::int n from attendance_private.snapshot_claims')).rows[0].n,4);
await db.close();
console.log('D246 PASS: missing, wrong owner, stale, inconsistent, reuse, notes, check-in/out, leave, non-self');
