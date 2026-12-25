/**
 * dutyScheduleService.ts
 * قراءة جدول مناوبة الموظف لعرضه عليه (قراءة فقط، بلا أي تعديل).
 * النواة المعمارية: FE-ATT-01
 */

import { supabase } from '../../../lib/supabase';
import { getOrFetchStaticCache } from '../../../utils/staticDataCache';
import { getBaghdadServerDate } from './serverTimeService';
import { temporaryWorkHoursService } from './temporaryWorkHoursService';
import {
  computeRosterDayTimeRange,
  normalizeHHMM,
  resolveEffectiveDutyWindows,
  DEFAULT_GENERAL_SHIFT_TEMPLATES,
  type EffectiveWorkHours,
} from '../utils/shiftScheduleUtils';

export interface ScheduleDayRow {
  day_of_week: number;
  is_rest_day: boolean | null;
  is_morning: boolean | null;
  is_evening: boolean | null;
  is_night: boolean | null;
  start_time: string | null;
  end_time: string | null;
}

export interface ScheduleRow {
  name: string | null;
  type: string | null;
  valid_from: string | null;
  valid_until: string | null;
  days: ScheduleDayRow[];
}

export type DutyShift = 'morning' | 'evening' | 'night';

export interface DutyDayView {
  dayOfWeek: number;
  /** YYYY-MM-DD */
  date: string;
  isToday: boolean;
  shifts: DutyShift[];
  /** فارغ في يوم الاستراحة */
  time: { start: string; end: string } | null;
}

export interface DutyScheduleView {
  state: 'active' | 'upcoming' | 'expired';
  validFrom: string | null;
  validUntil: string | null;
  days: DutyDayView[];
}

/** نفس قاعدة الخادم tof_is_roster: نوع الجدول roster أو اسمه مناوب/خفر */
export function isRosterSchedule(schedule?: { type?: string | null; name?: string | null } | null): boolean {
  return schedule?.type === 'roster' || /مناوب|خفر/.test(schedule?.name || '');
}

const toYMD = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return toYMD(new Date(y, m - 1, d + n, 12));
}

const weekdayOf = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 12).getDay();
};

/** أسبوع العرض (الأحد–السبت): الحالي، أو الأول لجدول لم يبدأ، أو الأخير لجدول انتهى */
export function resolveDutyWeek(schedule: ScheduleRow, today: string) {
  const { valid_from: from, valid_until: until } = schedule;
  const state: DutyScheduleView['state'] =
    from && today < from ? 'upcoming' : until && today > until ? 'expired' : 'active';
  const anchor = state === 'upcoming' ? from! : state === 'expired' ? until! : today;
  return { state, sunday: addDays(anchor, -weekdayOf(anchor)) };
}

export function buildDutyScheduleView(
  schedule: ScheduleRow,
  today: string,
  overrides: EffectiveWorkHours[] = []
): DutyScheduleView {
  const { state, sunday } = resolveDutyWeek(schedule, today);

  const days = Array.from({ length: 7 }, (_, dayOfWeek): DutyDayView => {
    const date = addDays(sunday, dayOfWeek);
    const row = schedule.days.find((d) => d.day_of_week === dayOfWeek);
    const working = row && !row.is_rest_day ? row : null;
    const shifts: DutyShift[] = [];
    if (working?.is_morning) shifts.push('morning');
    if (working?.is_evening) shifts.push('evening');
    if (working?.is_night) shifts.push('night');

    let start = working?.start_time ?? null;
    let end = working?.end_time ?? null;
    // أمر تعديل ساعات الدوام المؤقت يغيّر أوقات أيامه وحدها
    const override = overrides.find((o) => o.start_date <= date && date <= o.end_date);
    if (working && override && shifts.length) {
      const w = resolveEffectiveDutyWindows(override);
      const range = computeRosterDayTimeRange(
        {
          is_morning: Boolean(working.is_morning),
          is_evening: Boolean(working.is_evening),
          is_night: Boolean(working.is_night),
        },
        { ...DEFAULT_GENERAL_SHIFT_TEMPLATES, ...w }
      );
      start = range.start_time;
      end = range.end_time;
    }

    return {
      dayOfWeek,
      date,
      isToday: date === today,
      shifts,
      time: shifts.length && start && end ? { start: normalizeHHMM(start), end: normalizeHHMM(end) } : null,
    };
  });

  return { state, validFrom: schedule.valid_from, validUntil: schedule.valid_until, days };
}

/** لحالة الزر فقط. من لا جدول مخصصاً له (أغلب الموظفين) لا يُرسل عنه أي طلب */
export async function fetchIsRoster(workScheduleId?: string | null): Promise<boolean> {
  if (!workScheduleId) return false;
  return getOrFetchStaticCache(`duty_kind_${workScheduleId}`, 60 * 60 * 1000, async () => {
    const { data, error } = await supabase
      .from('work_schedules')
      .select('name, type')
      .eq('id', workScheduleId)
      .maybeSingle();
    if (error) throw error;
    return isRosterSchedule(data);
  });
}

/** يُقرأ من القاعدة مباشرة عند كل فتح. null = الموظف ليس مناوباً الآن */
export async function fetchDutySchedule(employeeId: string, governorate?: string): Promise<DutyScheduleView | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select(
      `work_schedule:work_schedules!profiles_work_schedule_id_fkey (
        name, type, valid_from, valid_until,
        days:work_schedule_days (day_of_week, is_rest_day, is_morning, is_evening, is_night, start_time, end_time)
      )`
    )
    .eq('id', employeeId)
    .single();
  if (error) throw error;

  const schedule = data.work_schedule as unknown as ScheduleRow | null;
  if (!schedule || !isRosterSchedule(schedule)) return null;

  const today = toYMD(getBaghdadServerDate());
  const { sunday } = resolveDutyWeek(schedule, today);
  const overrides = await temporaryWorkHoursService.listApprovedOverridesForRange(sunday, addDays(sunday, 6), governorate);
  return buildDutyScheduleView(schedule, today, overrides);
}
