\i seed.sql
\set VERBOSITY terse
insert into profiles(id,full_name,role) values(u(9),'كشك','kiosk'); insert into kiosk_devices values(gen_random_uuid(),'K1',true,u(9),'karbala');
do $$ declare r jsonb; rid uuid; e text; t timestamp:=now() at time zone 'Asia/Baghdad'; begin
 insert into leave_requests(user_id,leave_type,start_date,end_date,supervisor_id,tof_deputy_id,time_duration_minutes,status,leave_status,time_off_subtype,with_request,leave_start_time,leave_end_time,substitute_id,substitute_status)
 values(u(1),'time_off',t::date,t::date,u(5),u(6),15,'approved','approved','shift_end',true,(t-interval '1 minute')::time,(t+interval '10 minutes')::time,u(2),'approved') returning id into rid;
 perform me(9);
 begin perform punch(1,t::text); e:='saved'; exception when others then e:=sqlerrm; end; perform ok(e like '%لم يثبت حضوره%','الكشك يرفض البصمة');
 r:=tof_kiosk_exit_check(u(1),'k1'); perform ok((r->>'blocked')::bool and not r?'notify','الكشك يبلّغ: '||(r->>'message'));
 perform ok((select count(*)=2 from system_notifications where type='tof_exit_blocked' and recipient_id in(u(5),u(6))),'وصل إشعار المدير وبديله');
 perform tof_kiosk_exit_check(u(1),'K1'); perform ok((select count(*)=2 from system_notifications where type='tof_exit_blocked'),'بلا تكرار');
 begin perform tof_kiosk_exit_check(u(1),'BAD'); e:='x'; exception when others then e:=sqlerrm; end; perform ok(e='Forbidden','رمز خاطئ مرفوض');
 update profiles set governorate='babil' where id=u(3); begin perform tof_kiosk_exit_check(u(3),'K1'); e:='x'; exception when others then e:=sqlerrm; end; perform ok(e='Forbidden','محافظة أخرى مرفوضة');
 perform me(4); begin perform tof_kiosk_exit_check(u(1),'K1'); e:='x'; exception when others then e:=sqlerrm; end; perform ok(e='Forbidden','موظف عادي مرفوض');
 perform me(5); r:=tof_release_exit(rid,'ظرف طارئ'); perform me(9); perform punch(1,t::text); perform ok((r->>'success')::bool,'بعد السماح يقبلها الكشك');
end $$;
select has_function_privilege('authenticated','tof_exit_gate(uuid)','execute');
