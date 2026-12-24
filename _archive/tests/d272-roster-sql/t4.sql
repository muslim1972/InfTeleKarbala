\i seed.sql
\set VERBOSITY terse
insert into profiles(id,full_name,admin_role) values('a0000000-0000-0000-0000-000000000008','موارد','hr');
do $$ declare r jsonb; id uuid; e text; d date:=(now() at time zone 'Asia/Baghdad')::date; t timestamp:=now() at time zone 'Asia/Baghdad'; begin
 -- خلل مالي عند «متصل» + اعتماد زمنية مناف
 update financial_records set cumulative_minutes_remaining=450, remaining_leaves_balance=null where user_id=u(3);
 update financial_records set cumulative_minutes_remaining=440 where user_id=u(7);
 perform me(1); r:=tof_roster_submit('2026-12-24',key(1,'2026-12-24',1),'shift_end','14:00',u(2)); id:=(r->>'request_id')::uuid;
 perform me(2); perform respond_to_substitute_request(id,'approve'); perform me(5);
 begin r:=process_leave_approval(id,'approved'); exception when others then r:=jsonb_build_object('status',sqlerrm); end;
 perform ok(r->>'status'='approved','اعتماد مناف رغم خلل سجل موظف آخر => '||(r->>'status'));
 perform ok((select remaining_leaves_balance=29 and cumulative_minutes_remaining=20 from financial_records where user_id=u(7)),'السليم يُحوَّل');
 perform ok((select cumulative_minutes_remaining=450 from financial_records where user_id=u(3)) and not exists(select from leave_requests where user_id=u(3)),'المعطوب بقي كما هو بلا أثر جزئي');
 perform ok((select count(*)=1 from system_notifications where recipient_id=u(8) and title like 'سجل مالي%'),'إبلاغ الموارد مرة');
 perform ok(exists(select from system_notifications where recipient_id=u(6) and type='leave_fyi' and is_read and content like '%مدير القسم%'),'اعتمد المدير: يظهر اسمه في سجل البديل ومقروء');
 perform me(6); r:=process_leave_approval(id,'rejected'); perform ok(r->>'message' like 'تمت معالجة%','الثاني لا يغيّر القرار');
 -- إذن المغادرة: نافذة حول الآن
 update leave_requests l set start_date=d, end_date=d, leave_start_time=(t-interval '2 minutes')::time, leave_end_time=(t+interval '20 minutes')::time where l.id=(select x.id from leave_requests x where x.user_id=u(1));
 perform me(1); r:=tof_roster_exit_check(); perform ok((r->>'blocked')::bool and jsonb_array_length(r->'notify')=3,'محجوز ويُبلَّغ البديل والمدير وبديله');
 r:=tof_roster_exit_check(); perform ok(jsonb_array_length(r->'notify')=0,'لا تكرار للتنبيه');
 r:=tof_release_exit(id,'ظرف'); perform ok(not (r->>'success')::bool,'الموظف لا يفك حجز نفسه');
 perform me(4); r:=tof_release_exit(id,'ظرف طارئ'); perform ok(not (r->>'success')::bool,'مسؤول الشعبة لا يملك الإذن');
 perform me(6); r:=tof_release_exit(id,' '); perform ok(not (r->>'success')::bool,'السبب إلزامي');
 r:=tof_release_exit(id,'ظرف طارئ'); perform ok((r->>'success')::bool,'بديل المدير يسمح');
 perform me(5); r:=tof_release_exit(id,'ظرف طارئ'); perform ok(r->>'message' like 'سبق%','الأول يحسم');
 perform ok((select bool_and(is_read and content like '%بديل القسم%') from system_notifications where type='tof_exit_blocked'),'إشعار الطرف الآخر مقروء باسم من سمح');
 perform me(1); r:=tof_roster_exit_check(); perform ok(not (r->>'blocked')::bool,'زال الحجز');
 perform punch(1,to_char(now() at time zone 'Asia/Baghdad','YYYY-MM-DD HH24:MI:SS')); perform ok(true,'ثُبّتت بصمة الخروج');
end $$;
