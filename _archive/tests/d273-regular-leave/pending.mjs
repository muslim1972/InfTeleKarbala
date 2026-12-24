// نقل الطلبات القائمة قبل D273
import {boot,rd,M} from './base.mjs';
const db=await boot({d273:false}); const U=n=>`a0000000-0000-0000-0000-00000000000${n}`;
await db.exec(`insert into leave_requests(id,user_id,leave_type,start_date,end_date,days_count,supervisor_id,approval_chain,current_approval_step,status,leave_status,modification_type,cancellation_status,substitute_id,substitute_status) values
('b0000000-0000-0000-0000-000000000001','${U(7)}','regular','2026-12-27','2026-12-27',1,'${U(4)}',array['${U(4)}','${U(5)}']::uuid[],1,'pending','pending','none','none',null,'none'),
('b0000000-0000-0000-0000-000000000002','${U(7)}','regular','2026-12-28','2026-12-28',1,'${U(4)}',array['${U(4)}','${U(5)}']::uuid[],1,'pending','pending','none','none','${U(2)}','pending'),
('b0000000-0000-0000-0000-000000000003','${U(7)}','regular','2026-12-29','2026-12-29',1,'${U(4)}',array['${U(4)}']::uuid[],1,'pending','pending','canceled','pending',null,'none'),
('b0000000-0000-0000-0000-000000000004','${U(1)}','sick','2026-12-29','2026-12-29',1,'${U(4)}',array['${U(4)}']::uuid[],1,'pending','pending','none','none',null,'none');`);
await db.exec(rd(M+'20261225030000_d273_regular_leave.sql'),{onNotice:n=>/D273/.test(n.message)&&console.log(n.message)});
console.table((await db.query("select right(id::text,1) id,right(supervisor_id::text,1) sup,right(tof_deputy_id::text,1) dep,status,cardinality(approval_chain) ch,substitute_status ss from leave_requests order by id")).rows);
console.table((await db.query("select right(recipient_id::text,1) r,title,right(metadata->>'request_id',1) req,is_read from system_notifications where not is_read order by created_at")).rows);
process.exit(0)
