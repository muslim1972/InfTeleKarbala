import {boot} from './base.mjs';
const db=await boot(); let bad=0,good=0;
const q=async(s)=>{try{return (await db.query(s)).rows}catch(e){return 'ERR '+e.message}};
const one=async s=>{const r=await q(s);return typeof r==='string'?r:(r[0]?Object.values(r[0])[0]:undefined)};
const U=n=>`a0000000-0000-0000-0000-00000000000${n.toString(16)}`;
const me=n=>q(`select set_config('request.jwt.claim.sub','${n?U(n):''}',false), set_config('app.trusted_leave_rpc','',false)`);
const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const sub=async(n,date,days,o={})=>{await me(n);return one(`select rlv_submit('${date}',${days??'null'},${o.shifts?`array['${o.shifts.join("','")}']`:'null'},${o.pay??true},${o.sub?`'${U(o.sub)}'`:'null'},'${o.reason??'سفر'}','{}',${o.src?`'${o.src}'`:'null'})`)};
const act=async(n,id,a='approved',notes)=>{await me(n);return one(`select process_leave_approval('${id}','${a}',${notes?`'${notes}'`:'null'})`)};
const L=async id=>(await q(`select status,leave_status,days_count d,start_date::text s,end_date::text e,leave_shifts sh,unpaid_days up,is_deducted ded,supervisor_id sup,tof_deputy_id dep,substitute_status ss,returned_for_substitute ret from leave_requests where id='${id}'`))[0];
const B=async n=>(await q(`select remaining_leaves_balance b,coalesce(unpaid_leaves_total,0) u from financial_records where user_id='${U(n)}'`))[0];
const setB=async(n,b)=>{await me(0);await q(`update financial_records set remaining_leaves_balance=${b},unpaid_leaves_total=0 where user_id='${U(n)}'`)};
const punch=async(n,t)=>{await me(0);return q(`select punch(${n},'${t}')`)};
const notes=async(n,w='')=>{const r=await q(`select type,title,content,metadata,is_read from system_notifications where recipient_id='${U(n)}' ${w} order by created_at desc`);return r};
const wipe=async()=>{await me(0);await db.exec('delete from rlv_documents; delete from rlv_cuts; delete from leave_history; delete from leaves_details; delete from system_notifications; delete from leave_requests; delete from attendance_records;');for(const n of [1,2,3,4,5,7,8])await setB(n,30)};
const today=await one("select rlv_today()::text"); const add=(d,k)=>new Date(Date.parse(d)+k*864e5).toISOString().slice(0,10);
if(!today.startsWith('2026-12'))console.log('تنبيه: التواريخ مثبتة على كانون الأول 2026');
// بيانات إضافية
await me(0);
await db.exec(`insert into official_holidays values('عيد الانتصار','2026-12-10','2026-12-10'),('الميلاد','2026-12-24','2026-12-24'); delete from attendance_settings; insert into attendance_settings values('{Friday,Saturday}');
insert into profiles(id,full_name,admin_role,department_id) values('${U(8)}','مدير المديرية','director','d0000000-0000-0000-0000-000000000001'),('${U(9)}','المعاون',null,'d0000000-0000-0000-0000-000000000002'),
 ('${U(10)}','مدير المالي',null,null),('${U(11)}','بديل المالي',null,null),('${U(12)}','طابعة',null,null),('${U(13)}','بابلي',null,null),('${U(14)}','مدير مالي بابل',null,null);
update profiles set is_printer_operator=true where id='${U(12)}'; update profiles set governorate='babil' where id in('${U(13)}','${U(14)}');
update departments set manager_id='${U(8)}' where level=1; update departments set deputy_manager_id='${U(9)}' where level=2;
insert into departments(id,name,level,manager_id,deputy_manager_id,governorate) values(gen_random_uuid(),'قسم المالي والاداري',3,'${U(10)}','${U(11)}','karbala'),(gen_random_uuid(),'شعبة الشؤون المالية',4,'${U(7)}',null,'karbala'),(gen_random_uuid(),'قسم المالي والاداري',3,'${U(14)}',null,'babil');
insert into financial_records select id,30,30,0,0 from profiles on conflict do nothing;`);
let r,l,id;
// T1
r=await sub(7,'2026-12-27',0);ok(!r.success,'0 يوم');r=await sub(7,'2026-12-27',10);ok(!r.success,'10 أيام');
r=await sub(7,'2026-12-25',1);ok(!r.success&&/الجمعة/.test(r.message),'تبدأ بجمعة',r);
r=await sub(7,'2026-12-23',2);ok(!r.success&&/عطلة رسمية/.test(r.message),'تنتهي بعطلة',r);
r=await sub(7,'2026-11-30',1);ok(r.code==='RLV_MONTH','شهر سابق',r);
r=await sub(7,'2026-12-01',1);ok(r.success===true,'أول الشهر الحالي',r);
r=await sub(7,'2026-12-27',9);ok(r.success===true,'9 أيام',r);l=await L(r.request_id);ok(l.e==='2027-01-04'&&l.d===9,'النهاية محسوبة',l);
r=await sub(7,'2027-01-04',1);ok(!r.success&&/يتداخل/.test(r.message),'تداخل',r);
await punch(7,'2026-12-02 08:10');r=await sub(7,'2026-12-02',1);ok(r.code==='RLV_ATTENDED','يوم حضور',r);
r=await sub(7,'2026-12-06',1,{reason:' '});ok(!r.success,'بلا سبب');
await me(0);r=await one(`select rlv_submit('2026-12-27',1)`);ok(/Authentication/.test(r),'بلا جلسة',r);
await wipe();
// T2
r=await sub(7,'2026-12-27',2);id=r.request_id;l=await L(id);ok(l.sup===U(5)&&l.dep===U(6),'التوجيه لمدير القسم وبديله',l);
ok((await notes(5)).length===1&&(await notes(6)).length===1&&(await notes(4)).length===0,'إشعار المدير وبديله لا الشعبة',[await notes(5),await notes(6)]);
r=await act(4,id);ok(!r.success,'الشعبة لا تعتمد');r=await act(7,id);ok(!r.success,'لا يعتمد نفسه');r=await act(6,id);ok(r.status==='approved','البديل يعتمد',r);
ok((await B(7)).b===28,'الخصم',await B(7));{const n=await notes(7);ok(n.length===1&&/بديل مدير/.test(n[0].content),'نص الموافقة',n);const f=await notes(5);ok(f[0].type==='leave_fyi','المدير للعلم',f)}
await wipe();
r=await sub(7,'2026-12-27',1,{sub:2});id=r.request_id;ok(r.waiting_for_substitute===true&&(await notes(5)).length===0&&(await notes(6)).length===0&&(await notes(2)).length===1,'البديل أولاً',await notes(5));
r=await act(5,id);ok(!r.success,'لا اعتماد قبل البديل');await me(2);r=await one(`select respond_to_substitute_request('${id}','approve')`);ok(r.success&&(await notes(5)).length===1&&(await notes(6)).length===1,'ثم المدير وبديله',[r,await notes(5),await notes(6)]);
ok(/مدير القسم/.test((await notes(7))[0].content),'النص مدير القسم');await me(2);r=await q(`select * from tof_substitute_push_targets('${id}')`);ok([5,6].every(n=>r.some(x=>Object.values(x)[0]===U(n)))&&r.length===3,'أهداف التنبيه (المدير وبديله وصاحب الطلب)',r);
r=await sub(1,'2026-12-31',null,{shifts:['m'],sub:7});ok(r.success===true,'بديل قيد الانتظار ليس مجازاً',r);r=await act(5,id);r=await sub(3,'2026-12-31',null,{shifts:['n'],sub:13});ok(!r.success,'بديل من محافظة أخرى',r);
r=await sub(4,'2026-12-27',1,{sub:7});ok(!r.success&&/مجاز/.test(r.message),'بديل مجاز',r);
r=await sub(5,'2026-12-27',1);l=await L(r.request_id);ok(l?.sup===U(9)||l?.dep===U(9),'مدير القسم إلى المعاون',[r,l]);
r=await sub(8,'2026-12-27',3);id=r.request_id;l=await L(id);ok(l.sup===U(8)&&/الجهة العليا/.test((await notes(8))[0].content),'مدير المديرية لنفسه',l);r=await act(8,id);ok(r.status==='approved'&&(await B(8)).b===27,'يعتمد ويُخصم',[r,await B(8)]);
await me(8);r=await one(`select modify_leave_request('${id}','canceled')`);ok(r.success&&(await B(8)).b===30&&(await L(id)).status==='canceled','إلغاؤه',[r,await B(8),await L(id)]);
await wipe();
// اعتذار البديل ثم إعادة التقديم
r=await sub(7,'2026-12-27',2,{sub:2});id=r.request_id;await me(2);await one(`select respond_to_substitute_request('${id}','reject','مشغول')`);r=await notes(7);ok(r[0].metadata.rlv===true,'علامة اختيار بديل',r[0]);
await me(7);r=await one(`select rlv_retry_data('${id}')`);ok(r?.days===2,'بيانات الإعادة',r);await me(3);ok(await one(`select rlv_retry_data('${id}')`)==null,'لصاحبها فقط');
r=await sub(7,'2026-12-27',2,{sub:3,src:id});ok(r.success===true,'بديل آخر',r);await wipe();
// T3
r=await sub(7,'2026-12-27',2);id=r.request_id;await me(4);r=await one(`select rlv_return_for_substitute('${id}')`);ok(!r.success,'الشعبة لا تعيد');
await me(6);r=await one(`select rlv_return_for_substitute('${id}')`);ok(r.success,'البديل يعيد',r);l=await L(id);ok(l.status==='rejected'&&l.ret===true,'حالة الإعادة',l);{const n=await notes(7);ok(n.length===1&&n[0].type==='rlv_returned'&&!n[0].is_read,'إشعار واحد',n)}
ok((await notes(5,'and not is_read')).length===0,'لا يبقى إشعار مفتوح للمدير',await notes(5));
await q(`update leave_requests set created_at='2026-11-29',start_date='2026-11-29',end_date='2026-11-30' where id='${id}'`);
r=await sub(7,'2026-11-29',2,{sub:3,src:id});ok(r.code==='RLV_MONTH','استثناء الشهر يسقط بعد 7 أيام',r);
await wipe();
// T3 مناوب زمنية بلا بديل
await me(1);const key=await one(`select key(1,'2026-12-31',1)`);r=await one(`select tof_roster_submit('2026-12-31','${key}','shift_end','14:00',null,'x')`);ok(r.success===true,'زمنية مناوب بلا بديل',r);id=r.request_id;l=await L(id);ok(l.ss==='none'&&(await notes(5)).length===1&&(await notes(6)).length===1,'إلى المدير مباشرة',[l,await notes(5),await notes(6)]);
await me(5);r=await one(`select rlv_return_for_substitute('${id}')`);ok(r.success,'إعادة زمنية',r);await me(1);r=await one(`select tof_roster_retry_data('${id}')`);ok(r?.subtype==='shift_end','بيانات زمنية مُعادة',r);
r=await one(`select tof_roster_submit('2026-12-31','${key}','shift_end','14:00','${U(2)}','x')`);ok(r.success===true,'أُعيد تقديمها ببديل',r);
await me(7);r=await one(`select tof_submit_morning('2026-11-29','shift_start','08:00','09:00','x')`);ok(r.code==='RLV_MONTH','زمنية صباحي شهر سابق',r);
await wipe();
await me(1);r=await one(`select tof_roster_submit('2026-12-31','${key}','shift_end','14:00',null,'x')`);id=r.request_id;r=await act(5,id);ok(r.status==='approved','اعتماد زمنية بلا بديل',r);
await wipe();
// T4
await setB(7,1);r=await sub(7,'2026-12-27',3);await act(5,r.request_id);l=await L(r.request_id);ok(l.up===2&&(await B(7)).b===0&&(await B(7)).u===2,'نقص الرصيد بدون راتب',[l,await B(7)]);
await me(7);let c=await one(`select modify_leave_request('${r.request_id}','canceled',null,null,null,null,'x')`);ok(c.success===true,'طلب إلغاء',c);ok((await notes(5,"and metadata->>'is_cancellation_request'='true'")).length===1&&(await notes(6)).some(n=>n.metadata.decision_kind==='canceled'),'إشعار الإلغاء للاثنين');
await me(6);c=await one(`select process_leave_modification_approval('${r.request_id}','approved')`);ok(c.success&&(await B(7)).b===1&&(await B(7)).u===0,'أعيد كما كان',[c,await B(7)]);
await wipe();r=await sub(7,'2026-12-27',3,{pay:false});await act(5,r.request_id);ok((await B(7)).b===30&&(await B(7)).u===3,'بدون راتب لا يمس الرصيد',await B(7));
await wipe();r=await sub(7,'2026-12-27',3);id=r.request_id;r=await sub(7,'2026-12-28',2,{src:id});ok(r.success&&(await L(id)).status==='canceled','التعديل يستبدل',r);ok((await notes(5,'and not is_read')).length===1,'إشعار واحد مفتوح بعد التعديل',await notes(5));
await me(7);c=await one(`select modify_leave_request('${r.request_id}','edited','2026-12-28','2027-02-28',1)`);ok(!c.success,'المسار القديم مغلق',c);c=await one(`select modify_leave_request('${r.request_id}','canceled')`);ok(c.success&&(await L(r.request_id)).status==='canceled','سحب المعلق',c);ok((await notes(5,'and not is_read')).length===0,'أُغلق إشعار المدير');
await wipe();r=await sub(7,'2026-12-20',3);await act(5,r.request_id);await me(7);c=await one(`select modify_leave_request('${r.request_id}','canceled')`);ok(!c.success,'لا إلغاء بعد البداية',c);
// T5 الصباحي: 1..7 يبصم يوم 6
await wipe();r=await sub(7,'2026-12-01',7);id=r.request_id;await act(5,id);ok((await B(7)).b===23,'خصم 7');
await punch(7,'2026-12-06 08:05');l=await L(id);
ok(l.d===3&&l.e==='2026-12-03'&&(await B(7)).b===27,'مثال المالك مع عطلة ملاصقة (4 جمعة، 5 سبت؟)',[l,await B(7)]);
ok((await q(`select duration d,end_date::text e from leaves_details`))[0].d===l.d,'سجل التمتع');ok((await notes(7,"and type='rlv_auto_cut'")).length===1&&(await notes(5,"and type='rlv_auto_cut'")).length===1,'إشعار القطع');
await punch(7,'2026-12-06 14:00');ok((await L(id)).d===l.d&&(await q('select * from rlv_cuts')).length===1,'لا قطع مكرر');
await wipe();r=await sub(7,'2026-12-13',5);id=r.request_id;await act(5,id);await punch(7,'2026-12-16 08:00');l=await L(id);ok(l.d===3&&l.e==='2026-12-15'&&(await B(7)).b===27,'قطع وسط الأسبوع',l);
await wipe();await setB(7,2);r=await sub(7,'2026-12-13',5);id=r.request_id;await act(5,id);ok((await B(7)).u===3,'2 مدفوعة و3 بدون');await punch(7,'2026-12-16 08:00');ok((await B(7)).b===0&&(await B(7)).u===1,'يُعاد غير المدفوع أولاً',await B(7));
await wipe();r=await sub(7,'2026-12-13',5);id=r.request_id;await act(5,id);await punch(7,'2026-12-13 08:00');l=await L(id);ok(l.status==='canceled'&&(await B(7)).b===30&&(await q('select * from leaves_details')).length===0,'أول يوم يلغيها',[l,await B(7)]);
await wipe();r=await sub(7,'2026-12-13',3);id=r.request_id;await punch(7,'2026-12-14 08:00');ok((await L(id)).d===1,'D279: النافذ المعلق يُقطع');await act(5,id);l=await L(id);ok(l.status==='approved'&&l.d===1&&(await B(7)).b===29,'يُقطع عند الاعتماد',[l,await B(7)]);
// T6 مناوب: 2 خميس مسائي+خفر، 3 خميس خفر + جمعة صباحي. الخميس 17
await wipe();r=await sub(2,'2026-12-17',null,{shifts:['e','n']});id=r.request_id;l=await L(id);ok(l.d===3&&l.e==='2026-12-17','مسائي+خفر=3',l);
r=await sub(2,'2026-12-16',null,{shifts:['m']});ok(!r.success&&/لا مناوبة/.test(r.message),'يوم تعويضية',r);r=await sub(2,'2026-12-17',null,{shifts:['m']});ok(!r.success,'شفت غير مجدول');
await act(5,id);r=(await q(`select roster_evaluate_day('${U(2)}','2026-12-17') r`));ok(!JSON.stringify(r).includes('ERR')&&(r[0].r.units??0)===0,'المحرك: مشمول',r);
await wipe();r=await sub(2,'2026-12-17',null,{shifts:['e']});id=r.request_id;await act(5,id);r=(await q(`select roster_evaluate_day('${U(2)}','2026-12-17') r`));ok(JSON.stringify(r).includes('خفر')&&!JSON.stringify(r).includes('مسائي'),'الخفر يبقى مطلوباً',r);
await punch(2,'2026-12-17 19:50');l=await L(id);ok(l.d===1&&l.status==='approved','حضور الخفر مبكراً لا يقطع المسائي',l);await punch(2,'2026-12-18 08:00');ok((await L(id)).status==='approved','خروج الخفر لا يقطع');
r=await sub(2,'2026-12-17',null,{shifts:['n']});ok(!r.success&&r.code==='RLV_ATTENDED','طلب شفت حضره',r);
await wipe();r=await sub(2,'2026-12-17',null,{shifts:['n']});id=r.request_id;await act(5,id);await punch(2,'2026-12-17 14:25');await punch(2,'2026-12-17 20:20');l=await L(id);ok(l.d===2&&l.status==='approved','خروج المسائي 20:20 لا يقطع الخفر',l);
await punch(2,'2026-12-17 23:00');l=await L(id);ok(l.status==='canceled'&&(await B(2)).b===30,'حضور فعلي للخفر يلغي',l);
await wipe();r=await sub(2,'2026-12-17',null,{shifts:['e','n']});id=r.request_id;await act(5,id);await punch(2,'2026-12-17 21:00');l=await L(id);ok(l.d===1&&JSON.stringify(l.sh)==='["e"]'&&(await B(2)).b===29,'يبقى المسائي ويسقط الخفر',[l,await B(2)]);
await wipe();r=await sub(3,'2026-12-17',null,{shifts:['n']});id=r.request_id;await act(5,id);await punch(3,'2026-12-18 07:30');ok((await L(id)).status==='approved','حضوره لصباحي الجمعة 07:30 لا يقطع خفر الخميس',await L(id));
r=(await q(`select roster_evaluate_day('${U(3)}','2026-12-18') r`));ok(!JSON.stringify(r).includes('خفر')&&!JSON.stringify(r).includes('ERR'),'محرك الجمعة لا يعدّ خفر الأمس',r);
await wipe();r=await sub(3,'2026-12-17',null,{shifts:['n']});ok(r.success);r=await sub(3,'2026-12-18',null,{shifts:['m']});ok(r.success===true,'طلب ثانٍ لصباحي الجمعة',r);
r=await sub(2,'2026-12-31',null,{shifts:['e']});ok(r.success);await me(2);r=await one(`select rlv_context('2026-12-31')`);ok(r.shifts.length===2&&r.shifts[0].taken===true&&r.shifts[1].taken===false&&r.shifts[1].days===2&&r.shifts[1].next_day,'السياق',r);
const kn=await one(`select key(2,'2026-12-31',1)`);await me(2);r=await one(`select tof_roster_submit('2026-12-31','${kn}','shift_start','15:00',null,'x')`);ok(!r.success,'زمنية داخل شفت مجاز',r);
// T7 الإضبارة
await wipe();r=await sub(7,'2026-12-21',2);id=r.request_id;await act(5,id);await me(0);ok(await one('select rlv_finalize()')===0,'ما قبل الاعتماد الزمني لا يشمل');
r=await sub(3,'2026-12-18',null,{shifts:['m']});await act(5,r.request_id);
await me(0);await q(`update leave_requests set start_date='2026-12-25',end_date='2026-12-25' where id='${id}'`);
const fin=async()=>{await me(0);const d=(await db.query("select pg_get_functiondef('rlv_finalize'::regproc) d")).rows[0].d;await db.exec(d.replace("now() at time zone 'Asia/Baghdad'","timestamp '2026-12-26 03:00'"));const n=await one('select rlv_finalize()');await db.exec(d);return n};
r=await fin();ok(r===1,'فُتحت الإضبارة',r);ok((await notes(10,"and type='rlv_dossier_finance'")).length===1&&(await notes(11,"and type='rlv_dossier_finance'")).length===1&&(await notes(14)).length===0,'المالي وبديله فقط',await notes(10));console.log('   نص:',(await notes(10))[0].content);
ok(await fin()===0,'لا تكرار');await me(12);r=await one(`select rlv_print_data('${id}')`);ok(/غير مصرح/.test(r),'لا طباعة قبل الموافقة',r);r=await one(`select rlv_mark_printed('${id}')`);ok(!r.success,'لا توثيق قبل الموافقة',r);
for(const n of [7,5,14,12]){await me(n);r=await one(`select rlv_finance_approve('${id}')`);ok(/القرار لمدير/.test(r),'غير المالي مرفوض '+n,r)}
await me(11);r=await one(`select rlv_finance_approve('${id}')`);ok(r.success,'بديل المالي يوافق',r);await me(10);r=await one(`select rlv_finance_approve('${id}')`);ok(!r.success,'مرة واحدة');ok((await notes(10,"and type='rlv_dossier_finance' and not is_read")).length===0,'أُغلق عند الآخر');
ok((await notes(12)).length===1,'إشعار الطابعة');await me(7);r=await one(`select rlv_print_data('${id}')`);ok(/غير مصرح/.test(r),'صاحبها لا يطبع');await me(12);r=await one(`select rlv_print_data('${id}')`);ok(r?.days===2&&r.approved_by==='مدير القسم'&&/مدير/.test(r.approved_position)&&!!r.approved_at,'بيانات الطباعة',r);
r=await one(`select rlv_mark_printed('${id}')`);ok(r.success&&r.already_printed===false,'وُثقت',r);ok((await notes(10,"and type='rlv_dossier_sign'")).length===1,'إشعار التوقيع');r=await one(`select rlv_mark_printed('${id}')`);ok(r.already_printed===true,'إعادة الطباعة');
ok(!(await notes(7)).some(n=>/dossier/.test(n.type)),'لا يصل صاحبها');
// محافظة بلا مدير مالي
await wipe();r=await sub(7,'2026-12-21',2);id=r.request_id;await act(5,id);await me(0);await q(`update leave_requests set start_date='2026-12-25',end_date='2026-12-25' where id='${id}'`);await q(`update departments set manager_id=null,deputy_manager_id=null where name='قسم المالي والاداري' and governorate='karbala'`);ok(await fin()===0,'بلا مالي: تنتظر');await me(0);await q(`update departments set deputy_manager_id='${U(11)}' where name='قسم المالي والاداري' and governorate='karbala'`);ok(await fin()===1,'تُرسل عند تعيينه (بديل فقط)');
// T8
await wipe();r=await sub(7,'2026-12-27',1);id=r.request_id;const asUser=async s=>{await me(7);await db.exec('set role authenticated');const x=await q(s);await db.exec('reset role');return x};
r=await asUser(`update leave_requests set end_date='2027-03-01' where id='${id}' returning id`);ok(/Unauthorized direct/.test(r),'تعديل مباشر للنهاية',r);
r=await asUser(`update leave_requests set leave_shifts='{m}' where id='${id}' returning id`);ok(/Unauthorized direct/.test(r),'تعديل الشفتات',r);
r=await asUser(`select set_config('app.trusted_leave_rpc','true',false)`);await db.exec('set role authenticated');r=await q(`update leave_requests set status='approved',leave_status='approved' where id='${id}' returning id`);await db.exec('reset role');ok(/Unauthorized direct/.test(r),'تزوير متغير الجلسة',r);
r=await asUser(`insert into leave_requests(user_id,leave_type,start_date,end_date,days_count,status) values('${U(7)}','regular','2027-01-01','2027-01-30',1,'pending') returning id`);ok(/من نماذجها/.test(r),'إدراج مباشر',r);
r=await asUser(`update leave_requests set is_read_by_employee=true where id='${id}' returning id`);ok(r.length===1,'القراءة مسموحة',r);
for(const f of [`rlv_apply_cut('${id}')`,`rlv_finalize()`,`rlv_modify('${id}','canceled','')`,`rlv_finance('karbala')`]){r=await asUser(`select ${f}`);ok(/permission denied/.test(r),'مغلقة '+f,r)}
r=await asUser('select * from rlv_documents');ok(/permission denied/.test(r),'جدول الإضبارة',r);
await me(7);r=await one(`select submit_typed_leave_request('regular'::text,'2026-12-28'::date,'2027-02-01'::date,1,'x'::text,'${U(5)}'::uuid,array['${U(5)}']::uuid[],1,null::text,true,'{}'::text[],null::text,true,null::time,null::time,null::uuid)`);ok(!r.success&&/نموذج جديد/.test(r.message),'المسار العام',r);
await me(0);await q(`insert into system_notifications(id,recipient_id,metadata) values('e0000000-0000-0000-0000-000000000001','${U(7)}',jsonb_build_object('employee_id','${U(1)}','days_count',30,'shift_date','2026-12-24'))`);
await me(7);r=await one(`select resolve_shift_absence_or_penalty('e0000000-0000-0000-0000-000000000001','leave')`);ok(/غير مصرح/.test(r)||/غير مصرح/.test(r?.message),'إشعار مزوّر',r);
await me(1);r=await one(`select rlv_punch_preview('${U(7)}')`);ok(/Forbidden/.test(r),'معاينة لغيره',r);
// إضافات بعد أول تجربة حية
await wipe();r=await sub(7,'2026-12-29',2);id=r.request_id;
await me(5);ok(await one(`select rlv_can_return('${id}')`)===true||await (async()=>{await me(6);return (await one(`select rlv_can_return('${id}')`))===true})(),'الزر يظهر للمدير أو بديله');
await me(7);ok(await one(`select rlv_can_return('${id}')`)===false,'الزر لا يظهر لصاحب الطلب');
await me(4);ok(await one(`select rlv_can_return('${id}')`)===false,'الزر لا يظهر للشعبة');
await wipe();r=await sub(7,'2026-12-29',2,{sub:4});await me(5);ok(await one(`select rlv_can_return('${r.request_id}')`)===false,'لا زر مع بديل مسمى',r);
await wipe();await me(0);await q(`insert into leave_requests(user_id,leave_type,start_date,end_date,days_count,status) values('${U(7)}','long_regular',null,null,30,'approved')`);
r=await sub(7,'2026-12-29',2);ok(!r.success&&/طويلة قائمة/.test(r.message),'طويلة مفتوحة تمنع',r);
await wipe();
console.log(`\n${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
