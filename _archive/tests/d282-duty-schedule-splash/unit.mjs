// قواعد العرض + محاكاة اختيار Chrome للأيقونات. node unit.mjs
import * as esbuild from 'esbuild'; import fs from 'fs'; import path from 'path';
const here=import.meta.dirname,root=path.resolve(here,'../../..'); let good=0,bad=0; const eq=(a,b,m)=>{if(JSON.stringify(a)===JSON.stringify(b))good++;else{bad++;console.log('✗',m,JSON.stringify(a),JSON.stringify(b))}};
const js=(await esbuild.build({entryPoints:[path.join(root,'src/features/attendance/services/dutyScheduleService.ts')],bundle:true,write:false,format:'esm',platform:'node',logLevel:'error',plugins:[{name:'m',setup(b){b.onResolve({filter:/lib\/supabase$/},()=>({path:'s',namespace:'x'}));b.onLoad({filter:/.*/,namespace:'x'},()=>({contents:'export const supabase={}'}))}}]})).outputFiles[0].text;
const S=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
eq([['roster','x'],['fixed','صباحي مناوب'],['fixed','الخفر'],['fixed','الصباحي الافتراضي'],['special','دوام خاص - فلان']].map(([type,name])=>S.isRosterSchedule({type,name})),[true,true,true,false,false],'قاعدة المناوب');eq(S.isRosterSchedule(null),false,'بلا جدول');
const day=(d,m,e,n,s,x)=>({day_of_week:d,is_rest_day:!(m||e||n),is_morning:m,is_evening:e,is_night:n,start_time:s??null,end_time:x??null});
const sch=(from,until)=>({name:'مناوب',type:'roster',valid_from:from,valid_until:until,days:[day(0,true,false,false,'08:30:00','14:30:00'),day(1,false,false,false),day(2,false,true,true,'14:30:00','08:00:00'),day(3,true,true,true,'08:30:00','08:00:00'),day(5,false,false,true,'20:00:00','08:00:00')]});
let v=S.buildDutyScheduleView(sch('2026-12-20','2027-01-16'),'2026-12-25');
eq([v.state,v.days[0].date,v.days[6].date,v.days.filter(d=>d.isToday).map(d=>d.dayOfWeek)],['active','2026-12-20','2026-12-26',[5]],'الأسبوع الحالي واليوم الجمعة');
eq(v.days.map(d=>d.shifts.join('+')),['morning','','evening+night','morning+evening+night','','night',''],'الشفتات');
eq(v.days.map(d=>d.time&&d.time.start+'-'+d.time.end),['08:30-14:30',null,'14:30-08:00','08:30-08:00',null,'20:00-08:00',null],'الأوقات');
v=S.buildDutyScheduleView(sch('2026-12-27','2027-01-02'),'2026-12-25');eq([v.state,v.days[0].date,v.days.some(d=>d.isToday)],['upcoming','2026-12-27',false],'جدول لم يبدأ');
v=S.buildDutyScheduleView(sch('2026-12-06','2026-12-12'),'2026-12-25');eq([v.state,v.days[0].date,v.days[6].date],['expired','2026-12-06','2026-12-12'],'جدول منتهٍ');
eq([S.buildDutyScheduleView(sch('2026-12-20','2026-12-26'),'2026-12-20').state,S.buildDutyScheduleView(sch('2026-12-20','2026-12-26'),'2026-12-26').state],['active','active'],'حدّا السريان');
eq(S.buildDutyScheduleView(sch('2026-12-27','2027-01-30'),'2027-01-01').days.map(d=>d.date).at(-1),'2027-01-02','عبور السنة');
v=S.buildDutyScheduleView(sch('2026-12-20','2026-12-26'),'2026-12-25',[{start_date:'2026-12-22',end_date:'2026-12-22',morning_start:'09:00',morning_end:'14:00',evening_start:'14:00',evening_end:'19:00',night_start:'19:00',night_end:'09:00'}]);
eq([v.days[0].time.start,v.days[2].time,v.days[5].time.start],['08:30',{start:'14:00',end:'09:00'},'20:00'],'الأمر المؤقت ليومه وحده');
// أيقونات التطبيق: فحصها في d283-instant-splash
console.log(`unit: ${good} نجح، ${bad} فشل`);process.exit(bad?1:0);
