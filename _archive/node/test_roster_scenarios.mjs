import { buildSync } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const outFile = path.join(process.env.TEMP || '/tmp', 'roster_engine_bundle.cjs');
buildSync({
  entryPoints: ['src/features/attendance/engines/rosterAttendanceEngine.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: outFile
});

const engine = await import('file://' + outFile.replace(/\\/g, '/'));
const { evaluateRosterAttendance, createBaghdadIso } = engine;

// 1. صباحي مناوب: 08:00 حضور + 14:30 خروج
const r1 = evaluateRosterAttendance(
  [
    { time: createBaghdadIso('2026-12-03', 8, 0) },
    { time: createBaghdadIso('2026-12-03', 14, 30) }
  ],
  '2026-12-03',
  { is_morning: true, is_evening: false, is_night: false, is_rest_day: false }
);
assert.equal(r1.status, 'present');
assert.ok(r1.slots.check_in);
assert.ok(r1.slots.check_out);

// 2. مسائي مناوب: 14:01 تأخير (بدون سماحية)
const r2 = evaluateRosterAttendance(
  [{ time: createBaghdadIso('2026-12-03', 14, 1) }],
  '2026-12-03',
  { is_morning: false, is_evening: true, is_night: false, is_rest_day: false }
);
assert.equal(r2.status, 'late');
assert.ok(r2.notes.includes('1 دقيقة'));

// 3. مسائي + خفر (اليوم الأول 2026-12-03) مع 7 بصمات: 14:07 + 17:16 + 21:48 + 22:10 + 22:25 + 22:28 + 23:58
const r3 = evaluateRosterAttendance(
  [
    { time: createBaghdadIso('2026-12-03', 14, 7) },
    { time: createBaghdadIso('2026-12-03', 17, 16) },
    { time: createBaghdadIso('2026-12-03', 21, 48) },
    { time: createBaghdadIso('2026-12-03', 22, 10) },
    { time: createBaghdadIso('2026-12-03', 22, 25) },
    { time: createBaghdadIso('2026-12-03', 22, 29) },
    { time: createBaghdadIso('2026-12-03', 23, 58) }
  ],
  '2026-12-03',
  { is_morning: false, is_evening: true, is_night: true, is_rest_day: false }
);
assert.equal(r3.shiftType, 'connected_evening_night');
assert.equal(r3.status, 'late');
assert.ok(r3.slots.time_leave_out && r3.slots.time_leave_return && r3.slots.time_leave_out_2 && r3.slots.time_leave_return_2, 'All 4 middle evidence slots must be populated');
assert.ok(r3.slots.check_out && r3.slots.check_out.includes('20:58'), '7th punch (23:58 Baghdad = 20:58 UTC) must replace 6th punch in slot 6');
assert.equal(r3.hasOverflowPunches, true);
assert.equal(r3.midnightStatus, 'verified');

// 3B. حالة تجريبي 1: خفر الخميس + مسائي الجمعة (بصم 06:08 صباحاً ثم 13:30 ظهراً)
const r3b = evaluateRosterAttendance(
  [
    { time: createBaghdadIso('2026-12-04', 6, 8) },
    { time: createBaghdadIso('2026-12-04', 13, 30) }
  ],
  '2026-12-04',
  { is_morning: false, is_evening: true, is_night: false, is_rest_day: false },
  { is_night: true }
);
assert.equal(r3b.shiftType, 'connected_night_evening');
assert.ok(r3b.slots.check_in && r3b.slots.check_in.includes('10:30'), '13:30 Baghdad (10:30 UTC) must be evening check_in, NOT 06:08');
assert.ok(r3b.slots.time_leave_out && r3b.slots.time_leave_out.includes('03:08'), '06:08 Baghdad (03:08 UTC) must be morning handover evidence');
assert.ok(r3b.notes.includes('خروج مبكر من خفر الأمس'), 'Must flag early handover 06:08 instead of 08:00');

// 4. اليوم الثاني (2026-12-04): خفر الأمس متصل بصباحي اليوم (00:20 + 08:00 + 14:30)
const r4 = evaluateRosterAttendance(
  [
    { time: createBaghdadIso('2026-12-04', 0, 20) },
    { time: createBaghdadIso('2026-12-04', 8, 0) },
    { time: createBaghdadIso('2026-12-04', 14, 30) }
  ],
  '2026-12-04',
  { is_morning: true, is_evening: false, is_night: false, is_rest_day: false },
  { is_night: true }
);
assert.equal(r4.shiftType, 'connected_night_morning');
assert.equal(r4.status, 'present');
assert.ok(r4.slots.check_out, 'Connected night+morning must close at 14:30');
assert.ok(r4.slots.time_leave_out && r4.slots.time_leave_return, '00:20 and 08:00 must be evidence punches');
assert.equal(r4.midnightStatus, 'verified');

// 5. اليوم الثاني (تعويضية بعد خفر الأمس): 08:05 خروج
const r5 = evaluateRosterAttendance(
  [{ time: createBaghdadIso('2026-12-04', 8, 5) }],
  '2026-12-04',
  { is_morning: false, is_evening: false, is_night: false, is_rest_day: true },
  { is_night: true }
);
assert.equal(r5.shiftType, 'connected_night_rest');
assert.ok(r5.slots.check_out);

// 6. فقدان بصمة منتصف الليل عند التقييم النهائي لليوم الثاني
const r6 = evaluateRosterAttendance(
  [{ time: createBaghdadIso('2026-12-04', 8, 0) }],
  '2026-12-04',
  { is_morning: false, is_evening: false, is_night: false, is_rest_day: true },
  { is_night: true },
  [],
  [],
  true
);
assert.equal(r6.midnightStatus, 'missing_virtual_red');
assert.ok(r6.supervisorAlert);

fs.unlinkSync(outFile);
console.log('ALL 6 ROSTER ENGINE SCENARIOS PASSED 100%');
