// No network. Exercise the actual dispatcher with synthetic recipients and an in-memory sink.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as dateFns from 'date-fns';
const modules={};
const sent=[];
const sink={ select(){return this},in(){return this},insert:async rows=>{sent.push(...rows);return {}} };
modules.supabase={supabase:{rpc:()=>({maybeSingle:async()=>({data:{primary_id:'manager',backup_id:'deputy'}})}),from:()=>sink}};
modules.notifications={sendPushNotification:async()=>{}};
modules.temporaryWorkHoursService={};
function load(path) {
  const code=readFileSync('src/features/attendance/'+path+'.ts','utf8');
  const exports={};
  runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
    {exports,require:name=>modules[name.split('/').pop()],window:{},console});
  return modules[path.split('/').pop()]=exports;
}
const windows=load('utils/shiftScheduleUtils').resolveEffectiveDutyWindows();
load('utils/morningDutyPolicy');
const {evaluateRosterAttendance}=load('engines/rosterAttendanceEngine');
load('engines/morningAttendanceNotificationsEngine');
const {processAttendancePunchNotifications:dispatch}=load('services/morningNotificationDispatcher');
const duty={is_morning:true,is_evening:true,is_night:true,is_rest_day:false};
const rest={is_morning:false,is_evening:false,is_night:false,is_rest_day:true};
const punch=time=>({time:'2026-12-23T'+time+':00+03:00',snapshot_url:'test-'+time});
const day=(times,schedule=rest,night=true)=>evaluateRosterAttendance(times.map(punch),'2026-12-23',schedule,{is_night:night});
const res=day(['00:03','08:01']);
assert.equal(res.status,'rest_day');
assert.equal(res.midnightStatus,'verified');
assert.equal(res.slots.check_out,punch('08:01').time);
assert.equal(res.slots.check_out_snapshot_url,'test-08:01');
assert.equal(res.slots.check_in,null);
assert.equal(day(['08:00']).slots.check_out,punch('08:00').time);
assert.equal(day(['00:03']).slots.check_out,null);
assert.equal(day(['08:00'],rest,false).shiftType,'rest');
const full=day(['00:03','07:51','08:01'],duty);
assert.equal(full.status,'present');
assert.equal(full.rawPunches.length,3);
const params={employeeId:'worker',employeeName:'اختبار',recordDate:'2026-12-23',windows,isMorningDuty:true,
  isFollowUpAfterNightShift:true,isFollowedByEveningShift:true,slots:full.slots,isRestDay:false,
  approvedLeaves:[],isCheckInPunch:true,isCheckOutPunch:false};
await dispatch(params);
await dispatch({...params,isMorningDuty:false,isRestDay:true,isCheckOutPunch:true,slots:res.slots});
assert.equal(sent.length,0);
await dispatch({...params,isFollowUpAfterNightShift:false});
assert.equal(sent.filter(x=>x.type==='attendance_early_morning_punch').length,2);
await dispatch({...params,isFollowUpAfterNightShift:false,isRestDay:true});
assert.equal(sent.length,4);
console.log('PASS night continuation + daytime duty, rest checkout with/without midnight, manager and deputy, ordinary early and off-day controls');

// D262: the same evidence and end boundary in the projector, engine and daily board.
modules['date-fns']=dateFns;
const {projectDayPunches,bucketEmployeeRealPunchesByBaghdadDate:bucket}=load('utils/timesheetPunchProjector');
const yesterday=time=>({...punch(time),time:punch(time).time.replace('12-23','12-22')});
function report(today,previous=[yesterday('19:28')],extra={},dw=windows){
  return projectDayPunches({dateStrKey:'2026-12-23',currentDateObj:new Date('2026-12-23T12:00:00+03:00'),
    dayType:'استراحة',shiftInfo:{isRoster:true},prevShiftInfo:{isRoster:true,isNight:true,...extra},
    punchesByDate:bucket([{raw_punches:[...previous,...today.map(punch)]}]),dutyWindows:dw}).audit;
}
const closed=(time,dw=windows)=>evaluateRosterAttendance([punch(time)],'2026-12-23',rest,{is_night:true},[],[],true,dw);
for(const time of ['00:03','00:30','10:01','12:04']){
  assert.equal(closed(time).slots.check_out,null,time);
  assert.ok(!report([time]).handoverValid,time);
}
for(const time of ['08:00','08:01','09:31','10:00']){
  assert.equal(closed(time).slots.check_out,punch(time).time,time);
  assert.ok(report([time]).handoverValid,time);
}
assert.equal(report(['07:59']).handoverEarlyMins,1);
assert.equal(report(['00:03','08:01'],[]).handoverValid,true);
assert.equal(report(['08:01'],[]).prevNightAttendanceProven,false);
assert.equal(report(['08:01'],[{...yesterday('20:15'),is_virtual:true}]).prevNightAttendanceProven,false);
assert.equal(report(['08:01'],[yesterday('08:15')],{isMorning:true}).prevNightAttendanceProven,false);
assert.equal(report(['08:01'],[yesterday('08:15')],{isMorning:true,isEvening:true}).prevNightAttendanceProven,true);
const alt=modules.shiftScheduleUtils.resolveEffectiveDutyWindows({night_end:'07:00'});
assert.ok(report(['09:00'],undefined,{},alt).handoverValid);
assert.equal(closed('09:01',alt).slots.check_out,null);
for(const next of [{...rest,is_rest_day:false,is_evening:true},{...rest,is_rest_day:false,is_night:true}]){
  assert.equal(day(['00:03'],next).slots.check_out,null);
  assert.equal(day(['00:03','08:01'],next).slots.check_out,punch('08:01').time);
  assert.equal(day(['00:03','08:01','19:50'],next).rawPunches.length,3);
}

modules.temporaryWorkHoursService={temporaryWorkHoursService:{getEffectiveWorkHoursForDate:()=>null}};
modules.staticDataCache={getOrFetchStaticCache:(_key,_ttl,run)=>run()};
modules.employeeStatusHelpers={isEmployeeDetached:()=>false};
let holiday=false, movements;
const tables={
  profiles:[{id:'a',work_schedule_id:'r'}],work_schedules:[{id:'r',type:'roster'}],
  work_schedule_days:[{...rest,day_of_week:3,schedule_id:'r'},{...duty,day_of_week:2,schedule_id:'r'}]
};
modules.supabase={supabase:{from(name){
  const data=name==='attendance_records'?movements.shift():name==='official_holidays'&&holiday?[{name:'holiday'}]:tables[name]||[];
  const query=new Proxy({data},{get:(o,k)=>k==='then'?undefined:k==='data'?data:()=>query});
  return query;
}}};
const {fetchDailyAttendanceStats}=load('../../lib/attendanceHelpers');
async function board(times,off=false){
  holiday=off;
  movements=[[{employee_id:'a',raw_punches:times.map(punch),check_out:punch('08:01').time}],
    [{employee_id:'a',raw_punches:[yesterday('19:28')]}],[]];
  return fetchDailyAttendanceStats('2026-12-23','karbala');
}
for(const times of [['08:01'],['00:03','08:01']]){
  const r=await board(times);
  assert.equal(r.onRestCount,1);
  assert.equal(r.totalPresent+r.missingCheckout+r.activeNow,0);
  assert.equal(r.allEmployees[0].prevNightCheckout,punch('08:01').time);
  assert.equal(r.allEmployees[0].liveStatus,'on_rest');
  assert.equal((await board(times,true)).completedDuty,1);
}
assert.equal((await board(['08:01','13:00'])).onRestCount,0);
modules.leaveIntegrationService={};
const {getTimesheetDayStatus,getTimesheetSmartNotes}=load('utils/timesheetStatusHelper');
const row={rec:{_audit:report(['00:03','08:01']),check_in:punch('00:03').time,check_out:punch('08:01').time},
  dayType:'استراحة',shiftInfo:{isRoster:true},currentDateObj:new Date('2026-12-23T12:00:00+03:00'),deficitMins:0};
assert.equal(getTimesheetDayStatus(row).text,'استراحة');
assert.match(getTimesheetSmartNotes(row),/خروج من خفارة سابقة \(08:01\)/);
const bridge=await board(['00:03']);
assert.equal(bridge.allEmployees[0].prevNightCheckout,null);
assert.equal(bridge.completedDuty,0);
console.log('PASS D262 rest, midnight, end of day, real evidence, split shifts, schedule override, holiday and live counts');
