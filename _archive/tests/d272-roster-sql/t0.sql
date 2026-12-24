\i seed.sql
-- إثبات عطل الصباحي قبل الإصلاح
do $$ declare e text; begin
 insert into leave_requests(user_id,leave_type,start_date,end_date,supervisor_id,time_duration_minutes,status,leave_status,time_off_subtype,with_request,leave_start_time,leave_end_time)
 values(u(7),'time_off','2026-12-24','2026-12-24',u(5),60,'approved','approved','shift_start',true,'08:30','09:30');
 perform me(7);
 begin perform punch(7,'2026-12-24 08:20'); e:='saved'; exception when others then e:=sqlerrm; end;
 raise notice 'PUNCH 08:20 => % | minutes %', e,(select cumulative_minutes_remaining from financial_records where user_id=u(7));
 begin perform punch(7,'2026-12-24 08:45'); e:='saved'; exception when others then e:=sqlerrm; end;
 raise notice 'PUNCH 08:45 => % | duration % | cumulative %', e,(select time_duration_minutes from leave_requests where user_id=u(7)),(select cumulative_minutes_remaining from financial_records where user_id=u(7));
end $$;
