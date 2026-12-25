// t2 يتوقف عمداً: البصمة قبل حضور البديل مرفوضة الآن للزمنية المعلقة أيضاً (D279)
// اختبارات D272 و D273 تُعاد فوق D279، ثم الطلبات القائمة عند التفعيل
import {boot,U} from './base.mjs'; import {rd,O,M,T} from '../d273-regular-leave/base.mjs'; import fs from 'node:fs';
for(const f of ['t0','t1','t2','t4','t5']){const db=await boot();const n=[];await db.exec(`update profiles set admin_status_detachment_date=null`);
  let t=rd(O+f+'.sql').replace(/ r:=tof_roster_submit\([^;]*null\); perform ok\(not[^;]*بلا بديل مرفوض[^;]*;/,'');
  try{await db.exec(t,{onNotice:x=>n.push(x.message)});console.log('D272',f,'ok',n.filter(x=>x.startsWith('ok')).length)}catch(e){console.log('D272',f,'FAIL after',n.filter(x=>x.startsWith('ok')).length,e.message)}}
// D273 run.mjs بالأساس الجديد
let s=fs.readFileSync(T+'run.mjs','utf8').replace("ok((await L(id)).d===3,'المعلق لا يُقطع')","ok((await L(id)).d===1,'D279: النافذ المعلق يُقطع')");fs.writeFileSync(new URL('d273-over-d279.mjs',import.meta.url),s);
// الطلبات القائمة
const db=await boot({d279:false});const q=async x=>(await db.query(x)).rows;await db.exec('set session_replication_role=replica');
const ins=(k,type,date,created,ss='none',mod='none')=>db.exec(`insert into leave_requests(id,user_id,leave_type,status,leave_status,start_date,end_date,days_count,time_duration_minutes,time_off_subtype,leave_start_time,leave_end_time,supervisor_id,substitute_status,substitute_id,modification_type,created_at) values('b0000000-0000-0000-0000-00000000000${k}','${U(7)}','${type}','pending','pending','${date}','${date}',${type==='regular'?1:'null'},${type==='regular'?'null,null,null,null':"60,'shift_start','08:00','09:00'"},'${U(5)}','${ss}',${ss==='none'?'null':`'${U(2)}'`},'${mod}',${created})`);
await ins(1,'time_off','2026-12-09',"'2026-12-08'");await ins(2,'time_off','2026-12-30',"now()-interval '1 day'");await ins(3,'regular','2026-12-23',"'2026-12-20'",'pending');await ins(4,'regular','2026-10-04',"'2026-10-01'");await ins(5,'time_off','2026-12-07',"'2026-12-06'",'none','canceled');
await db.exec('set session_replication_role=origin');await db.exec(rd(M+'20261225080000_d279_leave_execution.sql'));
console.table(await q(`select right(id::text,1) k,leave_type,start_date::text,substitute_status ss,starts_at is not null st,manager_at is not null mg,effective_from is not null eff,lvx_counts(status,modification_type,starts_at) counts from leave_requests order by id`));
await db.query('select lvx_tick()');await db.query('select lvx_close()');console.table(await q(`select right(id::text,1) k,status,substitute_status ss,effective_from is not null eff from leave_requests order by id`));process.exit(0);
