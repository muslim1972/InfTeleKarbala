import fs from 'fs';
import {
  bucketEmployeeRealPunchesByBaghdadDate,
  projectDayPunches,
  buildProjectedRecord,
  buildBaghdadIso,
  getBaghdadDateParts,
} from '../../src/features/attendance/utils/timesheetPunchProjector';
import {
  getTimesheetDayStatus,
  getTimesheetSmartNotes,
} from '../../src/features/attendance/utils/timesheetStatusHelper';
import {
  computeWorkedMinutes,
  computeDeficitMinutes,
  formatDurationDot,
} from '../../src/features/attendance/utils/attendanceCalc';

function mkShift(opts: { isMorning?: boolean; isEvening?: boolean; isNight?: boolean; isRest?: boolean }) {
  const isMorning = Boolean(opts.isMorning);
  const isEvening = Boolean(opts.isEvening);
  const isNight = Boolean(opts.isNight);
  const hasShifts = isMorning || isEvening || isNight;
  const isRest = opts.isRest ?? !hasShifts;
  let expectedIn = '08:00';
  let expectedOut = '14:30';
  let label = 'استراحة';
  if (isMorning && isEvening && isNight) { expectedIn = '08:00'; expectedOut = '08:00'; label = 'صباحي + مسائي + خفر (24س)'; }
  else if (isMorning && isNight) { expectedIn = '08:00'; expectedOut = '08:00'; label = 'صباحي + خفر'; }
  else if (isMorning && isEvening) { expectedIn = '08:00'; expectedOut = '20:00'; label = 'صباحي + مسائي'; }
  else if (isEvening && isNight) { expectedIn = '14:00'; expectedOut = '08:00'; label = 'مسائي + خفر'; }
  else if (isMorning) { expectedIn = '08:00'; expectedOut = '14:30'; label = 'صباحي'; }
  else if (isEvening) { expectedIn = '14:00'; expectedOut = '20:00'; label = 'مسائي'; }
  else if (isNight) { expectedIn = '20:00'; expectedOut = '08:00'; label = 'خفر'; }
  return {
    isRoster: true,
    isRest,
    isMorning,
    isEvening,
    isNight,
    hasShifts,
    label,
    expectedIn,
    expectedOut,
    earlyLeaveEnd: expectedOut,
    graceMinutes: 0,
    hasExemption: false,
  };
}

function hhmmOf(iso: string | null) {
  if (!iso) return '--:--';
  return getBaghdadDateParts(iso)?.hhmm || '--:--';
}

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error('❌ FAIL:', msg);
    process.exitCode = 1;
  } else {
    console.log('✅ PASS:', msg);
  }
}

function runDay(
  dateStrKey: string,
  shiftInfo: ReturnType<typeof mkShift>,
  prevShiftInfo: ReturnType<typeof mkShift>,
  punchesByDay: Record<string, string[]>
) {
  const recs: any[] = [];
  for (const [d, times] of Object.entries(punchesByDay)) {
    if (times.length === 0) continue;
    recs.push({
      check_in: buildBaghdadIso(d, times[0]),
      raw_punches: times.map((t) => ({ time: buildBaghdadIso(d, t) })),
    });
  }
  const punchesByDate = bucketEmployeeRealPunchesByBaghdadDate(recs);
  const dayType = shiftInfo.hasShifts ? 'يوم عمل' : 'استراحة';
  const currentDateObj = new Date(`${dateStrKey}T12:00:00+03:00`);
  const projection = projectDayPunches({
    dateStrKey,
    currentDateObj,
    dayType,
    shiftInfo,
    prevShiftInfo,
    punchesByDate,
  });
  const rec = buildProjectedRecord(undefined, projection, dateStrKey);
  const netMins = computeWorkedMinutes(rec, undefined, shiftInfo.expectedOut, 'shift');
  const deficitMins = dayType === 'استراحة' ? (projection.audit.handoverEarlyMins || 0) : computeDeficitMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, 0, shiftInfo.earlyLeaveEnd);
  const status = getTimesheetDayStatus({ rec, dayType, currentDateObj, shiftInfo, deficitMins });
  const notes = getTimesheetSmartNotes({ rec, dayType, currentDateObj, shiftInfo, netMins, deficitMins, overtimeMins: 0 });
  return { projection, rec, netMins, deficitMins, status, notes };
}

console.log('=== PART 1: DETERMINISTIC UNIT ASSERTIONS ===');

// Case 1: تجريبي 1 — الخميس 2026-12-03 (صباحي + خفر، بدون بصمات)
const c1 = runDay('2026-12-03', mkShift({ isMorning: true, isNight: true }), mkShift({ isEvening: true }), {});
assert(c1.projection.audit.morningAbsent && c1.projection.audit.nightAbsent && c1.projection.audit.allScheduledShiftsAbsent, 'Case 1a: Thu 3/12 both morning+night absent');
assert(c1.notes.includes('غياب عن شفتي الصباحي والخفر'), `Case 1b: Thu 3/12 notes="${c1.notes}"`);

// Case 2: تجريبي 1 — الجمعة 2026-12-04 (مسائي، بعد خفر الخميس الغائب، بصمات حقيقية: 06:08 و 13:30)
const c2 = runDay(
  '2026-12-04',
  mkShift({ isEvening: true }),
  mkShift({ isMorning: true, isNight: true }),
  { '2026-12-04': ['06:08', '13:30'] }
);
assert(!c2.projection.audit.prevNightAttendanceProven, 'Case 2a: Fri 4/12 prevNightAttendanceProven=false');
assert(c2.projection.audit.handoverEarlyMins === 0, `Case 2b: Fri 4/12 NO handoverEarlyMins (got ${c2.projection.audit.handoverEarlyMins})`);
assert(c2.projection.audit.unscheduledMorningPunch === true, 'Case 2c: Fri 4/12 06:08 flagged unscheduledMorningPunch');
assert(c2.projection.audit.shiftEarlyOutMins === 0, `Case 2d: Fri 4/12 NO shiftEarlyOutMins (got ${c2.projection.audit.shiftEarlyOutMins})`);
assert(hhmmOf(c2.rec.check_in) === '06:08' && hhmmOf(c2.rec.time_leave_out) === '13:30' && hhmmOf(c2.rec.check_out) === '20:00' && c2.rec.check_out_is_virtual === true,
  `Case 2e: Fri 4/12 slots in=${hhmmOf(c2.rec.check_in)} p1=${hhmmOf(c2.rec.time_leave_out)} out=${hhmmOf(c2.rec.check_out)} virt=${c2.rec.check_out_is_virtual}`);
assert(c2.deficitMins === 0, `Case 2f: Fri 4/12 deficit=0 (got ${c2.deficitMins})`);
assert(c2.netMins === 390, `Case 2g: Fri 4/12 netMins=390 [6.30 from 13:30..20:00] (got ${c2.netMins})`);
assert(!c2.notes.includes('خروج مبكر'), `Case 2h: Fri 4/12 NO false early leave in notes="${c2.notes}"`);
assert(c2.notes.includes('حضور شفت صباحي بلا تكليف') && c2.notes.includes('بصمة افتراضية لعدم وجود بصمة خروج'), `Case 2i: Fri 4/12 notes exact="${c2.notes}"`);

// Case 3: تجريبي 1 افتراضي — الجمعة 2026-12-04 (مسائي، بصمة وحيدة 06:08 فقط، بلا 13:30!)
const c3 = runDay(
  '2026-12-04',
  mkShift({ isEvening: true }),
  mkShift({ isMorning: true, isNight: true }),
  { '2026-12-04': ['06:08'] }
);
assert(c3.projection.audit.allScheduledShiftsAbsent === true, 'Case 3a: Only 06:08 on evening shift -> absent');
assert(c3.rec.check_out === null && !c3.rec.check_out_is_virtual, `Case 3b: NO virtual checkout injected (out=${hhmmOf(c3.rec.check_out)})`);
assert(c3.netMins === 0 && c3.deficitMins === 0, `Case 3c: net=0, deficit=0 (got ${c3.netMins}/${c3.deficitMins})`);
assert(c3.status.text === 'غائب', `Case 3d: status="غائب" (got "${c3.status.text}")`);

// Case 4: صباحي + خفر (حضر الصباحي 08:00 فقط وغاب عن الخفر) -> اليوم التالي لا يطالب بإغلاق خفر!
const c4 = runDay(
  '2026-12-04',
  mkShift({ isEvening: true }),
  mkShift({ isMorning: true, isNight: true }),
  { '2026-12-03': ['08:00', '14:30'], '2026-12-04': ['06:08', '14:00', '20:00'] }
);
assert(!c4.projection.audit.prevNightAttendanceProven, 'Case 4a: morning-only on (morning+night) does NOT prove night attendance');
assert(c4.projection.audit.handoverEarlyMins === 0, 'Case 4b: 06:08 not penalized as night handover early leave');

// Case 5: مسائي + خفر (حضر المسائي 14:00) -> اليوم التالي استراحة وبصم 08:27 -> استراحة وملاحظات "--"
const c5 = runDay(
  '2026-12-05',
  mkShift({ isRest: true }),
  mkShift({ isEvening: true, isNight: true }),
  { '2026-12-04': ['14:00'], '2026-12-05': ['08:27'] }
);
assert(c5.projection.audit.prevNightAttendanceProven === true, 'Case 5a: evening attendance proves night on evening+night');
assert(c5.projection.audit.handoverValid === true, 'Case 5b: 08:27 is valid handover');
assert(c5.status.text === 'استراحة' && c5.notes === '--', `Case 5c: status="${c5.status.text}", notes="${c5.notes}"`);

// Case 6: استراحة مسبوقة بخفر غائب + بصمة 06:08 -> استراحة متكاملة توثيقية بلا خروج مبكر وبلا افتراضية
const c6 = runDay(
  '2026-12-05',
  mkShift({ isRest: true }),
  mkShift({ isNight: true }),
  { '2026-12-05': ['06:08'] }
);
assert(c6.projection.audit.isCompleteRestDay === true && c6.projection.audit.handoverEarlyMins === 0, 'Case 6a: rest after absent night ignores handover');
assert(c6.status.text === 'دوام في استراحة' && c6.notes === 'دوام في يوم استراحة', `Case 6b: status="${c6.status.text}", notes="${c6.notes}"`);

// Case 7: مسائي بعد خفر أمس ثابت: سلّم 08:05، دخل مسائي 14:05، نسي الخروج -> 08:05 | 14:05 | 20:00 افتراضية، نقص 5 د فقط!
const c7 = runDay(
  '2026-12-04',
  mkShift({ isEvening: true }),
  mkShift({ isNight: true }),
  { '2026-12-03': ['20:00'], '2026-12-04': ['08:05', '14:05'] }
);
assert(c7.projection.audit.handoverValid && c7.projection.audit.eveningLateMins === 5, 'Case 7a: handover valid + 5m late');
assert(hhmmOf(c7.rec.check_out) === '20:00' && c7.rec.check_out_is_virtual === true, `Case 7b: virtual 20:00 injected`);
assert(c7.deficitMins === 5 && c7.netMins === 355, `Case 7c: deficit=5, net=355 (got ${c7.deficitMins}/${c7.netMins})`);

// Case 8: مسائي حضر 14:05 وخرج مبكراً فعلاً 18:30 -> نقص = 5 + 90 = 95 دقيقة!
const c8 = runDay(
  '2026-12-04',
  mkShift({ isEvening: true }),
  mkShift({ isRest: true }),
  { '2026-12-04': ['14:05', '18:30'] }
);
assert(c8.projection.audit.eveningLateMins === 5 && c8.projection.audit.shiftEarlyOutMins === 90, 'Case 8a: late=5 + early=90');
assert(c8.deficitMins === 95, `Case 8b: total deficit=95 (got ${c8.deficitMins})`);
assert(c8.notes.includes('تأخير في الشفت المسائي (5 دقائق)') && c8.notes.includes('خروج مبكر (ساعة و 30 دقيقة)'), `Case 8c: notes="${c8.notes}"`);

// Case 9: صباحي + خفر، حضر الصباحي 08:00 بلا خروج وغاب عن الخفر -> افتراضية 14:30 للصباحي (وليس 08:00!) + غياب عن شفت الخفر
const c9 = runDay(
  '2026-12-03',
  mkShift({ isMorning: true, isNight: true }),
  mkShift({ isRest: true }),
  { '2026-12-03': ['08:00'] }
);
assert(c9.projection.audit.nightAbsent && !c9.projection.audit.morningAbsent, 'Case 9a: morning present + night absent');
assert(hhmmOf(c9.rec.check_out) === '14:30' && c9.rec.check_out_is_virtual === true, `Case 9b: virtual checkout 14:30 not 08:00 (got ${hhmmOf(c9.rec.check_out)})`);
assert(c9.notes.includes('غياب عن شفت الخفر') && c9.notes.includes('بصمة افتراضية لعدم وجود بصمة خروج'), `Case 9c: notes="${c9.notes}"`);

// PART 2: Live DB dump audit if file passed as argv[2]
const livePath = process.argv[2];
if (livePath && fs.existsSync(livePath)) {
  console.log('\n=== PART 2: LIVE DEC 2026 ROSTER EMPLOYEES AUDIT ===');
  const dump = JSON.parse(fs.readFileSync(livePath, 'utf8').replace(/^\uFEFF/, ''));
  const byEmp = new Map<string, any>();
  for (const emp of dump.employees) {
    byEmp.set(emp.id, { emp, days: new Map<number, any>(), records: [] });
  }
  for (const d of dump.schedule_days) {
    for (const entry of byEmp.values()) {
      if (entry.emp.work_schedule_id === d.schedule_id) {
        entry.days.set(d.day_of_week, d);
      }
    }
  }
  for (const r of dump.records) {
    const entry = byEmp.get(r.employee_id);
    if (entry) entry.records.push(r);
  }

  let totalAuditedDays = 0;
  let suspectDays = 0;
  for (const entry of byEmp.values()) {
    if (entry.records.length === 0) continue;
    const punchesByDate = bucketEmployeeRealPunchesByBaghdadDate(entry.records);
    console.log(`\n👤 ${entry.emp.full_name} (records=${entry.records.length})`);
    for (let day = 1; day <= 6; day++) {
      const dateStrKey = `2026-12-${String(day).padStart(2, '0')}`;
      const currentDateObj = new Date(`${dateStrKey}T12:00:00+03:00`);
      const prevDateObj = new Date(currentDateObj.getTime() - 86400_000);
      const dSched = entry.days.get(currentDateObj.getUTCDay());
      const pSched = entry.days.get(prevDateObj.getUTCDay());
      const shiftInfo = mkShift({
        isMorning: dSched?.is_morning,
        isEvening: dSched?.is_evening,
        isNight: dSched?.is_night,
        isRest: dSched?.is_rest_day,
      });
      const prevShiftInfo = mkShift({
        isMorning: pSched?.is_morning,
        isEvening: pSched?.is_evening,
        isNight: pSched?.is_night,
        isRest: pSched?.is_rest_day,
      });
      const dayType = shiftInfo.hasShifts ? 'يوم عمل' : 'استراحة';
      const projection = projectDayPunches({
        dateStrKey,
        currentDateObj,
        dayType,
        shiftInfo,
        prevShiftInfo,
        punchesByDate,
      });
      if (projection.totalRealPunchCount === 0 && !projection.audit.isVirtualHandoverOut) continue;
      totalAuditedDays++;
      const rec = buildProjectedRecord(undefined, projection, dateStrKey);
      const netMins = computeWorkedMinutes(rec, undefined, shiftInfo.expectedOut, 'shift');
      const deficitMins = dayType === 'استراحة' ? (projection.audit.handoverEarlyMins || 0) : computeDeficitMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, 0, shiftInfo.earlyLeaveEnd);
      const status = getTimesheetDayStatus({ rec, dayType, currentDateObj, shiftInfo, deficitMins });
      const notes = getTimesheetSmartNotes({ rec, dayType, currentDateObj, shiftInfo, netMins, deficitMins, overtimeMins: 0 });
      const realList = projection.realPunches.map((p) => p.hhmm).join(',');
      // Sanity check: never early-leave on virtual checkout, never handoverEarly without prevNightAttendanceProven
      if (projection.audit.handoverEarlyMins > 0 && !projection.audit.prevNightAttendanceProven) {
        console.error('  🚨 SUSPECT handoverEarly without prevNightAttendanceProven!');
        suspectDays++;
      }
      if (rec.check_out_is_virtual && notes.includes('خروج مبكر (')) {
        console.error('  🚨 SUSPECT early leave on virtual checkout!');
        suspectDays++;
      }
      console.log(
        `  ${dateStrKey} [${shiftInfo.label}] real=[${realList}] -> in=${hhmmOf(rec.check_in)} p1=${hhmmOf(rec.time_leave_out)} out=${hhmmOf(rec.check_out)}${rec.check_out_is_virtual ? '(V)' : ''} | net=${formatDurationDot(netMins)} def=${formatDurationDot(deficitMins)} | ${status.text} | ${notes}`
      );
    }
  }
  console.log(`\nLive audit summary: ${totalAuditedDays} active roster employee-days checked, ${suspectDays} invariant violations.`);
  assert(suspectDays === 0, 'Zero invariant violations across all live Dec 2026 roster records');
}
