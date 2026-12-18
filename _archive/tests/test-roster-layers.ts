import assert from 'node:assert/strict';
import {
  evaluateRosterAttendance,
  resolveRosterShiftType,
  createBaghdadIso,
} from '../../src/features/attendance/engines/rosterAttendanceEngine';
import {
  projectDayPunches,
  buildProjectedRecord,
  type ProjectedPunch,
} from '../../src/features/attendance/utils/timesheetPunchProjector';
import {
  getTimesheetDayStatus,
  getTimesheetSmartNotes,
} from '../../src/features/attendance/utils/timesheetStatusHelper';
import {
  computeWorkedMinutes,
  computeDeficitMinutes,
} from '../../src/features/attendance/utils/attendanceCalc';
import { resolveEffectiveDutyWindows } from '../../src/features/attendance/utils/shiftScheduleUtils';

const dw = resolveEffectiveDutyWindows();

function mkPunch(dateStr: string, hh: number, mm: number): ProjectedPunch {
  const iso = createBaghdadIso(dateStr, hh, mm, 0);
  return {
    time: iso,
    baghdadDate: dateStr,
    baghdadMinutes: hh * 60 + mm,
    hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`✓ PASS: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`✗ FAIL: ${name}`);
    console.error(err?.message || err);
    process.exitCode = 1;
  }
}

// ─── الطبقة 0: الموظف الصباحي الثابت (لا يتأثر إطلاقاً) ───
test('Layer 0 — الصباحي الثابت (08:15 → 14:35) يبقى سليماً 100%', () => {
  const dateStr = '2026-12-16';
  const punches = new Map<string, ProjectedPunch[]>([
    [dateStr, [mkPunch(dateStr, 8, 15), mkPunch(dateStr, 14, 35)]],
  ]);
  const shiftInfo = {
    isRoster: false,
    expectedIn: '08:00',
    expectedOut: '15:00',
    earlyLeaveEnd: '14:30',
    graceMinutes: 30,
    label: 'دوام صباحي',
  };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  const rec = buildProjectedRecord({}, proj, dateStr);
  const netMins = computeWorkedMinutes(rec, undefined, '15:00', 'morning');
  const defMins = computeDeficitMinutes(rec, '08:00', '15:00', 30, '14:30');
  const st = getTimesheetDayStatus({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    deficitMins: defMins,
  });
  assert.equal(netMins, 380);
  assert.equal(defMins, 0);
  assert.equal(st.text, 'دوام مكتمل');
});

// ─── الطبقة 1: خفر الأمس + استراحة اليوم ───
test('Layer 1 — خفر الأمس + استراحة اليوم (بصمة خروج 08:03 فقط)', () => {
  const prevDate = '2026-12-18';
  const dateStr = '2026-12-19';
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 20, 0), mkPunch(prevDate, 23, 56)]],
    [dateStr, [mkPunch(dateStr, 8, 3)]],
  ]);
  const prevShift = { isRoster: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: false, isEvening: false, isNight: false, expectedIn: '08:00', expectedOut: '08:00', label: 'استراحة' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    dayType: 'استراحة',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  const rec = buildProjectedRecord({}, proj, dateStr);
  const st = getTimesheetDayStatus({
    rec,
    dayType: 'استراحة',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    deficitMins: 0,
  });
  const notes = getTimesheetSmartNotes({
    rec,
    dayType: 'استراحة',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    netMins: 0,
    deficitMins: 0,
    overtimeMins: 0,
  });
  assert.equal(proj.checkInIso, null);
  assert.ok(proj.checkOutIso);
  assert.equal(proj.audit.handoverValid, true);
  assert.equal(st.text, 'استراحة');
  assert.equal(notes, '--');
});

// ─── الطبقة 2: خفر الأمس + صباحي متصل اليوم (حالة م. مسلم) ───
test('Layer 2 — خفر الأمس + صباحي متصل اليوم (لا يحتاج بصمة 08:00 وينتظر 14:30)', () => {
  const stType = resolveRosterShiftType(
    { is_morning: true, is_evening: false, is_night: false, is_rest_day: false },
    { is_night: true }
  );
  assert.equal(stType, 'connected_night_morning');

  const prevDate = '2026-12-17';
  const dateStr = '2026-12-18'; // اليوم الحالي في بيئة الاختبار أو يوم ماضٍ — نفحص خروج 14:35
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 20, 0), mkPunch(prevDate, 23, 55)]],
    [dateStr, [mkPunch(dateStr, 14, 35)]],
  ]);
  const prevShift = { isRoster: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: true, isEvening: false, isNight: false, expectedIn: '08:30', expectedOut: '14:30', label: 'صباحي' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T15:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  assert.equal(proj.audit.morningAbsent, false);
  assert.equal(proj.audit.morningLateMins, 0);
  assert.equal(proj.audit.shiftEarlyOutMins, 0);
});

// ─── الطبقة 3أ: خفر الأمس + خفر اليوم (حالة مصطفى أثناء النهار بعد خروج 08:03 وقبل 20:00) ───
test('Layer 3A — خفر الأمس + خفر اليوم (محرك rosterAttendanceEngine: 08:03 = خروج خفر الأمس)', () => {
  const dateStr = '2026-12-18';
  const stType = resolveRosterShiftType(
    { is_morning: false, is_evening: false, is_night: true, is_rest_day: false },
    { is_night: true }
  );
  assert.equal(stType, 'connected_night_night');

  const res = evaluateRosterAttendance(
    [{ time: createBaghdadIso(dateStr, 8, 3, 0) }],
    dateStr,
    { is_morning: false, is_evening: false, is_night: true, is_rest_day: false },
    { is_night: true },
    [],
    [],
    false,
    dw
  );
  assert.equal(res.shiftType, 'connected_night_night');
  assert.equal(res.slots.check_in, null);
  assert.ok(res.slots.check_out);
  assert.equal(res.status, 'present');
  assert.ok(res.notes.includes('أنهى خفر الأمس'));
});

// ─── الطبقة 3ب: خفر الأمس + خفر اليوم في التقرير الشهري (أثناء اليوم قبل 22:00 بدون بصمة خفر) ───
test('Layer 3B — خفر الأمس + خفر اليوم في التقرير الشهري (يوم مستقبلي/اليوم قبل 22:00: ليس قيد الدوام!)', () => {
  const prevDate = '2026-12-24';
  const dateStr = '2026-12-25'; // تاريخ لاحق لعدم اعتباره isPastDay
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 13, 58), mkPunch(prevDate, 20, 4), mkPunch(prevDate, 23, 56)]],
    [dateStr, [mkPunch(dateStr, 8, 3)]],
  ]);
  const prevShift = { isRoster: true, isEvening: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: false, isEvening: false, isNight: true, expectedIn: '20:00', expectedOut: '08:00', label: 'خفر' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T17:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  const rec = buildProjectedRecord({}, proj, dateStr);
  const netMins = computeWorkedMinutes(rec, undefined, '08:00', 'shift');
  const st = getTimesheetDayStatus({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T17:00:00+03:00`),
    shiftInfo,
    deficitMins: 0,
  });
  const notes = getTimesheetSmartNotes({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T17:00:00+03:00`),
    shiftInfo,
    netMins,
    deficitMins: 0,
    overtimeMins: 0,
  });

  assert.equal(proj.checkInIso, null, '08:03 يجب ألا توضع في خانة الدخول');
  assert.ok(proj.checkOutIso, '08:03 يجب أن توضع في خانة الخروج');
  assert.equal(proj.audit.awaitingTodayShift, true);
  assert.equal(netMins, 483, 'صافي الساعات = 08:03 (483د) فقط ولا يتراكم طوال النهار');
  assert.equal(st.text, 'أنهى خفر الأمس', 'يجب ألا تكون الحالة قيد الدوام');
  assert.ok(notes.includes('أنهى خفر الأمس') && notes.includes('20:00'));
});

// ─── الطبقة 3ج: خفر الأمس + خفر اليوم (يوم ماضٍ: بصم 08:03 فقط وغاب عن خفر الجمعة) ───
test('Layer 3C — خفر الأمس + خفر اليوم (يوم ماضٍ بلا بصمة خفر: غائب عن الخفر مع إثبات إنهاء خفر الأمس)', () => {
  const prevDate = '2026-12-10';
  const dateStr = '2026-12-11';
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 13, 58), mkPunch(prevDate, 20, 4), mkPunch(prevDate, 23, 56)]],
    [dateStr, [mkPunch(dateStr, 8, 3)]],
  ]);
  const prevShift = { isRoster: true, isEvening: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: false, isEvening: false, isNight: true, expectedIn: '20:00', expectedOut: '08:00', label: 'خفر' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  const rec = buildProjectedRecord({}, proj, dateStr);
  const netMins = computeWorkedMinutes(rec, undefined, '08:00', 'shift');
  const st = getTimesheetDayStatus({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    deficitMins: 0,
  });
  const notes = getTimesheetSmartNotes({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    netMins,
    deficitMins: 0,
    overtimeMins: 0,
  });

  assert.equal(proj.checkInIso, null);
  assert.ok(proj.checkOutIso);
  assert.equal(proj.audit.allScheduledShiftsAbsent, true);
  assert.equal(netMins, 483);
  assert.equal(st.text, 'غائب');
  assert.ok(notes.includes('أنهى خفر الأمس') && notes.includes('غياب عن شفت الخفر'));
});

// ─── الطبقة 3د: خفر الأمس + خفر اليوم (حضر خفر الجمعة 20:00 + جسر 00:15 السبت) ───
test('Layer 3D — خفر الأمس + خفر اليوم + جسر منتصف الليل في اليوم التالي (00:15)', () => {
  const prevDate = '2026-12-10';
  const dateStr = '2026-12-11';
  const nextDate = '2026-12-12';
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 20, 0), mkPunch(prevDate, 23, 55)]],
    [dateStr, [mkPunch(dateStr, 8, 3), mkPunch(dateStr, 20, 0)]],
    [nextDate, [mkPunch(nextDate, 0, 15), mkPunch(nextDate, 8, 2)]],
  ]);
  const prevShift = { isRoster: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: false, isEvening: false, isNight: true, expectedIn: '20:00', expectedOut: '08:00', label: 'خفر' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  assert.equal(proj.midnightVerified, true);
  assert.equal(proj.midnightVerifiedOnNextDay, true);
  assert.equal(proj.isMidnightVirtual, false);
  assert.equal(proj.audit.effectiveWorkedMins, 483 + 240); // 8:03 + 4:00 (20:00→24:00)
});

// ─── الطبقة 4: خروج مبكر من خفر الأمس (07:45 بدل 08:00) في يوم خفر ───
test('Layer 4 — خروج مبكر من خفر الأمس (07:45) يُحسب نقصاً 15 دقيقة حتى بدون check_in', () => {
  const prevDate = '2026-12-24';
  const dateStr = '2026-12-25';
  const punches = new Map<string, ProjectedPunch[]>([
    [prevDate, [mkPunch(prevDate, 20, 0), mkPunch(prevDate, 23, 55)]],
    [dateStr, [mkPunch(dateStr, 7, 45)]],
  ]);
  const prevShift = { isRoster: true, isNight: true };
  const shiftInfo = { isRoster: true, isMorning: false, isEvening: false, isNight: true, expectedIn: '20:00', expectedOut: '08:00', label: 'خفر' };
  const proj = projectDayPunches({
    dateStrKey: dateStr,
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    dayType: 'يوم عمل',
    shiftInfo,
    prevShiftInfo: prevShift,
    punchesByDate: punches,
    dutyWindows: dw,
  });
  const rec = buildProjectedRecord({}, proj, dateStr);
  const defMins = computeDeficitMinutes(rec, '20:00', '08:00', 0);
  const st = getTimesheetDayStatus({
    rec,
    dayType: 'يوم عمل',
    currentDateObj: new Date(`${dateStr}T12:00:00+03:00`),
    shiftInfo,
    deficitMins: defMins,
  });
  assert.equal(proj.audit.handoverEarlyMins, 15);
  assert.equal(defMins, 15);
  assert.equal(st.text, 'خروج مبكر (خفر)');
});

console.log(`\n=== إجمالي الاختبارات الناجحة: ${passed}/8 ===`);
