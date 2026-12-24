\i seed.sql
\set VERBOSITY terse
-- طلبات قائمة قبل الترحيل: مناف (سلسلة قديمة) + وسط دوام
insert into leave_requests(user_id,leave_type,start_date,end_date,supervisor_id,approval_chain,time_duration_minutes,status,leave_status,time_off_subtype,with_request,leave_start_time,leave_end_time,substitute_id,substitute_status) values
(u(1),'time_off','2026-12-24','2026-12-24',u(4),array[u(4),u(5)],30,'pending','pending','shift_end',true,'14:00','14:30',u(2),'approved'),
(u(2),'time_off','2026-12-24','2026-12-24',u(4),array[u(4),u(5)],30,'pending','pending','mid_shift',true,'16:00','16:30',u(1),'approved');
select me(1); select punch(1,'2026-12-24 08:21'); select punch(1,'2026-12-24 13:59');
select me(4); select 'OLD PATH, YASSER:', process_leave_approval(id,'approved') from leave_requests where user_id=u(1);
select 'NOTIFS TO HEAD ON OLD PATH:', count(*) from system_notifications where recipient_id=u(5);
select me(0);
update leave_requests set supervisor_id=u(4),current_approval_step=1 where user_id=u(1);
\i d272.sql
select user_id=u(1) munaf,status,supervisor_id=u(5) to_head,tof_deputy_id=u(6) dep,cancellation_reason from leave_requests;
select me(5); select process_leave_approval(id,'approved') from leave_requests where user_id=u(1);
select recipient_id=u(5) head, recipient_id=u(6) dep,type,title,is_read from system_notifications where recipient_id in (u(5),u(6),u(4));
select notes,status from attendance_records;
select me(0);
insert into leave_requests(user_id,leave_type,start_date,end_date,supervisor_id,time_duration_minutes,status,leave_status,time_off_subtype,with_request,leave_start_time,leave_end_time,substitute_id) values
(u(1),'time_off','2026-12-17','2026-12-17',u(5),30,'approved','approved','shift_end',true,'14:00','14:30',u(2)),(u(3),'time_off','2026-12-17','2026-12-17',u(5),60,'approved','approved','shift_start',true,'20:00','21:00',u(2));
select punch(1,'2026-12-17 08:20'),punch(1,'2026-12-17 13:40'),punch(3,'2026-12-17 21:30');
select 'inquiries',tof_roster_evaluate(), tof_roster_evaluate(); select source,record_date,actual_time,violation_minutes from attendance_inquiries;
