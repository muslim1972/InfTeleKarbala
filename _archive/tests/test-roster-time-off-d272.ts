// تشغيل: npx esbuild _archive/tests/test-roster-time-off-d272.ts --bundle --platform=node --outfile=<temp>.cjs ثم node
import { projectDayPunches, type ProjectedPunch } from '../../src/features/attendance/utils/timesheetPunchProjector';
import { resolveEffectiveDutyWindows } from '../../src/features/attendance/utils/shiftScheduleUtils';
import { evaluateRosterAttendance } from '../../src/features/attendance/engines/rosterAttendanceEngine';
import { computeRosterWindow, rosterBlockObjection, type RosterBlock } from '../../src/features/timeOff/policy/rosterTimeOffPolicy';

let bad = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(want);
  if (!pass) bad++;
  console.log(pass ? 'ok  ' : 'FAIL', name, pass ? '' : `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
};
const dw = resolveEffectiveDutyWindows();
const iso = (d: string, t: string) => new Date(`${d}T${t}:00+03:00`).toISOString();
const punch = (d: string, t: string) => ({ time: iso(d, t), hhmm: t, baghdadMinutes: +t.slice(0, 2) * 60 + +t.slice(3) } as unknown as ProjectedPunch);
const day = (d: string, times: string[], shift: object, leaves: object[] = [], prev?: { d: string; times: string[]; shift: object }, type = 'يوم عمل') =>
  projectDayPunches({
    dateStrKey: d, currentDateObj: new Date(`${d}T12:00:00`), dayType: type, shiftInfo: { isRoster: true, ...shift },
    prevShiftInfo: prev ? { isRoster: true, ...prev.shift } : undefined, dutyWindows: dw, approvedTimeOffs: leaves as never,
    punchesByDate: new Map([[d, times.map(t => punch(d, t))], ...(prev ? [[prev.d, prev.times.map(t => punch(prev.d, t))] as [string, ProjectedPunch[]]] : [])]),
  }).audit;
const tl = (sub: string, a: string, b: string, status = 'approved') => ({ leave_type: 'time_off', status, time_off_subtype: sub, leave_start_time: `${a}:00`, leave_end_time: `${b}:00` });
const M = { isMorning: true, expectedOut: '14:30' };
const D = '2026-12-10';

eq('مناف بلا اعتماد: 31د كما في التقرير', day(D, ['08:21', '13:59'], M).shiftEarlyOutMins, 31);
eq('مناف بعد الاعتماد: صفر', day(D, ['08:21', '13:59'], M, [tl('shift_end', '14:00', '14:30')]).shiftEarlyOutMins, 0);
eq('الطلب المعلق لا يعفي', day(D, ['08:21', '13:59'], M, [tl('shift_end', '14:00', '14:30', 'pending')]).shiftEarlyOutMins, 31);
eq('خرج 13:40 بدل 14:00: 20د فقط', day(D, ['08:21', '13:40'], M, [tl('shift_end', '14:00', '14:30')]).shiftEarlyOutMins, 20);
eq('بداية دوام حتى 10:00 وحضر 10:04', day(D, ['10:04', '14:31'], M, [tl('shift_start', '08:30', '10:00')]).morningLateMins, 0);
eq('وحضر 10:20: 20د', day(D, ['10:20', '14:31'], M, [tl('shift_start', '08:30', '10:00')]).morningLateMins, 20);
const late = day(D, ['10:40', '14:31'], M, [tl('shift_start', '08:30', '10:30')]);
eq('زمنية ساعتين وحضر 10:40: متأخر لا غائب', [late.morningAbsent, late.morningLateMins], [false, 10]);
eq('بلا زمنية لا سماحية', day(D, ['08:33', '14:31'], M).morningLateMins, 3);
const N = { d: '2026-12-10', times: ['14:20', '23:50'], shift: { isEvening: true, isNight: true } };
eq('خفير خرج 06:00 بزمنية معتمدة', day('2026-12-11', ['06:00'], {}, [tl('shift_end', '06:00', '08:00')], N, 'استراحة').handoverEarlyMins, 0);
eq('خفير خرج 06:00 بلا زمنية', day('2026-12-11', ['06:00'], {}, [], N, 'استراحة').handoverEarlyMins, 120);

const sched = { is_morning: true, is_evening: false, is_night: false, is_rest_day: false };
const live = (times: string[], leaves: object[] = []) => evaluateRosterAttendance(times.map(t => ({ time: iso(D, t) })), D, sched, { is_night: false }, [], leaves as never, false, dw);
eq('المحرك الحي: 13:59 المرخّصة انصراف نهائي', live(['08:21', '13:59'], [tl('shift_end', '14:00', '14:30')]).slots.check_out, iso(D, '13:59'));
eq('المحرك الحي: بلا زمنية تبقى إثباتاً', live(['08:21', '13:59']).slots.check_out, null);
eq('المحرك الحي: التأخر بعد الزمنية لا يسقط', live(['11:00'], [tl('shift_start', '08:30', '10:00')]).status, 'late');

const block = (s: string, e: string, end = true): RosterBlock => ({ block_key: 'k', label: '', start_at: `${s}:00`, end_at: `${e}:00`, can_start: true, can_end: end, scheduled: true });
eq('نافذة الخفر', computeRosterWindow(block('2026-12-24T14:30', '2026-12-25T08:00'), 'shift_end', '06:00'), { date: '2026-12-25', start: '06:00', end: '08:00', minutes: 120 });
eq('نافذة البداية', computeRosterWindow(block('2026-12-24T08:30', '2026-12-24T14:30'), 'shift_start', '10:31')?.minutes, 121);
eq('رسالة المتصل', rosterBlockObjection(block('2026-12-24T20:00', '2026-12-25T14:30', false), 'shift_end')?.startsWith('أنت لست في نهاية'), true);
console.log(bad ? `${bad} FAILED` : 'ALL_PASSED');
process.exit(bad ? 1 : 0);
