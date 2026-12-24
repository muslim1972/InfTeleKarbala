\set ON_ERROR_STOP 1
insert into departments(id,name,parent_id,level) values
 ('d0000000-0000-0000-0000-000000000001','مدير المديرية',null,1),('d0000000-0000-0000-0000-000000000002','معاون مدير المديرية','d0000000-0000-0000-0000-000000000001',2),
 ('d0000000-0000-0000-0000-000000000003','قسم تجهيز خدمات المعلوماتية','d0000000-0000-0000-0000-000000000002',3),('d0000000-0000-0000-0000-000000000004','شعبة التسويق والمتابعة','d0000000-0000-0000-0000-000000000003',4);
insert into work_schedules(id,name,type) values ('50000000-0000-0000-0000-000000000001','مناوب أ','roster'),('50000000-0000-0000-0000-000000000002','مناوب ب','roster'),('50000000-0000-0000-0000-000000000003','مناوب ج','roster');
insert into work_schedule_days select s,d,null,null,m,e,n,not(m or e or n) from (values
 ('50000000-0000-0000-0000-000000000001'::uuid,4,true,false,false),('50000000-0000-0000-0000-000000000002',4,false,true,true),
 ('50000000-0000-0000-0000-000000000003',4,false,false,true),('50000000-0000-0000-0000-000000000003',5,true,false,false)) v(s,d,m,e,n);
insert into work_schedule_days select s.id,g,null,null,false,false,false,true from work_schedules s, generate_series(0,6) g where not exists(select from work_schedule_days w where w.schedule_id=s.id and w.day_of_week=g);
insert into profiles(id,full_name,department_id,work_schedule_id,admin_role) values
 ('a0000000-0000-0000-0000-000000000001','مناف','d0000000-0000-0000-0000-000000000004','50000000-0000-0000-0000-000000000001',null),
 ('a0000000-0000-0000-0000-000000000002','مسلم','d0000000-0000-0000-0000-000000000004','50000000-0000-0000-0000-000000000002',null),
 ('a0000000-0000-0000-0000-000000000003','متصل','d0000000-0000-0000-0000-000000000004','50000000-0000-0000-0000-000000000003',null),
 ('a0000000-0000-0000-0000-000000000004','ياسر','d0000000-0000-0000-0000-000000000004',null,null),
 ('a0000000-0000-0000-0000-000000000005','مدير القسم','d0000000-0000-0000-0000-000000000003',null,null),
 ('a0000000-0000-0000-0000-000000000006','بديل القسم','d0000000-0000-0000-0000-000000000003',null,null),
 ('a0000000-0000-0000-0000-000000000007','صباحي','d0000000-0000-0000-0000-000000000004',null,null);
update departments set manager_id='a0000000-0000-0000-0000-000000000004' where name like 'شعبة%';
update departments set manager_id='a0000000-0000-0000-0000-000000000005', deputy_manager_id='a0000000-0000-0000-0000-000000000006', inquiry_recipient_id='a0000000-0000-0000-0000-000000000004' where name like 'قسم%';
insert into financial_records select id,30,30,0,0 from profiles;
create function me(n int) returns void language sql as $$select set_config('request.jwt.claim.sub',case when n=0 then '' else 'a0000000-0000-0000-0000-00000000000'||n end,false)$$;
create function u(n int) returns uuid language sql immutable as $$select ('a0000000-0000-0000-0000-00000000000'||n)::uuid$$;
create function ok(b boolean, m text) returns void language plpgsql as $$begin if b is not true then raise exception 'FAIL %',m; end if; raise notice 'ok  %',m; end$$;
create function punch(n int, ts text) returns void language plpgsql as $$declare t timestamptz:=ts::timestamp at time zone 'Asia/Baghdad'; r uuid; begin
 select id into r from attendance_records where employee_id=u(n) and (created_at at time zone 'Asia/Baghdad')::date=ts::date;
 if r is null then insert into attendance_records(employee_id,check_in,raw_punches,status,created_at) values(u(n),t,jsonb_build_array(jsonb_build_object('time',t)),'present',t);
 else update attendance_records set raw_punches=raw_punches||jsonb_build_object('time',t) where id=r; end if; end$$;
create function key(n int,d date,i int) returns text language sql as $$select block_key from tof_roster_blocks(u(n),d) order by start_at offset i-1 limit 1$$;
