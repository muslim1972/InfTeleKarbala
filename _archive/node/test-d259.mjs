// No network. Exercise the actual dispatcher with synthetic recipients and an in-memory sink.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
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
