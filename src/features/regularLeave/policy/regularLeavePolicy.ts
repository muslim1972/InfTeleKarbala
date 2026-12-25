/**
 * قواعد الإجازة الاعتيادية 1–9 أيام — دوال نقية بلا شبكة.
 * الخادم (rlv_*) هو المرجع؛ وهذه للعرض والتنبيه المبكر فقط.
 */
export type LeaveShiftKey = 'm' | 'e' | 'n';

export interface LeaveShift {
  k: LeaveShiftKey;
  label: string;
  /** وزن الشفت من الرصيد: صباحي 1، مسائي 1، خفر 2 */
  days: number;
  from: string;
  to: string;
  next_day: boolean;
  taken: boolean;
}

export const MAX_REGULAR_DAYS = 9;

export const SHIFT_LABELS: Record<LeaveShiftKey, string> = { m: 'صباحي', e: 'مسائي', n: 'خفر' };

export const daysText = (n: number): string =>
  n === 1 ? 'يوم واحد' : n === 2 ? 'يومان' : n <= 10 ? `${n} أيام` : `${n} يوماً`;

/** آخر يوم في الإجازة (شامل) */
export function lastLeaveDay(start: string, days: number): string {
  const [y, m, d] = start.split('-').map(Number);
  if (!y || !m || !d || days < 1) return start;
  return new Date(Date.UTC(y, m - 1, d + days - 1)).toISOString().slice(0, 10);
}

export const shiftDays = (shifts: readonly LeaveShift[], picked: readonly LeaveShiftKey[]): number =>
  shifts.filter(s => picked.includes(s.k)).reduce((sum, s) => sum + s.days, 0);

/** أيام بلا راتب المتوقعة عند الموافقة */
export function expectedUnpaidDays(days: number, balance: number | undefined, withPay: boolean): number {
  if (!withPay) return days;
  return Math.max(0, days - Math.max(0, balance ?? 0));
}

interface RosterDay { isRoster?: boolean; isMorning?: boolean; isEvening?: boolean; isNight?: boolean }
interface ShiftLeave { leave_type?: string; leave_shifts?: readonly string[] | null; awaiting?: boolean }

/** جدول اليوم بعد طرح الشفتات المجازة */
export function withoutLeaveShifts<T extends RosterDay>(day: T, leaves: readonly ShiftLeave[]): T {
  const off = new Set(leaves.flatMap(l => l.leave_shifts ?? []));
  if (!day?.isRoster || off.size === 0) return day;
  return {
    ...day,
    isMorning: Boolean(day.isMorning) && !off.has('m'),
    isEvening: Boolean(day.isEvening) && !off.has('e'),
    isNight: Boolean(day.isNight) && !off.has('n'),
  };
}

/**
 * إجازة المناوب على جزء من شفتات اليوم لا تُسقط المطالبة بالباقي.
 * تعيد جدول اليوم بعد طرح الشفتات المجازة، و`null` إن لم تكن الإجازة جزئية (يوم كامل).
 */
export function partialShiftLeave<T extends RosterDay>(day: T, leaves: readonly ShiftLeave[]): { day: T; label: string; awaiting: boolean } | null {
  if (!day?.isRoster) return null;
  const off = new Set(leaves.flatMap(l => l.leave_shifts ?? []));
  if (off.size === 0) return null;
  const rest = withoutLeaveShifts(day, leaves);
  if (!rest.isMorning && !rest.isEvening && !rest.isNight) return null;
  const label = (['m', 'e', 'n'] as const).filter(k => off.has(k)).map(k => SHIFT_LABELS[k]).join(' + ');
  return { day: rest, label, awaiting: leaves.some(l => l.awaiting && l.leave_shifts?.length) };
}
