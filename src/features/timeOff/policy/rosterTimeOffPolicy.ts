/**
 * rosterTimeOffPolicy.ts — دوال نقية لزمنيات المناوبين (D272)
 * جدول المناوبة وكتلها المتصلة تُحسب في الخادم فقط (tof_roster_blocks)، ولا تُكرَّر هنا.
 */
import { MAX_MORNING_TIME_OFF_MINUTES, RETURN_GRACE_MINUTES, timeToMinutes } from './timeOffPolicy';

export type RosterTimeOffSubtype = 'shift_start' | 'shift_end';

export interface RosterBlock {
  block_key: string;
  label: string;
  /** وقت بغداد بلا منطقة زمنية: YYYY-MM-DDTHH:mm:ss */
  start_at: string;
  end_at: string;
  can_start: boolean;
  can_end: boolean;
  scheduled: boolean;
}

export interface RosterWindow {
  date: string;
  start: string;
  end: string;
  minutes: number;
}

const asUtc = (value: string) => Date.parse(`${value.slice(0, 16)}:00Z`);
const parts = (ms: number) => {
  const iso = new Date(ms).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
};
const DAY = 86_400_000;

/** الطرف الثابت من الكتلة، والمتحرك من إدخال الموظف (ولو عبر منتصف الليل) */
export function computeRosterWindow(block: RosterBlock, subtype: RosterTimeOffSubtype, time: string): RosterWindow | null {
  if (!/^\d{2}:\d{2}/.test(time)) return null;
  let from: number;
  let to: number;
  if (subtype === 'shift_start') {
    from = asUtc(block.start_at);
    to = asUtc(`${block.start_at.slice(0, 10)}T${time}`);
    if (to <= from) to += DAY;
  } else {
    to = asUtc(block.end_at);
    from = asUtc(`${block.end_at.slice(0, 10)}T${time}`);
    if (from >= to) from -= DAY;
  }
  return { date: parts(from).date, start: parts(from).time, end: parts(to).time, minutes: Math.round((to - from) / 60_000) };
}

export function rosterBlockObjection(block: RosterBlock, subtype: RosterTimeOffSubtype): string | null {
  if (subtype === 'shift_end' && !block.can_end) {
    return `أنت لست في نهاية مناوباتك المتصلة، فهي تستمر حتى ${block.end_at.slice(0, 10)} الساعة ${block.end_at.slice(11, 16)}.`;
  }
  if (subtype === 'shift_start' && !block.can_start) {
    return `أنت لست في بداية مناوباتك المتصلة، فقد بدأت ${block.start_at.slice(0, 10)} الساعة ${block.start_at.slice(11, 16)}.`;
  }
  return null;
}

export const ROSTER_LIMIT_MESSAGE = 'أعلى وقت مسموح به للزمنية هو ساعتان في المناوبة الواحدة.';
export const exceedsRosterLimit = (minutes: number) => minutes > MAX_MORNING_TIME_OFF_MINUTES;

// ─── أثر الزمنية المعتمدة على تقرير البصمة ─────────────────────────────────

export interface ReportTimeOff {
  leave_type?: string;
  status?: string;
  time_off_subtype?: string | null;
  leave_start_time?: string | null;
  leave_end_time?: string | null;
}

const effective = (leaves: readonly ReportTimeOff[], subtype: RosterTimeOffSubtype) =>
  leaves.filter(
    l => l.status === 'approved' && l.time_off_subtype === subtype && l.leave_start_time && l.leave_end_time
  );
const near = (a: number, b: number) => Math.abs(a - b) <= RETURN_GRACE_MINUTES;

/** آخر دقيقة حضور مقبولة لشفت يبدأ عند shiftStart */
export function rosterArrivalLimit(shiftStart: number, leaves: readonly ReportTimeOff[] = []): number {
  return effective(leaves, 'shift_start')
    .filter(l => near(timeToMinutes(l.leave_start_time), shiftStart))
    .reduce((limit, l) => Math.max(limit, timeToMinutes(l.leave_end_time)), shiftStart);
}

/** أبكر دقيقة خروج مقبولة لمناوبة تنتهي عند shiftEnd */
export function rosterDepartureLimit(shiftEnd: number, leaves: readonly ReportTimeOff[] = []): number {
  return effective(leaves, 'shift_end')
    .filter(l => near(timeToMinutes(l.leave_end_time), shiftEnd))
    .reduce((limit, l) => Math.min(limit, timeToMinutes(l.leave_start_time)), shiftEnd);
}

/** سماحية 5 دقائق (A4) عند وجود زمنية فقط؛ المناوب بلا زمنية بلا سماحية كما هو معتمد */
export function rosterLateMinutes(arrived: number, shiftStart: number, leaves?: readonly ReportTimeOff[]): number {
  const limit = rosterArrivalLimit(shiftStart, leaves);
  const grace = limit > shiftStart ? RETURN_GRACE_MINUTES : 0;
  return arrived > limit + grace ? arrived - limit : 0;
}

export function rosterEarlyMinutes(left: number, shiftEnd: number, leaves?: readonly ReportTimeOff[]): number {
  const limit = rosterDepartureLimit(shiftEnd, leaves);
  const grace = limit < shiftEnd ? RETURN_GRACE_MINUTES : 0;
  return left < limit - grace ? limit - left : 0;
}
