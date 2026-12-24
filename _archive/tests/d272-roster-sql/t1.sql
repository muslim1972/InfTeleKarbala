\i seed.sql
\set VERBOSITY terse
select start_at,end_at,label,can_start,can_end from tof_roster_blocks(u(2),'2026-12-24') ;
select label,start_at,end_at,can_start,can_end from tof_roster_blocks(u(3),'2026-12-24') ;
select label,start_at,end_at,can_start,can_end from tof_roster_blocks(u(3),'2026-12-25') ;
do $$ declare r jsonb; id uuid; x uuid; e text; n int; begin
 -- مناف: صباحي الخميس، نهاية دوام 14:00
 perform me(1);
 r:=tof_roster_submit('2026-12-24',key(1,'2026-12-24',1),'shift_end','12:29',u(2)); perform ok(r->>'code'='TOF_LIMIT','121د مرفوضة');
 r:=tof_roster_submit('2026-12-24',key(1,'2026-12-24',1),'shift_end','14:00',null); perform ok(not (r->>'success')::bool,'بلا بديل مرفوض: '||(r->>'message'));
 r:=tof_roster_submit('2026-12-24',key(1,'2026-12-24',1),'shift_end','14:00',u(1)); perform ok(not (r->>'success')::bool,'البديل نفسه مرفوض');
 r:=tof_roster_submit('2026-12-24',key(1,'2026-12-24',1),'shift_end','14:00',u(2)); perform ok((r->>'success')::bool,'تقديم مناف: '||(r->>'message')); id:=(r->>'request_id')::uuid;
 perform ok((select supervisor_id=u(5) and tof_deputy_id=u(6) and approval_chain=array[u(5)] from leave_requests l where l.id=(r->>'request_id')::uuid),'التوجيه لمدير القسم وبديله لا الشعبة');
 perform ok(not exists(select from system_notifications s where s.recipient_id in (u(4),u(5),u(6))),'لا إشعار للمسؤولين قبل البديل');
 perform me(5); r:=process_leave_approval(id,'approved'); perform ok(not (r->>'success')::bool,'لا اعتماد قبل البديل');
 perform me(2); r:=respond_to_substitute_request(id,'approve'); perform ok((r->>'success')::bool,'موافقة البديل'); perform ok(exists(select from system_notifications where type='substitute_response' and content like '%إلى مدير القسم للاعتماد.'),'نص وجهة الطلب');
 perform ok((select count(*)=2 from tof_substitute_push_targets(id) t where t in (u(5),u(6))),'أهداف التنبيه الخارجي: المدير وبديله');
 perform ok(exists(select from system_notifications s where s.recipient_id=u(5) and s.type='leave_request') and exists(select from system_notifications s where s.recipient_id=u(6) and s.type='leave_request') and not exists(select from system_notifications s where s.recipient_id=u(4)),'الإشعار للمدير وبديله فقط');
 perform me(4); r:=process_leave_approval(id,'approved'); perform ok(not (r->>'success')::bool,'مسؤول الشعبة لا يعتمد');
 perform me(6); r:=process_leave_approval(id,'approved'); perform ok(r->>'status'='approved','بديل المدير يعتمد من خطوة واحدة');
 perform ok((select is_read from system_notifications s where s.recipient_id=u(5) and s.type='leave_fyi'),'إشعار المدير صار للعلم ومقروءاً');
 perform ok(exists(select from system_notifications s where s.recipient_id=u(1) and s.content like 'تمت الموافقة، يمكنك%'),'نص الموافقة');
 perform ok((select cumulative_minutes_remaining=30 from financial_records where user_id=u(1)),'الدقائق 30');
 -- البوابة: البديل غير حاضر
 perform me(1); perform punch(1,'2026-12-24 08:21');
 begin perform punch(1,'2026-12-24 13:59'); e:='saved'; exception when others then e:=sqlerrm; end; perform ok(e like 'بديلك%','خروج 13:59 محجوز: '||e);
 begin perform punch(1,'2026-12-24 11:00'); e:='saved'; exception when others then e:=sqlerrm; end; perform ok(e='saved','بصمة إثبات خارج النافذة لا تُحجز');
 insert into system_notifications(recipient_id,type,metadata) values(u(1),'tof_substitute_absent',jsonb_build_object('request_id',id));
 perform me(2); perform punch(2,'2026-12-24 13:55');
 perform ok(exists(select from system_notifications where recipient_id=u(1) and type='tof_substitute_arrived'),'إبلاغ مناف بحضور بديله');
 perform me(1); perform punch(1,'2026-12-24 14:10');
 perform ok((select leave_start_time='14:10' and time_duration_minutes=20 from leave_requests l where l.id=(select request_id from tof_request_adjustments limit 1)),'خروج 14:10 يقلّص إلى 20د');
 perform ok((select cumulative_minutes_remaining=20 from financial_records where user_id=u(1)),'الرصيد يتبع التقليص');
 perform punch(1,'2026-12-24 14:20'); perform ok((select leave_end_time='14:20' and time_duration_minutes=10 from leave_requests l where l.user_id=u(1)),'عودة 14:20 تُنهي الزمنية عندها');

 -- مسلم: مسائي+خفر الخميس، نهاية 06:00 فجر الجمعة (البديل مناف)
 perform me(2); r:=tof_roster_submit('2026-12-24',key(2,'2026-12-24',1),'shift_end','06:00',u(1)); perform ok((r->>'success')::bool and r->>'date'='2026-12-25','خفر 06:00 يُحفظ على فجر الجمعة'); id:=(r->>'request_id')::uuid;
 r:=tof_roster_submit('2026-12-25',key(2,'2026-12-25',1),'shift_end','07:00',u(1)); perform ok(not (r->>'success')::bool,'تكرار نفس الفترة من تاريخ الغد: '||(r->>'message'));
 perform me(1); perform respond_to_substitute_request(id,'approve'); perform me(5); perform process_leave_approval(id,'approved');
 perform me(2);
 begin perform punch(2,'2026-12-25 06:00'); e:='saved'; exception when others then e:=sqlerrm; end; perform ok(e like 'بديلك (مناف)%','مسلم محجوز 06:00');
 perform me(1); perform punch(1,'2026-12-25 05:58'); perform me(2); perform punch(2,'2026-12-25 06:00'); perform ok(true,'بعد حضور مناف يخرج مسلم');
 -- متصل: خفر + صباحي الغد
 perform me(3); r:=tof_roster_submit('2026-12-24',key(3,'2026-12-24',1),'shift_end','06:00',u(1)); perform ok(r->>'code'='TOF_CONNECTED',r->>'message');
 r:=tof_roster_submit('2026-12-25',key(3,'2026-12-25',1),'shift_start','10:00',u(1)); perform ok(r->>'code'='TOF_CONNECTED',r->>'message');
 -- بداية الدوام + أثر رجعي + تأخر + استيضاح
 r:=tof_roster_submit('2026-12-17',key(3,'2026-12-17',1),'shift_start','21:00',u(1)); perform ok((r->>'success')::bool,'أثر رجعي مقبول'); 
 id:=(r->>'request_id')::uuid;
 r:=tof_roster_submit('2026-12-22',key(3,'2026-12-22',1),'shift_start','09:00',u(1)); perform ok((r->>'success')::bool and (select reason like '%خارج جدول المناوبة%' from leave_requests l where l.id=(r->>'request_id')::uuid),'يوم بلا مناوبة: تحذير واستمرار');
 perform me(1); r:=respond_to_substitute_request(id,'reject','مشغول'); perform ok((select metadata->>'tof_roster'='true' from system_notifications where recipient_id=u(3) and type='substitute_response'),'زر اختيار بديل آخر'); perform me(3); perform ok(tof_roster_retry_data(id)->>'time'='21:00','بيانات إعادة التقديم');
 perform me(1); perform ok(tof_roster_retry_data(id) is null,'لا يقرأها غير صاحبها');
 r:=submit_typed_leave_request('time_off','2026-12-31','2026-12-31',1,'x',u(5),array[u(5)],30,null,true,'{}','shift_end',true,'14:00','14:30',u(2)); perform ok(not (r->>'success')::bool,'المسار القديم مغلق: '||(r->>'message'));
end $$;
