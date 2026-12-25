// D279: الأساس الحي بعد D276 + أجسام الدوال الحية المقروءة في 2026-12-25
import {boot as b273,rd,M} from '../d273-regular-leave/base.mjs'; import fs from 'node:fs';
const R='D:/InfTeleKarbala/';
export const U=n=>`a0000000-0000-0000-0000-00000000000${n.toString(16)}`;
export async function boot({d279=true}={}){
  const db=await b273(); const ex=async(n,s)=>{try{await db.exec(s)}catch(e){console.log('LOAD FAIL',n,e.message,e.where??'');process.exit(1)}};
  await ex('pre',`create schema if not exists attendance_private;
   create table if not exists device_change_requests(id uuid primary key default gen_random_uuid(),employee_id uuid,new_device_id text,status text default 'pending');
   create table if not exists service_continuity_requests(id uuid,user_id uuid); create table if not exists hr_movement_requests(id uuid,user_id uuid); create table if not exists compensatory_days(id uuid,employee_id uuid); alter table compensatory_days add column if not exists compensatory_date date, add column if not exists status text;
   alter table attendance_records add column if not exists time_leave_out_2 timestamptz, add column if not exists time_leave_return_2 timestamptz;
   alter table profiles add column if not exists admin_status_detachment_date date, add column if not exists admin_status_history jsonb, add column if not exists has_attendance_access boolean;
   do $$ declare r record; begin for r in select oid::regprocedure s from pg_proc where proname in ('is_employee_detached','is_attendance_exempt','was_administratively_detached') loop execute 'drop function '||r.s; end loop; end $$;`);
  await ex('d274 live',fs.readFileSync(R+'_archive/tests/d274-notifications/live.sql','utf8').replace(/\r/g,''));
  await ex('state',`revoke execute on function roster_evaluate_day from public; alter table system_notifications enable row level security;
   create policy "Users can view their own notifications" on system_notifications for select using(auth.uid()=recipient_id);`);
  await ex('d274',rd(M+'20261225040000_d274_notification_lockdown.sql'));
  await ex('actor',`alter table system_notifications add column if not exists actor_id uuid default auth.uid()`);
  // الأجسام الحية: تُستخرج من نتيجة القراءة
  const out=fs.readFileSync(R+'_archive/diagnostics/d279-probe2_out.txt','utf8').replace(/\r/g,'');
  const fns=[...out.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\([\s\S]*?AS (\$\w*\$)[\s\S]*?\n?\2/g)];
  await db.exec('set check_function_bodies=off');
  for(const m of fns){ if(process.env.ONLY&&!process.env.ONLY.split(',').includes(m[1]))continue;
    try{await db.exec(m[0])}catch(e){console.log('live fn',m[1],e.message)} }
  await db.exec('set check_function_bodies=on'); // كما على الخادم
  if(d279){const s=rd(M+'20261225080000_d279_leave_execution.sql');await ex('D279',s);}
  return db;
}
