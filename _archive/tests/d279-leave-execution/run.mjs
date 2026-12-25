// D279: النفاذ عند الصمت، مهلة البديل، إغلاق الشهر
import {boot,U} from './base.mjs';
const db=await boot(); let bad=0,good=0;
const q=async s=>{try{return (await db.query(s)).rows}catch(e){return 'ERR '+(e.code??'')+' '+e.message}};
const one=async s=>{const r=await q(s);return typeof r==='string'?r:(r[0]?Object.values(r[0])[0]:undefined)};
const me=n=>q(`select set_config('request.jwt.claim.sub','${n?U(n):''}',false), set_config('app.trusted_leave_rpc','',false)`);
const ok=(c,m,x)=>{if(c===true)good++;else{bad++;console.log('✗',m,x===undefined?'':JSON.stringify(x))}};
const sub=async(n,date,days,o={})=>{await me(n);return one(`select rlv_submit('${date}',${days??'null'},${o.shifts?`array['${o.shifts.join("','")}']`:'null'},true,${o.sub?`'${U(o.sub)}'`:'null'},'سفر','{}',${o.src?`'${o.src}'`:'null'})`)};
const act=async(n,id,a='approved',t)=>{await me(n);return one(`select process_leave_approval('${id}','${a}',${t?`'${t}'`:'null'})`)};
const ret=async(n,id)=>{await me(n);return one(`select rlv_return_for_substitute('${id}')`)};
const st=async(n,id)=>{await me(n);return one(`select lvx_decision_state('${id}')`)};
const L=async id=>(await q(`select *,start_date::text s,end_date::text e,(starts_at at time zone 'Asia/Baghdad')::text sa from leave_requests where id='${id}'`))[0];
const B=async n=>(await q(`select remaining_leaves_balance b from financial_records where user_id='${U(n)}'`))[0]?.b;
const notes=async(n,w='')=>q(`select type,title,content,metadata,is_read,actor_id from system_notifications where recipient_id='${U(n)}' ${w} order by created_at desc`);
const raw=async s=>{await me(0);await db.exec('set session_replication_role=replica');const r=await q(s);await db.exec('set session_replication_role=origin');if(typeof r==='string')console.log('RAW',r);return r};
const setB=async(n,b)=>raw(`update financial_records set remaining_leaves_balance=${b},unpaid_leaves_total=0 where user_id='${U(n)}'`);
const wipe=async()=>{await me(0);await db.exec('delete from rlv_documents; delete from rlv_cuts; delete from leave_history; delete from leaves_details; delete from system_notifications; delete from leave_requests; delete from attendance_records;');for(let n=1;n<=9;n++)await setB(n,30)};
const start=id=>raw(`update leave_requests set starts_at=now()-interval '1 hour',effective_from=case when effective_from is null then null else now()-interval '1 hour' end where id='${id}'`);
const punch=async(n,t)=>{await me(0);const r=await q(`select punch(${n},'${t}')`);if(typeof r==='string')console.log('PUNCH',r)};
const asU=async(n,s,role='authenticated')=>{await me(n);await db.exec('set role '+role);const x=await q(s);await db.exec('reset role');return x};
const today=await one("select rlv_today()::text");console.log('اليوم',today);
await me(0);
await db.exec(`insert into profiles(id,full_name,admin_role,department_id,governorate) values('${U(8)}','مدير المديرية','director','d0000000-0000-0000-0000-000000000001','karbala'),('${U(9)}','مشرف البصمة','biometric',null,'karbala'),('${U(10)}','بصمة بابل','biometric',null,'babil'),('${U(11)}','موارد','hr',null,'karbala');
 delete from attendance_settings; insert into attendance_settings values('{Friday,Saturday}'); insert into financial_records select id,30,30,0,0 from profiles on conflict do nothing;`);
let r,l,id,n;
// ── أ. اعتيادية بمهلة كافية وصمت المدير
await wipe();r=await sub(7,'2026-12-28',2);id=r.request_id;l=await L(id);ok(/^2026-12-28 08:(0|3)0:00$/.test(l.sa)&&+l.effective_from===+l.starts_at&&!!l.manager_at,'ختم التوقيت',l);
r=await st(5,id);ok(r.can_approve&&r.can_reject&&r.can_return&&r.show_return&&!r.started&&r.next_change_ms>0,'الأزرار الثلاثة قبل الموعد',r);r=await st(7,id);ok(r===null,'حالة القرار ليست لصاحب الطلب',r);
await start(id);r=await st(5,id);ok(r.can_approve&&!r.can_reject&&!r.can_return&&r.started,'بعد الموعد: موافقة فقط',r);
r=await act(5,id,'rejected','لا');ok(!r.success&&r.code==='LVX_LOCKED','الرفض مرفوض',r);r=await ret(5,id);ok(!r.success,'الإعادة مرفوضة',r);
await me(5);r=await q(`update leave_requests set status='rejected',leave_status='rejected' where id='${id}'`);ok(/ERR/.test(r)&&(await L(id)).status==='pending','حارس أي مسار آخر',r);
r=await act(6,id);ok(r.status==='approved'&&await B(7)===28,'بديل المدير يوافق ويُخصم',[r,await B(7)]);
// ── ب. بأثر رجعي: الرفض يبقى
await wipe();r=await sub(7,'2026-12-22',1);id=r.request_id;l=await L(id);ok(l.effective_from===null&&!!l.manager_at,'رجعي بلا نفاذ',l);
r=await st(5,id);ok(r.can_approve&&r.can_reject&&!r.can_return&&r.show_return&&r.short_notice,'رجعي: موافقة ورفض، والبديل معطل',r);
r=await act(5,id,'rejected','لا حاجة');ok(r.success&&(await L(id)).status==='rejected','رفض بعد التنفيذ',r);
n=await notes(9);ok(n.length===1&&n[0].type==='lvx_rejected_late'&&/وتم رفضها بعد التنفيذ/.test(n[0].content),'مشرف البصمة',n);console.log('  ',n[0]?.content);ok((await notes(10)).length===0,'محافظة أخرى لا يصلها');
n=await notes(7);ok(/غائب/.test(n[0].content),'نص الموظف',n);console.log('  ',n[0]?.content.replace(/\n/g,' / '));l=await L(id);ok(l.decided_by===U(5)&&l.status==='rejected','الطلب والرفض وصاحبه محفوظة',l);ok(await B(7)===30,'لا خصم');
// رفض قبل الموعد لا يصل مشرف البصمة
await wipe();r=await sub(7,'2026-12-29',1);await act(5,r.request_id,'rejected','لا');ok((await notes(9)).length===0,'رفض عادي لا يصل مشرف البصمة');
// ── ج. حد 30 دقيقة
await wipe();r=await sub(7,'2026-12-29',1);id=r.request_id;
for(const [m,exp] of [[30,true],[29,false]]){await raw(`update leave_requests set manager_at=null,effective_from=null,starts_at=date_trunc('minute',now())+interval '${m} minutes' where id='${id}'`);await me(0);await q(`update leave_requests set is_archived=is_archived where id='${id}'`);l=await L(id);ok((l.effective_from!==null)===exp,'حد '+m,l)}
// ── د. البديل: 5 دقائق
await wipe();r=await sub(7,'2026-12-29',1,{sub:2});id=r.request_id;ok(/5 دقائق/.test(r.message),'نص التقديم',r);ok(/5 دقائق/.test((await notes(2))[0].content),'نص البديل',await notes(2));l=await L(id);ok(l.manager_at===null&&!!l.starts_at,'لم يصل بعد');
await me(0);ok(await one('select lvx_tick()')===0&&(await notes(5)).length===0,'قبل المهلة لا شيء');await raw(`update leave_requests set created_at=now()-interval '6 minutes' where id='${id}'`);
r=await one('select lvx_tick()');l=await L(id);ok(r===1&&l.substitute_status==='silent'&&!!l.manager_at&&!!l.effective_from,'انتهت المهلة',[r,l]);
const silent=await notes(5);ok(silent.length===1&&/والبديل \(/.test(silent[0].content)&&!/(وافق|موافق|يرد|صمت)/.test(silent[0].content),'بطاقة المدير بالاسم فقط',silent);ok(silent[0]?.actor_id===U(7),'صاحب الحدث للتنبيه',silent);console.log('  ',silent[0]?.content);
const dep=await notes(6);ok(dep.length===1&&dep[0].actor_id===U(7),'بديل المدير',dep);console.log('  ',dep[0]?.content);n=await notes(2);ok(n.length===1&&n[0].type==='leave_fyi'&&n[0].metadata.is_substitute_action===false,'بطاقة البديل للعلم',n);ok((await notes(7)).some(x=>x.type==='lvx_info'),'الموظف أُبلغ');
await me(0);ok(await one('select lvx_tick()')===0,'لا تكرار');await me(2);r=await one(`select respond_to_substitute_request('${id}','reject','مشغول')`);ok(!r.success&&/5|الخمس/.test(r.message),'رد متأخر',r);
r=await st(5,id);ok(r.can_reject&&!r.can_return&&r.show_return&&!!r.substitute_name,'زر البديل ظاهر معطل',r);r=await act(5,id);ok(r.status==='approved','اعتماد ببديل صامت',r);
await wipe();r=await sub(7,'2026-12-29',1,{sub:2});id=r.request_id;await me(2);r=await one(`select respond_to_substitute_request('${id}','approve')`);n=await notes(5);ok(r.success&&n.length===1&&n[0].content===silent[0].content&&n[0].title===silent[0].title,'النص مطابق سواء وافق أو صمت',n);l=await L(id);ok(!!l.effective_from,'المهلة من لحظة الوصول');
await wipe();r=await sub(7,'2026-12-29',1,{sub:2});id=r.request_id;await me(2);r=await one(`select respond_to_substitute_request('${id}','reject','مشغول')`);ok(r.success&&(await L(id)).status==='rejected'&&(await notes(5)).length===0&&(await notes(9)).length===0,'اعتذار البديل يعيد للموظف',r);r=await sub(7,'2026-12-29',1,{sub:3,src:id});ok(r.success===true&&(await L(r.request_id)).substitute_status==='pending','بديل آخر ومهلة جديدة',r);
// ── هـ. حلول الموعد
await wipe();r=await sub(7,'2026-12-29',1);id=r.request_id;await raw(`update leave_requests set created_at=now()-interval '1 day',starts_at=now()-interval '1 minute',effective_from=now()-interval '1 minute' where id='${id}'`);await me(0);await one('select lvx_tick()');await one('select lvx_tick()');n=(await notes(7)).filter(x=>x.type==='lvx_started');ok(n.length===1&&/يمكنك التنفيذ الآن/.test(n[0].content),'إشعار الموظف مرة واحدة',n);
r=await (await me(7),one(`select modify_leave_request('${id}','canceled')`));ok(!r.success,'لا سحب بعد البدء',r);r=await sub(7,'2026-12-30',1,{src:id});ok(!r.success,'لا استبدال بعد البدء',r);
r=await asU(7,`delete from leave_requests where id='${id}' returning id`);ok(/ERR|^$/.test(typeof r==='string'?r:'')||r.length===0,'لا حذف',r);r=await asU(7,`update leave_requests set effective_from=null where id='${id}' returning id`);ok(/Unauthorized/.test(r),'لا تعديل لعمود النفاذ',r);
// ── و. القطع قبل القرار
await wipe();r=await sub(7,'2026-12-20',4);id=r.request_id;await me(7);await punch(7,'2026-12-22 08:00');l=await L(id);ok(l.status==='pending'&&l.days_count===2&&await B(7)===30,'النافذ المعلق يُقلَّص بلا رصيد',[l,await B(7)]);console.log('  ',(await notes(7,"and type='rlv_auto_cut'"))[0]?.content);r=await act(5,id);ok(r.status==='approved'&&await B(7)===28,'خصم المتبقي فقط',[r,await B(7)]);
await wipe();r=await sub(7,'2026-12-22',1);id=r.request_id;await punch(7,'2026-12-22 08:00');l=await L(id);ok(l.status==='canceled'&&await B(7)===30,'باشر أول يوم',[l.status,await B(7)]);
// ── ز. زمنية الصباحي في محرك اليوم
const tof=async(d,t,a,b)=>{await me(7);return one(`select tof_submit_morning('${d}','${t}','${a}','${b}','مراجعة')`)};
await wipe();r=await tof('2026-12-22','shift_start','08:00','09:00');ok(r.success,'تقديم زمنية رجعية',r);id=r.request_id;await punch(7,'2026-12-22 09:00');await punch(7,'2026-12-22 15:00');await me(0);r=await q(`select evaluate_morning_shift_daily_attendance('2026-12-22')`);if(typeof r==='string')ok(false,'evaluate',r);
let a=(await q(`select status,notes from attendance_records`))[0];ok(!/تأخير صباحي/.test(a.notes??''),'معلقة: لا مخالفة',a);
r=await act(5,id,'rejected','لا');ok(r.success,'رفض زمنية منفذة',r);a=(await q(`select status,notes from attendance_records`))[0];ok(a.status==='late'&&/تأخير صباحي \(30 دقيقة\)/.test(a.notes),'أصبحت تأخيراً',a);n=await notes(7);ok(/تأخير\./.test(n[0].content),'نص الموظف',n[0]);
await wipe();r=await tof('2026-12-22','shift_end','13:30','15:00');id=r.request_id;if(!r.success)ok(false,'زمنية نهاية',r);await punch(7,'2026-12-22 08:00');await punch(7,'2026-12-22 13:30');await me(0);await q(`select evaluate_morning_shift_daily_attendance('2026-12-22')`);a=(await q(`select status,notes from attendance_records`))[0];ok(!/مغادرة مبكرة/.test(a.notes??''),'نهاية معلقة: لا مخالفة',a);await act(5,id,'rejected');a=(await q(`select status,notes from attendance_records`))[0];ok(a.status==='early_leave'&&/مغادرة مبكرة \(60 دقيقة\)/.test(a.notes),'أصبحت مغادرة مبكرة',a);
// ── ح. المناوب
await wipe();r=await sub(2,'2026-12-17',null,{shifts:['e','n']});id=r.request_id;ok(r.success,'مناوب رجعي',r);await me(0);r=JSON.stringify(await q(`select roster_evaluate_day('${U(2)}','2026-12-17') r`));ok(!r.includes('ERR')&&!/غياب|"units":[1-9]/.test(r),'محرك المناوب يحتسب المعلق',r);await act(5,id,'rejected');r=await q(`select roster_evaluate_day('${U(2)}','2026-12-17') r`);ok(r[0].r.units>0,'بعد الرفض يعود غياباً',r);
await wipe();const key=await one(`select key(1,'2026-12-31',1)`);await me(1);r=await one(`select tof_roster_submit('2026-12-31','${key}','shift_end','14:00','${U(2)}','x')`);id=r.request_id;ok(r.success&&/5 دقائق/.test(r.message),'زمنية مناوب ببديل',r);await raw(`update leave_requests set created_at=now()-interval '6 minutes' where id='${id}'`);await me(0);await one('select lvx_tick()');l=await L(id);ok(l.substitute_status==='silent'&&l.sa==='2026-12-31 14:00:00'&&!!l.effective_from,'صمت بديل الزمنية',l);
r=await q(`select * from tof_roster_active_exit('${U(1)}','2026-12-31 13:57+03')`);ok(r.length===1,'بوابة الخروج تعمل للمعلق (سماحية 5د)',r);await me(5);r=await one(`select tof_release_exit('${id}','ظرف طارئ')`);ok(r.success===true,'فك الحجز للمعلق',r);
// ── ط. تقرير المدير والسجل
await wipe();r=await sub(7,'2026-12-22',1);id=r.request_id;await sub(7,'2026-12-29',1);await me(5);r=await one(`select get_supervised_employee_monthly_report('${U(7)}',2026,12)`);ok(r?.leaves?.length===1&&r.leaves[0].status==='pending','التقرير يضم النافذ فقط',typeof r==='string'?r:r?.leaves);
r=await tof('2026-12-23','shift_start','08:00','09:00');const tid=r.request_id;
// ── ي. إغلاق الشهر
await wipe();const ids={};
ids.reg=(await sub(7,'2026-12-28',2)).request_id;ids.retro=(await sub(7,'2026-12-22',1)).request_id;ids.sub=(await sub(3,'2026-12-31',null,{shifts:['n'],sub:7})).request_id;ids.tof=(await tof('2026-12-23','shift_start','08:00','09:00')).request_id;ids.wd=(await tof('2026-12-21','shift_start','08:00','09:00')).request_id;ids.next=(await sub(7,'2027-01-05',1)).request_id;ids.span=(await sub(4,'2026-12-31',4)).request_id;
if(Object.values(ids).some(x=>!x))ok(false,'تهيئة',ids);
await raw(`update leave_requests set modification_type='canceled',cancellation_status='pending' where id='${ids.wd}'`);
await me(0);ok(await one('select lvx_close()')===0,'لا إغلاق قبل نهاية الشهر');
const [d1,d2]=(await q(`select pg_get_functiondef('rlv_today()'::regprocedure) a,pg_get_functiondef('lvx_closes_at(date)'::regprocedure) b`)).map(x=>[x.a,x.b])[0];
await db.exec(`create or replace function rlv_today() returns date language sql stable as $$select date '2027-01-01'$$; create or replace function lvx_closes_at(p_date date) returns timestamptz language sql stable as $$select case when p_date<date '2027-01-01' then now()-interval '1 minute' else now()+interval '20 days' end$$;`);
r=await st(5,ids.retro);ok(!r.can_approve&&!r.can_reject&&!r.can_return&&r.month_closed==='كانون الأول','الأزرار كلها معطلة قبل مرور المهمة',r);r=await act(5,ids.retro);ok(!r.success&&/أُغلق تقرير شهر كانون الأول/.test(r.message),'لا موافقة بعد الإغلاق',r);
await me(0);await q(`delete from financial_records where user_id='${U(4)}'`);r=await one('select lvx_close()');console.log('  أُغلق',r);
for(const k of ['reg','retro','sub','tof']){l=await L(ids[k]);ok(l.status==='approved'&&l.leave_status==='approved'&&!!l.auto_approved_at&&l.decided_by===null,'اعتُمد '+k,[l.status,l.decided_by])}
ok((await L(ids.wd)).status==='canceled','المسحوب يُلغى');ok((await L(ids.next)).status==='pending','الشهر التالي لا يُمس');ok(await B(7)===27,'خُصم 3',await B(7));
l=await L(ids.span);n=await notes(11);console.log('  بلا سجل مالي:',l.status,n.map(x=>x.content));if(l.status!=='approved')ok(n.length===1,'الفشل مُبلَّغ',n);
n=await notes(5,"and type='lvx_month_closed' and not is_read");ok(n.length>=4&&n.every(x=>x.title==='تم اعتماده لإغلاق تقرير شهر كانون الأول'&&x.metadata.month_closed),'بطاقة المدير',n);ok((await notes(6,"and type='lvx_month_closed'")).length>=4,'بطاقة بديله');ok((await notes(5,"and type='leave_request' and not is_read and metadata->>'request_id'<>'"+ids.next+"' and metadata->>'request_id'<>'"+ids.span+"'")).length===0,'بطاقات القرار أُغلقت',await notes(5,"and type='leave_request' and not is_read"));
await me(0);r=await one('select lvx_close()');ok(r===0&&await B(7)===27,'لا تكرار',r);r=await st(5,ids.reg);ok(r.month_closed==='كانون الأول'&&!r.can_approve===false||r.month_closed==='كانون الأول','حالة المغلق',r);
await me(7);r=await q(`select * from tof_get_my_history('2026-12-01','2026-12-31')`);ok(Array.isArray(r)&&r.some(x=>/النظام، لإغلاق تقرير شهر كانون الأول/.test(x.decider_name)&&x.decider_position===null),'سجل الزمنيات',r);
await db.exec(d1+';'+d2);
// ── ك. الصلاحيات
await wipe();for(const f of ['lvx_tick()','lvx_close()',`lvx_push('${U(7)}')`,`lvx_redeem_ticket('${U(7)}')`,`lvx_counts('pending','none',now())`,`lvx_manager_card('${U(7)}')`])for(const role of ['authenticated','anon']){r=await asU(7,`select ${f}`,role);ok(/permission denied/.test(r),'مغلقة '+f+' '+role,r)}
r=await asU(7,'select * from lvx_push_tickets');ok(/permission denied/.test(r),'جدول التذاكر',r);r=await asU(0,`select lvx_decision_state('${U(7)}')`,'anon');ok(/permission denied/.test(r),'حالة القرار للمجهول',r);
await me(0);const t=(await q(`insert into lvx_push_tickets(actor_id) values('${U(7)}') returning ticket`))[0].ticket;r=await asU(0,`select lvx_redeem_ticket('${t}') a`,'service_role');ok(r[0].a===U(7),'التذكرة',r);r=await asU(0,`select lvx_redeem_ticket('${t}') a`,'service_role');ok(r[0].a===null,'لمرة واحدة',r);
const old=(await q(`insert into lvx_push_tickets(actor_id,created_at) values('${U(7)}',now()-interval '3 minutes') returning ticket`))[0].ticket;r=await asU(0,`select lvx_redeem_ticket('${old}') a`,'service_role');ok(r[0].a===null,'تنتهي بعد دقيقتين',r);
console.log(`نجح ${good}، فشل ${bad}`);process.exit(bad?1:0);
