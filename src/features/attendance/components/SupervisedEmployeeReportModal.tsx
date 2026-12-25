import { partialShiftLeave, withoutLeaveShifts } from '../../regularLeave';
import { markInForce } from '../../leaveExecution';
import { needsFaceReview } from '../services/attendanceService';
import { isEmployeeDetached } from '../../../utils/employeeStatusHelpers';
/**
 * SupervisedEmployeeReportModal.tsx
 * نافذة معاينة وطباعة تقرير البصمة الشهري لموظف واحد ضمن تشكيل المسؤول
 * مديرية اتصالات ومعلوماتية كربلاء — إطار عمل B.R.I.C.K (النواة المعمارية FE-ATT-01 / OPS-03)
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { format, parseISO } from 'date-fns';
import { arSA } from 'date-fns/locale';
import { Loader2, Printer, X, AlertCircle } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import {
  computeWorkedMinutes,
  computeDeficitMinutes,
  computeOvertimeMinutes,
  formatDurationDot
} from '../utils/attendanceCalc';
import { getTimesheetDayStatus, getTimesheetSmartNotes } from '../utils/timesheetStatusHelper';
import {
  bucketEmployeeRealPunchesByBaghdadDate,
  projectDayPunches,
  buildProjectedRecord,
  getBaghdadDateParts
} from '../utils/timesheetPunchProjector';
import { compensatoryService, type CompensatoryDayRecord } from '../services/compensatoryService';
import { resolveEffectiveDutyWindows, extractGeneralShiftTemplates, minutesToHHMM, parseTimeToMinutes } from '../utils/shiftScheduleUtils';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';

interface SupervisedEmployeeReportModalProps {
  employeeId: string;
  employeeName: string;
  year: number;
  month: number;
  onClose: () => void;
}

interface BuiltDayRow {
  dateStr: string;
  dayType: string;
  verifyMethod: string;
  scheduleName: string;
  inTime: string;
  leaveOutStr: string;
  leaveReturnStr: string;
  leaveOut2Str: string;
  leaveReturn2Str: string;
  outTime: string;
  netStr: string;
  deficitStr: string;
  overtimeStr: string;
  statusText: string;
  statusColor: string;
  smartNotes: string;
  rowBg: string;
  inColor: string;
  outColor: string;
  deficitColor: string;
  overtimeColor: string;
}

export const SupervisedEmployeeReportModal: React.FC<SupervisedEmployeeReportModalProps> = ({
  employeeId,
  employeeName,
  year,
  month,
  onClose
}) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<BuiltDayRow[]>([]);
  const [summary, setSummary] = useState({
    totalWorkMins: 0,
    totalDeficit: 0,
    totalOvertime: 0,
    lateCount: 0,
    absenceCount: 0,
    leaveCount: 0
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let isMounted = true;

    const loadReport = async () => {
      try {
        setLoading(true);
        setError(null);

        const lastDayOfMonth = new Date(year, month, 0).getDate();
        const startDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
        const endDateStr = `${year}-${String(month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}`;

        const [rpcRes, schedulesRes, holidaysRes, compDaysList] = await Promise.all([
          supabase.rpc('get_supervised_employee_monthly_report', {
            p_employee_id: employeeId,
            p_year: year,
            p_month: month
          }),
          supabase.from('work_schedules').select('*, days:work_schedule_days(*)'),
          supabase.from('holidays').select('*'),
          compensatoryService.getApprovedCompensatoryInRange(startDateStr, endDateStr, employeeId)
        ]);
        const compByDate = new Map<string, CompensatoryDayRecord>();
        for (const c of compDaysList || []) compByDate.set(c.compensatory_date, c);

        if (rpcRes.error) throw rpcRes.error;
        if (!isMounted) return;

        const payload = rpcRes.data || {};
        const emp = payload.employee || {};
        const records: any[] = Array.isArray(payload.records) ? payload.records : [];
        const leaves: any[] = markInForce(Array.isArray(payload.leaves) ? payload.leaves : []);
        const exemptions: any[] = Array.isArray(payload.exemptions) ? payload.exemptions : [];
        const overrides: any[] = Array.isArray(payload.overrides) ? payload.overrides : [];
        const workSchedules: any[] = schedulesRes.data || [];
        const holidays: any[] = holidaysRes.data || [];

        const dayLeaves = leaves.filter(l => l.leave_type !== 'time_off');
        const timeLeaves = leaves.filter(l => l.leave_type === 'time_off');

        const coversDate = (l: any, dKey: string) => {
          const s = l.start_date || (l.created_at ? l.created_at.substring(0, 10) : '');
          const e = l.end_date || s;
          return dKey >= s && dKey <= e;
        };

        const getShiftInfo = (dateStr: string) => {
          const defaultSchedule = workSchedules.find(s => s.is_default) || workSchedules[0];
          const schedule = emp.work_schedule_id
            ? workSchedules.find(s => s.id === emp.work_schedule_id) || defaultSchedule
            : defaultSchedule;

          const dateObj = new Date(dateStr);
          const dayOfWeek = dateObj.getDay();
          const dateOnlyStr = dateStr.includes('T') ? dateStr.substring(0, 10) : dateStr;

          const hasExemption = exemptions.some(ex =>
            ex.day_of_week === dayOfWeek && (!ex.valid_until || dateOnlyStr <= ex.valid_until)
          );

          const isRoster = schedule?.type === 'roster';
          const daySchedule = schedule?.days?.find((d: any) => d.day_of_week === dayOfWeek);

          const schedMorning = daySchedule?.is_morning ?? (!daySchedule?.is_rest_day && daySchedule?.start_time?.startsWith('08'));
          const schedEvening = daySchedule?.is_evening ?? (daySchedule?.start_time?.startsWith('14') || daySchedule?.end_time?.startsWith('20'));
          const schedNight = daySchedule?.is_night ?? (daySchedule?.start_time?.startsWith('20') || daySchedule?.end_time?.startsWith('08'));
          const partial = partialShiftLeave(
            { isRoster, isMorning: schedMorning, isEvening: schedEvening, isNight: schedNight },
            dayLeaves.filter(l => coversDate(l, dateOnlyStr))
          );
          const isMorning = partial ? partial.day.isMorning : schedMorning;
          const isEvening = partial ? partial.day.isEvening : schedEvening;
          const isNight = partial ? partial.day.isNight : schedNight;
          const hasShifts = isMorning || isEvening || isNight;
          const isRest = hasExemption ? true : (isRoster ? !hasShifts : (daySchedule?.is_rest_day ?? false));

          let label = 'صباحي';
          if (hasExemption) label = 'تفرغ';
          else if (schedule?.type === 'special' || schedule?.name?.includes('دوام خاص')) label = 'دوام خاص';
          else if (isRoster) {
            if (!hasShifts) label = 'استراحة';
            else if (isMorning && isEvening && isNight) label = 'صباحي + مسائي + خفر (24س)';
            else if (isEvening && isNight) label = 'مسائي + خفر';
            else if (isMorning && isEvening) label = 'صباحي + مسائي';
            else if (isMorning && isNight) label = 'صباحي + خفر';
            else if (isMorning) label = 'صباحي';
            else if (isEvening) label = 'مسائي';
            else if (isNight) label = 'خفر';
          }

          const isSpecial = schedule?.type === 'special' || Boolean(schedule?.name?.includes('دوام خاص'));
          const matchingOverride = !isSpecial
            ? overrides.find(o => dateOnlyStr >= o.start_date && dateOnlyStr <= o.end_date)
            : undefined;
          const generalTemplates = extractGeneralShiftTemplates(workSchedules);
          const dw = resolveEffectiveDutyWindows(matchingOverride, generalTemplates);

          let expectedIn = dw.morningStart;
          let expectedOut = minutesToHHMM(dw.morningEarlyLeaveLimitMinutes);
          let graceMinutes = isRoster ? 0 : (generalTemplates.fixedMorningGrace ?? 30);
          let earlyLeaveEnd = expectedOut;

          if (isRoster) {
            if (isMorning && isEvening && isNight) {
              expectedIn = dw.rosterMorningStart; expectedOut = dw.nightEnd; earlyLeaveEnd = dw.nightEnd;
            } else if (isMorning && isNight) {
              expectedIn = dw.rosterMorningStart; expectedOut = dw.nightEnd; earlyLeaveEnd = dw.nightEnd;
            } else if (isMorning && isEvening) {
              expectedIn = dw.rosterMorningStart; expectedOut = dw.eveningEnd; earlyLeaveEnd = dw.eveningEnd;
            } else if (isEvening && isNight) {
              expectedIn = dw.eveningStart; expectedOut = dw.nightEnd; earlyLeaveEnd = dw.nightEnd;
            } else if (isMorning) {
              expectedIn = dw.rosterMorningStart; expectedOut = dw.rosterMorningEnd; earlyLeaveEnd = dw.rosterMorningEnd;
            } else if (isEvening) {
              expectedIn = dw.eveningStart; expectedOut = dw.eveningEnd; earlyLeaveEnd = dw.eveningEnd;
            } else if (isNight) {
              expectedIn = dw.nightStart; expectedOut = dw.nightEnd; earlyLeaveEnd = dw.nightEnd;
            }
          } else if (isSpecial && daySchedule && !daySchedule.is_rest_day) {
            expectedIn = daySchedule.start_time?.substring(0, 5) || '08:00';
            expectedOut = daySchedule.end_time?.substring(0, 5) || '14:30';
            earlyLeaveEnd = expectedOut;
            graceMinutes = 0;
          }

          return { schedule, label, expectedIn, expectedOut, earlyLeaveEnd, graceMinutes, dutyWindows: dw, isRest, isRoster, isMorning, isEvening, isNight, hasExemption, partialLeaveLabel: partial?.label ?? null, partialLeaveAwaiting: partial?.awaiting };
        };

        const getDayTypeStr = (dateObj: Date, schedule: any) => {
          const dStr = format(dateObj, 'yyyy-MM-dd');
          const holiday = holidays.find((h: any) => h.date === dStr);
          if (holiday) return `عطلة: ${holiday.name}`;
          const dow = dateObj.getDay();
          const daySch = schedule?.days?.find((d: any) => d.day_of_week === dow);
          const isRoster = schedule?.type === 'roster';
          if (daySch?.is_rest_day) return 'استراحة';
          if (!isRoster && (dow === 5 || dow === 6)) return 'استراحة';
          return 'يوم عمل';
        };

        const daysInMonth = new Date(year, month, 0).getDate();
        const today = new Date();
        const builtRows: BuiltDayRow[] = [];
        let totalWorkMins = 0;
        let totalDeficit = 0;
        let totalOvertime = 0;
        let lateCount = 0;
        let absenceCount = 0;
        let leaveCount = 0;

        const punchesByDate = bucketEmployeeRealPunchesByBaghdadDate(records);
        const baseRecordByDate = new Map<string, any>();
        records.forEach((r: any) => {
          const parts = getBaghdadDateParts(r.check_in || r.created_at);
          if (parts && !baseRecordByDate.has(parts.dateStr)) {
            baseRecordByDate.set(parts.dateStr, r);
          }
        });

        for (let d = 1; d <= daysInMonth; d++) {
          const dateObj = new Date(year, month - 1, d, 12, 0, 0);
          if (dateObj > today) break;

          const dKey = format(dateObj, 'yyyy-MM-dd');
          if (isEmployeeDetached(emp, dKey)) continue;
          const prevDateObj = new Date(year, month - 1, d - 1, 12, 0, 0);
          const prevKey = format(prevDateObj, 'yyyy-MM-dd');
          const dateStr = format(dateObj, 'EEEE dd/MM/yyyy', { locale: arSA });
          const shiftInfo = getShiftInfo(dKey + 'T12:00:00');
          const prevShiftInfo = getShiftInfo(prevKey + 'T12:00:00');
          const dayType = shiftInfo.hasExemption ? 'تفرغ' : getDayTypeStr(dateObj, shiftInfo.schedule);
          const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : dayLeaves.find(l => coversDate(l, dKey));
          const dayTimeLeaves = timeLeaves.filter(l => coversDate(l, dKey));

          const baseRec = baseRecordByDate.get(dKey);
          const compDay = compByDate.get(dKey);
          const projection = projectDayPunches({
            dateStrKey: dKey,
            currentDateObj: dateObj,
            dayType,
            shiftInfo,
            prevShiftInfo: withoutLeaveShifts(prevShiftInfo, dayLeaves.filter(l => coversDate(l, prevKey))),
            punchesByDate,
            baseRecord: baseRec,
            compensatoryDay: compDay,
            hasApprovedFullDayLeave: Boolean(dayLeaveItem && !dayLeaveItem.is_mandatory),
            approvedTimeOffs: dayTimeLeaves,
            dutyWindows: shiftInfo.dutyWindows
          });
          const rec = (projection.totalRealPunchCount > 0 || projection.audit.isVirtualHandoverOut)
            ? buildProjectedRecord(baseRec, projection, dKey)
            : null;

          if (rec && !shiftInfo.isRoster) {
            rec._approvedTimeLeaves = dayTimeLeaves;
            rec._approvedDispatch = dayLeaveItem?.leave_type === 'dispatch';
          }
          if (!rec) {
            const isWorking = dayType === 'يوم عمل';
            const isLeaveDay = Boolean(dayLeaveItem);
            if (isLeaveDay) leaveCount++;
            else if (isWorking && !shiftInfo.hasExemption && !compDay) absenceCount++;

            const emptyRec = { _isEmpty: true, _audit: projection.audit, status: compDay ? 'compensatory' : (isLeaveDay ? 'leave' : 'absent'), leave_type: dayLeaveItem?.leave_type };
            const statusResult = getTimesheetDayStatus({
              rec: emptyRec,
              dayType,
              currentDateObj: dateObj,
              shiftInfo,
              deficitMins: 0,
              dayLeave: dayLeaveItem,
              timeLeaves: dayTimeLeaves
            });
            const smartNotes = getTimesheetSmartNotes({
              rec: emptyRec,
              dayType,
              currentDateObj: dateObj,
              shiftInfo,
              netMins: 0,
              deficitMins: 0,
              overtimeMins: 0,
              dayLeave: dayLeaveItem,
              timeLeaves: dayTimeLeaves
            });

            builtRows.push({
              dateStr,
              dayType: isLeaveDay ? 'إجازة' : dayType,
              verifyMethod: '--',
              scheduleName: shiftInfo.label,
              inTime: '--:--',
              leaveOutStr: '--:--',
              leaveReturnStr: '--:--',
              leaveOut2Str: '--:--',
              leaveReturn2Str: '--:--',
              outTime: '--:--',
              netStr: '--',
              deficitStr: '--',
              overtimeStr: '--',
              statusText: statusResult.text,
              statusColor: isLeaveDay ? '#ea580c' : isWorking ? '#e11d48' : '#64748b',
              smartNotes,
              rowBg: isWorking && !isLeaveDay ? '#fef2f2' : '#f8fafc',
              inColor: isWorking && !isLeaveDay ? '#e11d48' : isLeaveDay ? '#ea580c' : '#334155',
              outColor: isWorking && !isLeaveDay ? '#e11d48' : isLeaveDay ? '#ea580c' : '#334155',
              deficitColor: '#334155',
              overtimeColor: '#334155'
            });
            continue;
          }

          const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
          const isPastDay = dateObj.toDateString() !== today.toDateString();
          const isDocOrAbsent = Boolean(rec._audit?.isDocumentaryOnly || rec._audit?.allScheduledShiftsAbsent || rec._audit?.handoverValid || rec._audit?.handoverPending);
          const isForgotCheckout = !rec.check_out && isPastDay && rec.check_in && !isRestOrHoliday && !rec._midnightVerifiedOnNextDay && !isDocOrAbsent;
          const inTime = rec.check_in ? format(parseISO(rec.check_in), 'HH:mm') : '--:--';
          const outTime = rec.check_out ? format(parseISO(rec.check_out), 'HH:mm') : (isForgotCheckout ? shiftInfo.expectedOut : '--:--');

          const isShiftExtension = Boolean(rec.notes && (
            rec.notes.includes('انصراف خفارة ممتدة') ||
            rec.notes.includes('امتداد شفت ليلة الأمس') ||
            rec.notes.includes('خفارة ممتدة')
          ));

          const shiftKind = shiftInfo.isRoster ? 'shift' : 'morning';
          const netMins = computeWorkedMinutes(rec, undefined, shiftInfo.expectedOut, shiftKind);
          const deficitMins = isRestOrHoliday ? 0 : computeDeficitMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, shiftInfo.graceMinutes, shiftInfo.earlyLeaveEnd);
          const overtimeMins = (isRestOrHoliday && !isShiftExtension && !isDocOrAbsent) ? netMins : computeOvertimeMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, shiftKind);

          totalWorkMins += netMins;
          totalDeficit += deficitMins;
          totalOvertime += overtimeMins;
          if (rec.status === 'late') lateCount++;

          let verifyMethod = 'يدوي';
          if (needsFaceReview(rec)) verifyMethod = 'مراجعة صورة';
          else if (rec.check_in_snapshot_url) verifyMethod = 'وجه';
          else if (rec.check_in_location) verifyMethod = 'موقع';
          else if (rec.is_auto_check_out) verifyMethod = 'تلقائي';

          const isVirtualOut = rec.notes?.includes('خروج نهائي افتراضي') || rec.notes?.includes('بصمة خروج افتراضية') || rec.check_out_is_virtual;
          const isVirtualIn = rec.notes?.includes('دخول اولي افتراضي') || rec.notes?.includes('دخول أولي افتراضي');
          const isEarlyOut = Boolean(
            rec.check_out && !isVirtualOut && !isRestOrHoliday && !(shiftInfo.isRoster && shiftInfo.isNight && format(parseISO(rec.check_out), 'yyyy-MM-dd') === format(dateObj, 'yyyy-MM-dd')) && (
              parseISO(rec.check_out).getHours() * 60 + parseISO(rec.check_out).getMinutes() < parseTimeToMinutes(shiftInfo.earlyLeaveEnd, 14 * 60 + 30)
            )
          );

          const statusResult = getTimesheetDayStatus({
            rec,
            dayType,
            currentDateObj: dateObj,
            shiftInfo,
            deficitMins,
            dayLeave: dayLeaveItem,
            timeLeaves: dayTimeLeaves
          });
          const smartNotes = getTimesheetSmartNotes({
            rec,
            dayType,
            currentDateObj: dateObj,
            shiftInfo,
            netMins,
            deficitMins,
            overtimeMins,
            dayLeave: dayLeaveItem,
            timeLeaves: dayTimeLeaves
          });

          builtRows.push({
            dateStr,
            dayType: (isShiftExtension && dayType === 'استراحة') ? 'استراحة (خفارة ممتدة)' : dayType,
            verifyMethod,
            scheduleName: shiftInfo.label,
            inTime,
            leaveOutStr: rec.time_leave_out ? format(parseISO(rec.time_leave_out), 'HH:mm') : '--:--',
            leaveReturnStr: rec.time_leave_return ? format(parseISO(rec.time_leave_return), 'HH:mm') : '--:--',
            leaveOut2Str: rec.time_leave_out_2 ? format(parseISO(rec.time_leave_out_2), 'HH:mm') : '--:--',
            leaveReturn2Str: rec.time_leave_return_2 ? format(parseISO(rec.time_leave_return_2), 'HH:mm') : '--:--',
            outTime,
            netStr: formatDurationDot(netMins),
            deficitStr: deficitMins > 0 ? formatDurationDot(deficitMins) : '--',
            overtimeStr: overtimeMins > 0 ? formatDurationDot(overtimeMins) : '--',
            statusText: statusResult.text,
            statusColor: '#0f172a',
            smartNotes,
            rowBg: '#ffffff',
            inColor: (rec.status === 'late' || isVirtualIn) ? '#e11d48' : '#0f172a',
            outColor: (isForgotCheckout || rec.is_auto_check_out || isVirtualOut || isEarlyOut) ? '#e11d48' : '#0f172a',
            deficitColor: deficitMins > 0 ? '#e11d48' : '#334155',
            overtimeColor: overtimeMins > 0 ? '#059669' : '#334155'
          });
        }

        setRows(builtRows);
        setSummary({ totalWorkMins, totalDeficit, totalOvertime, lateCount, absenceCount, leaveCount });
      } catch (err: any) {
        console.error('Failed to load supervised employee report:', err);
        if (isMounted) setError(err?.message || 'تعذر تحميل تقرير البصمة الشهري');
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadReport();
    return () => { isMounted = false; };
  }, [employeeId, year, month]);

  if (typeof document === 'undefined') return null;

  const printDate = new Date().toLocaleDateString('en-GB');
  const displayTitleName = getTripartiteName(employeeName);

  return createPortal(
    <div
      id="supervised-report-print-root"
      className="fixed inset-0 z-[99990] bg-slate-900/75 backdrop-blur-sm overflow-y-auto p-2 sm:p-6 print:static print:bg-white print:p-0 print:overflow-visible font-tajawal"
    >
      <style>{`
        @page {
          size: A4 landscape;
          margin: 6mm 8mm;
        }
      `}</style>
      {/* شريط التحكم العلوي — يختفي عند الطباعة */}
      <div className="max-w-6xl mx-auto mb-3 flex items-center justify-between gap-2 bg-white dark:bg-slate-800 px-4 py-2.5 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-700 print:hidden">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-bold text-sm text-slate-800 dark:text-white truncate">
            تقرير البصمة الشهري: {displayTitleName} ({month} / {year})
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || Boolean(error)}
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة / PDF</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-200 transition-colors cursor-pointer"
            title="إغلاق والعودة"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* ورقة التقرير */}
      <div className="max-w-6xl mx-auto bg-white text-black rounded-2xl shadow-2xl p-4 sm:p-6 print:shadow-none print:rounded-none print:p-0 print:max-w-none">
        {loading ? (
          <div className="py-16 text-center">
            <Loader2 className="w-8 h-8 animate-spin mx-auto text-indigo-600 mb-2" />
            <p className="text-sm font-bold text-slate-600">جاري تجهيز تقرير البصمة الشهري...</p>
          </div>
        ) : error ? (
          <div className="py-12 text-center text-rose-600 flex flex-col items-center gap-2">
            <AlertCircle className="w-10 h-10" />
            <p className="text-sm font-bold">{error}</p>
          </div>
        ) : (
          <div>
            <div className="text-center mb-3 pb-2 border-b-2 border-slate-800">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                تقرير البصمة الشهري لـ {displayTitleName} — شهر {month} / {year}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                مديرية اتصالات ومعلوماتية كربلاء المقدسة | تاريخ الطباعة: {printDate}
              </p>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse text-[10px] print:text-[9px] text-center">
                <thead className="bg-slate-100 font-bold text-slate-800">
                  <tr>
                    <th className="p-1 border border-slate-300 whitespace-nowrap">التاريخ</th>
                    <th className="p-1 border border-slate-300">نوع اليوم</th>
                    <th className="p-1 border border-slate-300">التحقق</th>
                    <th className="p-1 border border-slate-300">الدوام</th>
                    <th className="p-1 border border-slate-300">دخول</th>
                    <th className="p-1 border border-slate-300">إثبات 1</th>
                    <th className="p-1 border border-slate-300">إثبات 2</th>
                    <th className="p-1 border border-slate-300">إثبات 3</th>
                    <th className="p-1 border border-slate-300">إثبات 4</th>
                    <th className="p-1 border border-slate-300">خروج</th>
                    <th className="p-1 border border-slate-300">الصافي</th>
                    <th className="p-1 border border-slate-300">النقص</th>
                    <th className="p-1 border border-slate-300">الإضافي</th>
                    <th className="p-1 border border-slate-300">الحالة</th>
                    <th className="p-1 border border-slate-300">ملاحظات</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, idx) => (
                    <tr key={idx} style={{ backgroundColor: r.rowBg }}>
                      <td className="p-1 border border-slate-300 whitespace-nowrap font-bold">{r.dateStr}</td>
                      <td className="p-1 border border-slate-300">{r.dayType}</td>
                      <td className="p-1 border border-slate-300">{r.verifyMethod}</td>
                      <td className="p-1 border border-slate-300">{r.scheduleName}</td>
                      <td className="p-1 border border-slate-300 font-mono font-bold" style={{ color: r.inColor }}>{r.inTime}</td>
                      <td className="p-1 border border-slate-300 font-mono">{r.leaveOutStr}</td>
                      <td className="p-1 border border-slate-300 font-mono">{r.leaveReturnStr}</td>
                      <td className="p-1 border border-slate-300 font-mono">{r.leaveOut2Str}</td>
                      <td className="p-1 border border-slate-300 font-mono">{r.leaveReturn2Str}</td>
                      <td className="p-1 border border-slate-300 font-mono font-bold" style={{ color: r.outColor }}>{r.outTime}</td>
                      <td className="p-1 border border-slate-300 font-mono font-bold">{r.netStr}</td>
                      <td className="p-1 border border-slate-300 font-mono font-bold" style={{ color: r.deficitColor }}>{r.deficitStr}</td>
                      <td className="p-1 border border-slate-300 font-mono font-bold" style={{ color: r.overtimeColor }}>{r.overtimeStr}</td>
                      <td className="p-1 border border-slate-300 font-bold" style={{ color: r.statusColor }}>{r.statusText}</td>
                      <td className="p-1 border border-slate-300 text-right">{r.smartNotes}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100 font-bold">
                    <td colSpan={15} className="p-2 border border-slate-300 text-right text-slate-800">
                      إجمالي الصافي: {formatDurationDot(summary.totalWorkMins)} |
                      إجمالي النقص: {formatDurationDot(summary.totalDeficit)} |
                      إجمالي الإضافي: {formatDurationDot(summary.totalOvertime)} |
                      تأخير: {summary.lateCount} | غياب: {summary.absenceCount} | إجازات: {summary.leaveCount}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
