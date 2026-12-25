import { partialShiftLeave, withoutLeaveShifts } from '../../regularLeave';
import { withAwaiting } from '../../leaveExecution';
import { needsFaceReview } from '../services/attendanceService';
import { useState, useEffect, useMemo, useCallback, memo } from 'react';
import { timesheetService } from '../services/timesheetService';
import { supabase } from '../../../lib/supabase';
import { useGovernorate } from '../../../context/GovernorateContext';
import { computeWorkedMinutes, formatDurationDot, computeDeficitMinutes, computeOvertimeMinutes } from '../utils/attendanceCalc';
import { temporaryWorkHoursService } from '../services/temporaryWorkHoursService';
import { resolveEffectiveDutyWindows, extractGeneralShiftTemplates, minutesToHHMM, parseTimeToMinutes, type EffectiveWorkHours } from '../utils/shiftScheduleUtils';
import { Calendar, ChevronDown, ChevronUp, FileSpreadsheet, X, RefreshCw, Monitor, Smartphone } from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { arSA } from 'date-fns/locale';

import { toast } from 'react-hot-toast';
import { EmployeeSearch } from '../../../components/shared/EmployeeSearch';
import { smoothScrollToId } from '../../../hooks/useSmoothScroll';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';
import { isDeceasedBeforeMonth, isDeceasedOnOrBeforeDate, detachedStatusAt, getAdministrativeStatusLabel } from '../../../utils/employeeStatusHelpers';
import { SignedImg } from '../../../components/ui/SignedImg';
// ─── تكامل الإجازات (تقارير): عرض أيام الإجازات والدوام الإضافي فيها ───
import {
  getApprovedLeavesInRange,
  hasLeaveOvertimeNote,
  LEAVE_TYPE_LABELS,
  coversDate,
  DAY_LEAVE_TYPES,
  getDutyLabel,
  isShiftEndDuty,
  type LeaveRequestLite
} from '../services/leaveIntegrationService';
import { getTimesheetDayStatus, getTimesheetSmartNotes, computeWallClockNetLateMins } from '../utils/timesheetStatusHelper';
import {
  bucketEmployeeRealPunchesByBaghdadDate,
  projectDayPunches,
  buildProjectedRecord,
  getBaghdadDateParts
} from '../utils/timesheetPunchProjector';
import { compensatoryService, type CompensatoryDayRecord } from '../services/compensatoryService';

// ─── جدولة آمنة لاستمرار التصدير في التبويبات الخلفية ───
// requestAnimationFrame لا يُطلق إطلاقاً عند إخفاء التبويبة (تجمّد كامل للحلقة)،
// وsetTimeout يُخنق في الخلفية (Chrome/Edge: ثانية/مؤقت، وبعد 5 دقائق خفاء مرة/دقيقة).
// مهام MessageChannel مهام ماكرو غير خاضعة لخنق المؤقتات في جميع المتصفحات
// (Chrome/Firefox/Safari/Edge) — وهي البديل القياسي المعتمد (أساس scheduler.yield).
const yieldTask = (): Promise<void> =>
  new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });

// عند الظهور: إطاران rAF كما كان (اكتمال التخطيط والرسم قبل الالتقاط).
// عند الإخفاء: تمريرة مهمة واحدة تكفي — لا يوجد مسار رسم أصلاً، والتخطيط
// يُحسب عند الطلب عند قراءة html2canvas له، فالنتيجة متطابقة تماماً.
const settleFrames = (): Promise<void> =>
  document.hidden
    ? yieldTask()
    : new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())));

// إيقافة خلفية دقيقة بلا مؤقتات: حظر متزامن عبر Atomics.wait — لا يستهلك معالجاً
// وغير خاضع لأي خنق (بخلاف setTimeout الذي قد يُقيَّد لمرة/دقيقة بعد 5 دقائق خفاء).
// Safari قد يرفضه على الخيط الرئيسي → بديل setTimeout (خنقه ≥1s يبقى إيقافة مقبولة).
const pauseBackground = (ms: number): Promise<void> => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return Promise.resolve();
  } catch {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
};

// ─── تنظيف الملاحظات من أي وسوم أجهزة أو بقايا ترميز غير صالحة للعرض ───
export const sanitizeNotesForDisplay = (notes?: string | null, isDevicePending: boolean = false): string => {
  if (!notes) return '';
  let cleaned = notes
    .replace(/\[\?+.*?\]/g, '') // إزالة كتل علامات الاستفهام التالفة
    .replace(/\?+/g, '') // إزالة أي علامات استفهام منفردة
    .replace(/\s*-\s*\[\s*\]/g, '')
    .trim();

  if (!isDevicePending) {
    cleaned = cleaned
      .replace(/\(?دخول:\s*جهاز غير معتمد\)?/gi, '')
      .replace(/\(?خروج:\s*جهاز غير معتمد\)?/gi, '')
      .replace(/\(?تم التسجيل من جهاز غير معتمد\)?/gi, '');
  }

  return cleaned
    .replace(/\s*-\s*-\s*/g, ' - ')
    .replace(/\s*\|\s*\|\s*/g, ' | ')
    .replace(/^[\s\-|]+|[\s\-|]+$/g, '')
    .trim();
};

// ─── معرض لقطات البصمات المطوية (مقعد الخروج في جدول التقرير) ───
// لا تُحذف أي صورة: مقعد الدخول حصري لأول بصمة، ومقعد الخروج حصري لما بعدها —
// يعرض الأحدث دائماً والبقية مطوية في المعرض (بلا تكرار لصورة الدخول).
type PunchSource = 'kiosk' | 'mobile';

const punchClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Baghdad', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
function formatPunchClock(timestamp?: string) {
  if (!timestamp || !/[T ]\d{2}:\d{2}:\d{2}/.test(timestamp)) return 'وقت غير متاح';
  const value = Date.parse(timestamp);
  return Number.isFinite(value) ? punchClock.format(value) : 'وقت غير متاح';
}

interface PunchGalleryItem {
  timestamp?: string;
  review?: boolean;
  url: string;
  time: string;
  source?: PunchSource;
}

const isKioskPunchMeta = (deviceId?: string | null, location?: string | null, notes?: string | null, url?: string | null): boolean => {
  const dev = String(deviceId || '').toLowerCase();
  const loc = String(location || '');
  const n = String(notes || '');
  const u = String(url || '').toLowerCase();
  return (
    dev.startsWith('kiosk-') ||
    dev.includes('kiosk') ||
    loc.includes('طرفية') ||
    n.includes('بصمة عامة') ||
    n.includes('طرفية') ||
    u.includes('/kiosk/') ||
    u.includes('kiosk_') ||
    u.includes('kiosk-')
  );
};

const resolvePunchSource = (url: string, rec: any, isCheckIn?: boolean): PunchSource => {
  const punches: any[] = Array.isArray(rec?.raw_punches) ? rec.raw_punches : [];
  const matchedRaw = punches.find((p) => p && p.snapshot_url === url);
  if (matchedRaw) {
    return isKioskPunchMeta(matchedRaw.device_id, matchedRaw.location, matchedRaw.notes, url) ? 'kiosk' : 'mobile';
  }
  const projPunches: any[] = Array.isArray(rec?._projection?.realPunches) ? rec._projection.realPunches : [];
  const matchedProj = projPunches.find((p) => p && p.snapshotUrl === url);
  if (matchedProj) {
    return isKioskPunchMeta(matchedProj.deviceId, matchedProj.location, matchedProj.notes, url) ? 'kiosk' : 'mobile';
  }
  const fallbackLoc = isCheckIn ? rec?.check_in_location : rec?.check_out_location;
  return isKioskPunchMeta(undefined, fallbackLoc, undefined, url) ? 'kiosk' : 'mobile';
};

// استخراج لقطات اليوم من raw_punches (مجلوبة أصلاً مع select('*')):
// إسقاط غير المصوّرة + فرز زمني تصاعدي + تنسيق الساعة HH:mm محلياً.
// السجلات القديمة الخالية من raw_punches تُعيد قائمة فارغة → يبقى التكبير المباشر كما كان.
const extractPunchSnapshots = (rec: any): PunchGalleryItem[] => {
  const punches: any[] = Array.isArray(rec?.raw_punches) ? rec.raw_punches : [];
  return punches
    .filter((p) => p && typeof p.snapshot_url === 'string' && p.snapshot_url)
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
    .map((p) => {
      const time = formatPunchClock(p.time);
      const source: PunchSource = isKioskPunchMeta(p.device_id, p.location, p.notes, p.snapshot_url) ? 'kiosk' : 'mobile';
      return { url: p.snapshot_url, timestamp: p.time, time, source, review: needsFaceReview(p) };
    });
};

const TimesheetEmployeeFilter = memo(({ onSelectEmployee, currentEmpId, governorate, className }: { 
  onSelectEmployee: (id: string) => void; 
  currentEmpId: string; 
  governorate?: string;
  className?: string;
}) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (currentEmpId === 'all') {
      setQuery('');
    }
  }, [currentEmpId]);

  return (
    <div className={className || "w-full"}>
      <label className="block text-[11px] sm:text-xs font-medium text-slate-500 mb-1">الموظف</label>
      <EmployeeSearch 
        value={query}
        governorate={governorate}
        onChange={(val: string) => {
          setQuery(val);
          if (!val && currentEmpId !== 'all') {
            onSelectEmployee('all');
          }
        }}
        onSelect={(emp: any) => {
          setQuery(emp.full_name);
          onSelectEmployee(emp.id);
        }}
        placeholder="كل الموظفين..."
        inputClassName="py-2 text-xs sm:text-sm rounded-xl font-medium"
      />
    </div>
  );
});

export default function Timesheets() {
  const { activeGovernorate } = useGovernorate();
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [departmentId, setDepartmentId] = useState('all');
  const [employeeId, setEmployeeId] = useState('all');
  
  const [departments, setDepartments] = useState<any[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedEmp, setExpandedEmp] = useState<string | null>(null);
  


  useEffect(() => {
    if (expandedEmp) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          smoothScrollToId(`timesheet-emp-${expandedEmp}`, 15);
        });
      });
    }
  }, [expandedEmp]);
  const [selectedImage, setSelectedImage] = useState<{ url: string; title: string; timestamp?: string; source: PunchSource } | null>(null);
  // معرض اللقطات المطوية: يفتح من مقعد الخروج عند تعدد لقطات اليوم (بدون أي حذف)
  const [punchGallery, setPunchGallery] = useState<{ items: PunchGalleryItem[]; title: string } | null>(null);

  const [workSchedules, setWorkSchedules] = useState<any[]>([]);
  const [globalSettings, setGlobalSettings] = useState<any>(null);
  const [globalHolidays, setGlobalHolidays] = useState<any[]>([]);
  const [allEmployees, setAllEmployees] = useState<any[]>([]);
  const [monthLeaves, setMonthLeaves] = useState<LeaveRequestLite[]>([]);
  const [monthExemptions, setMonthExemptions] = useState<any[]>([]);
  const [monthOverrides, setMonthOverrides] = useState<EffectiveWorkHours[]>([]);
  const [monthCompensatory, setMonthCompensatory] = useState<CompensatoryDayRecord[]>([]);

  const loadFilters = useCallback(async () => {
    try {
      const [depsRes, schedulesRes, empsRes, settingsRes, holidaysRes] = await Promise.allSettled([
        timesheetService.getDepartments(activeGovernorate),
        timesheetService.getWorkSchedules(),
        timesheetService.getEmployees(undefined, activeGovernorate),
        supabase.from('attendance_settings').select('*').eq('id', 1).single(),
        supabase.from('official_holidays').select('*')
      ]);

      if (depsRes.status === 'fulfilled') setDepartments(depsRes.value);
      if (schedulesRes.status === 'fulfilled') {
        setWorkSchedules(schedulesRes.value);
      } else {
        console.error('Failed to load work schedules', schedulesRes.reason);
        toast.error('تعذّر تحميل جداول الدوام — يرجى تحديث الصفحة قبل تصدير PDF');
      }
      if (empsRes.status === 'fulfilled') setAllEmployees(empsRes.value);
      if (settingsRes.status === 'fulfilled' && settingsRes.value.data) setGlobalSettings(settingsRes.value.data);
      if (holidaysRes.status === 'fulfilled' && holidaysRes.value.data) setGlobalHolidays(holidaysRes.value.data);
    } catch (err) {
      console.error('Failed to load filters', err);
    }
  }, [activeGovernorate]);

  useEffect(() => {
    setDepartmentId('all');
    setEmployeeId('all');
    loadFilters();
  }, [activeGovernorate, loadFilters]);

  useEffect(() => {
    if (departmentId !== 'all') {
      setEmployeeId('all');
    }
  }, [departmentId]);

  /**
   * فحص ساعات الذروة الصباحية وبعد الظهر لمنع الضغط وحماية السيرفر أثناء حضور وانصراف الموظفين
   */
  const checkPeakHourRestriction = (): string | null => {
    const now = new Date();
    // تحويل الوقت إلى توقيت بغداد
    const baghdadTime = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Baghdad' }));
    const hours = baghdadTime.getHours();
    const minutes = baghdadTime.getMinutes();
    const currentMins = hours * 60 + minutes;

    // ذروة الصباح: 07:55 إلى 08:35
    if (currentMins >= 7 * 60 + 55 && currentMins <= 8 * 60 + 35) {
      return 'هذه الدقائق محجوزة لتثبيت حضور الموظفين بالبصمة (فترة الذروة الصباحية). يرجى الانتظار حتى الساعة 08:35 صباحاً لضمان سرعة تسجيل المنتسبين.';
    }

    // ذروة الانصراف: 14:25 إلى 15:05
    if (currentMins >= 14 * 60 + 25 && currentMins <= 15 * 60 + 5) {
      return 'هذه الدقائق محجوزة لتثبيت انصراف الموظفين بالبصمة (فترة الذروة المسائية). يرجى الانتظار حتى الساعة 03:05 مساءً لضمان كفاءة النظام.';
    }

    return null;
  };

  const loadData = useCallback(async () => {
    const peakWarning = checkPeakHourRestriction();
    if (peakWarning) {
      toast(peakWarning, { icon: '⏳', duration: 7000 });
      return;
    }

    setLoading(true);
    try {
      const data = await timesheetService.getMonthlyTimesheets(year, month, departmentId, employeeId, activeGovernorate);
      // حماية إضافية في الذاكرة لضمان عدم تسرب أي سجل من محافظة أخرى
      const filteredRecords = (activeGovernorate && activeGovernorate !== 'all')
        ? data.filter((r: any) => !r.employee?.governorate || r.employee.governorate === activeGovernorate)
        : data;
      setRecords(filteredRecords);

      // ─── تكامل الإجازات (تقارير): جلب إجازات الشهر المعتمدة لتمييز أيام الإجازة عن الغياب ───
      const lastDay = new Date(year, month, 0).getDate();
      const startStr = `${year}-${String(month).padStart(2, '0')}-01`;
      const endStr = `${year}-${String(month).padStart(2, '0')}-${lastDay}`;

      const targetUserIds = (employeeId && employeeId !== 'all')
        ? [employeeId]
        : (departmentId !== 'all' && allEmployees.length > 0 ? allEmployees.map(e => e.id) : undefined);

      const [leaves, exemptionsRes, overridesData, compData] = await Promise.all([
        getApprovedLeavesInRange(startStr, endStr, targetUserIds),
        supabase
          .from('employee_weekly_exemptions')
          .select('*')
          .gte('valid_until', startStr),
        temporaryWorkHoursService.listApprovedOverridesForRange(startStr, endStr, activeGovernorate || 'karbala'),
        compensatoryService.getApprovedCompensatoryInRange(startStr, endStr, employeeId)
      ]);
      setMonthLeaves(leaves);
      setMonthExemptions(exemptionsRes.data || []);
      setMonthOverrides(overridesData || []);
      setMonthCompensatory(compData || []);
    } catch (err: any) {
      toast.error('فشل تحميل التقارير: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, [year, month, departmentId, employeeId, activeGovernorate, allEmployees]);

  useEffect(() => {
    loadData();

    const channel = supabase
      .channel('timesheets_realtime_channel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_records' }, () => {
        loadData();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel).catch(() => {});
    };
  }, [loadData]);

  // ─── تكامل الإجازات والواجبات الرسمية (تقارير): فصل إجازات اليوم الكامل عن الواجبات والزمنيات ───
  const { dayLeavesByEmp, timeLeavesByEmp, dutiesByEmp } = useMemo(() => {
    const dayLeaves: Record<string, LeaveRequestLite[]> = {};
    const timeLeaves: Record<string, LeaveRequestLite[]> = {};
    const duties: Record<string, LeaveRequestLite[]> = {};
    monthLeaves.forEach(l => {
      if (l.leave_type === 'duty') {
        if (!duties[l.user_id]) duties[l.user_id] = [];
        duties[l.user_id].push(l);
      } else if (DAY_LEAVE_TYPES.includes(l.leave_type)) {
        if (!dayLeaves[l.user_id]) dayLeaves[l.user_id] = [];
        dayLeaves[l.user_id].push(l);
      } else if (l.leave_type === 'time_off') {
        if (!timeLeaves[l.user_id]) timeLeaves[l.user_id] = [];
        timeLeaves[l.user_id].push(l);
      }
    });
    return { dayLeavesByEmp: dayLeaves, timeLeavesByEmp: timeLeaves, dutiesByEmp: duties };
  }, [monthLeaves]);

  const getShiftInfo = useCallback((empScheduleId: string | undefined, dateStr: string, empId?: string) => {
    const defaultSchedule = workSchedules.find(s => s.is_default) || workSchedules[0];
    const schedule = empScheduleId ? workSchedules.find(s => s.id === empScheduleId) : defaultSchedule;
    
    const dateObj = new Date(dateStr);
    const dayOfWeek = dateObj.getDay();
    const dateOnlyStr = dateStr.includes('T') ? dateStr.substring(0, 10) : dateStr;

    const hasExemption = empId && monthExemptions?.some((ex: any) => 
      ex.employee_id === empId &&
      ex.day_of_week === dayOfWeek &&
      (!ex.valid_until || dateOnlyStr <= ex.valid_until)
    );

    const isRoster = schedule?.type === 'roster';
    const daySchedule = schedule?.days?.find((d: any) => d.day_of_week === dayOfWeek);

    const schedMorning = daySchedule?.is_morning ?? (!daySchedule?.is_rest_day && daySchedule?.start_time?.startsWith('08'));
    const schedEvening = daySchedule?.is_evening ?? (daySchedule?.start_time?.startsWith('14') || daySchedule?.end_time?.startsWith('20'));
    const schedNight = daySchedule?.is_night ?? (daySchedule?.start_time?.startsWith('20') || daySchedule?.end_time?.startsWith('08'));

    // إجازة المناوب على شفت محدد: يبقى باقي اليوم مطلوباً ويُقيَّم وحده (D273)
    const partial = empId ? partialShiftLeave(
      { isRoster, isMorning: schedMorning, isEvening: schedEvening, isNight: schedNight },
      (dayLeavesByEmp[empId] || []).filter(l => coversDate(l, dateOnlyStr))
    ) : null;
    const isMorning = partial ? partial.day.isMorning : schedMorning;
    const isEvening = partial ? partial.day.isEvening : schedEvening;
    const isNight = partial ? partial.day.isNight : schedNight;

    const hasShifts = isMorning || isEvening || isNight;
    const isRest = hasExemption ? true : (isRoster ? !hasShifts : (daySchedule?.is_rest_day ?? false));

    // Label
    let label = 'صباحي';
    if (hasExemption) {
      label = 'تفرغ';
    } else if (schedule?.type === 'special' || schedule?.name?.includes('دوام خاص')) {
      label = 'دوام خاص';
    } else if (isRoster) {
      if (!hasShifts) label = 'استراحة';
      else if (isMorning && isEvening && isNight) label = 'صباحي + مسائي + خفر (24س)';
      else if (isEvening && isNight) label = 'مسائي + خفر';
      else if (isMorning && isEvening) label = 'صباحي + مسائي';
      else if (isMorning && isNight) label = 'صباحي + خفر';
      else if (isMorning) label = 'صباحي';
      else if (isEvening) label = 'مسائي';
      else if (isNight) label = 'خفر';
    } else if (schedule?.name) {
      const raw = schedule.name;
      if (raw.includes('مسائي')) label = 'مسائي';
      else if (raw.includes('خفر')) label = 'خفر';
      else if (raw.includes('صباحي')) label = 'صباحي';
      else label = raw.replace(/الجدول|الافتراضي|\(|\)/g, '').trim() || 'صباحي';
    }

    const isSpecial = schedule?.type === 'special' || Boolean(schedule?.name?.includes('دوام خاص'));
    const matchingOverride = !isSpecial
      ? monthOverrides.find((o) => dateOnlyStr >= o.start_date && dateOnlyStr <= o.end_date)
      : undefined;
    const generalTemplates = extractGeneralShiftTemplates(workSchedules);
    const dw = resolveEffectiveDutyWindows(matchingOverride, generalTemplates);

    // Expected check-in & check-out times (تقرأ من القوالب العامة في جداول العمل وتتزحف مع التعديل المؤقت)
    let expectedIn = dw.morningStart;
    let expectedOut = minutesToHHMM(dw.morningEarlyLeaveLimitMinutes);
    let graceMinutes = isRoster ? 0 : (generalTemplates.fixedMorningGrace ?? 30);
    let earlyLeaveEnd = expectedOut;

    if (isRoster) {
      if (isMorning && isEvening && isNight) {
        expectedIn = dw.rosterMorningStart;
        expectedOut = dw.nightEnd;
        earlyLeaveEnd = dw.nightEnd;
      } else if (isMorning && isNight) {
        expectedIn = dw.rosterMorningStart;
        expectedOut = dw.nightEnd;
        earlyLeaveEnd = dw.nightEnd;
      } else if (isMorning && isEvening) {
        expectedIn = dw.rosterMorningStart;
        expectedOut = dw.eveningEnd;
        earlyLeaveEnd = dw.eveningEnd;
      } else if (isEvening && isNight) {
        expectedIn = dw.eveningStart;
        expectedOut = dw.nightEnd;
        earlyLeaveEnd = dw.nightEnd;
      } else if (isMorning) {
        expectedIn = dw.rosterMorningStart;
        expectedOut = dw.rosterMorningEnd;
        earlyLeaveEnd = dw.rosterMorningEnd;
      } else if (isEvening) {
        expectedIn = dw.eveningStart;
        expectedOut = dw.eveningEnd;
        earlyLeaveEnd = dw.eveningEnd;
      } else if (isNight) {
        expectedIn = dw.nightStart;
        expectedOut = dw.nightEnd;
        earlyLeaveEnd = dw.nightEnd;
      }
    } else if (isSpecial) {
      if (daySchedule && !daySchedule.is_rest_day) {
        expectedIn = daySchedule.start_time?.substring(0, 5) || '08:00';
        expectedOut = daySchedule.end_time?.substring(0, 5) || '15:00';
        // الدوام الخاص لا يخضع للسماحيات إطلاقاً (لا 30د بداية ولا 30د تقليص نهاية)
        earlyLeaveEnd = expectedOut;
        graceMinutes = 0;
      }
    } else if (matchingOverride) {
      if (isNight) {
        expectedIn = dw.nightStart;
        expectedOut = dw.nightEnd;
        earlyLeaveEnd = dw.nightEnd;
        graceMinutes = 0;
      } else if (isEvening) {
        expectedIn = dw.eveningStart;
        expectedOut = dw.eveningEnd;
        earlyLeaveEnd = dw.eveningEnd;
        graceMinutes = 0;
      } else {
        expectedIn = dw.morningStart;
        expectedOut = minutesToHHMM(dw.morningEarlyLeaveLimitMinutes);
        earlyLeaveEnd = expectedOut;
        graceMinutes = 30;
      }
    } else {
      if (daySchedule && !daySchedule.is_rest_day) {
        expectedIn = daySchedule.start_time?.substring(0, 5) || '08:00';
        expectedOut = daySchedule.end_time?.substring(0, 5) || '14:30';
        earlyLeaveEnd = (expectedIn === '08:00' && expectedOut === '15:00') ? '14:30' : expectedOut;
        graceMinutes = (isEvening || isNight) ? 0 : 30;
      }
    }

    return {
      schedule,
      isRoster,
      isSpecial,
      isRest,
      isMorning,
      isEvening,
      isNight,
      hasShifts,
      label,
      expectedIn,
      expectedOut,
      graceMinutes,
      earlyLeaveEnd,
      dutyWindows: dw,
      hasExemption: Boolean(hasExemption),
      partialLeaveLabel: partial?.label ?? null,
      partialLeaveAwaiting: partial?.awaiting
    };
  }, [workSchedules, monthExemptions, monthOverrides, dayLeavesByEmp]);

  const getDayTypeStr = useCallback((dateObj: Date, schedule: any) => {
    const isRoster = schedule?.type === 'roster';
    const dayOfWeek = dateObj.getDay();
    const daySchedule = schedule?.days?.find((d: any) => d.day_of_week === dayOfWeek);

    // If Roster schedule: holidays and weekends do NOT apply!
    if (isRoster) {
      const hasShifts = daySchedule?.is_morning || daySchedule?.is_evening || daySchedule?.is_night;
      if (hasShifts) return 'يوم عمل';
      return 'استراحة';
    }

    // Standard Morning / Fixed schedule: governed by official holidays & weekends
    const dateOnly = format(dateObj, 'yyyy-MM-dd');
    const holiday = globalHolidays.find(h => dateOnly >= h.start_date && dateOnly <= h.end_date);
    if (holiday) return `عطلة: ${holiday.name}`;

    const dayNameEng = format(dateObj, 'EEEE');
    if (globalSettings?.weekend_days?.includes(dayNameEng)) {
       return 'عطلة';
    }

    if (daySchedule && daySchedule.is_rest_day) {
       return 'عطلة';
    }

    return 'يوم عمل';
  }, [globalHolidays, globalSettings]);

  const groupedData = useMemo(() => {
    const groups: Record<string, { employee: any, records: any[], totalWorkMins: number, totalDeficit: number, totalOvertime: number, lateCount: number, absenceCount: number, leaveCount: number }> = {};

    const monthStartStr = `${year}-${String(month).padStart(2, '0')}-01`;
    const relevantEmployees = allEmployees.filter(emp => {
      // عزل المحافظة: استبعاد أي موظف خارج المحافظة النشطة
      if (activeGovernorate && activeGovernorate !== 'all' && emp.governorate && emp.governorate !== activeGovernorate) {
        return false;
      }
      if (emp.is_retired && (!emp.retirement_date || monthStartStr >= emp.retirement_date)) return false;
      if (isDeceasedBeforeMonth(emp, year, month)) return false;
      if (departmentId !== 'all' && emp.department_id !== departmentId) return false;
      if (employeeId !== 'all' && emp.id !== employeeId) return false;
      return true;
    });

    relevantEmployees.forEach(emp => {
      groups[emp.id] = {
        employee: emp,
        records: [],
        totalWorkMins: 0,
        totalDeficit: 0,
        totalOvertime: 0,
        lateCount: 0,
        absenceCount: 0,
        leaveCount: 0
      };
    });

    records.forEach(rec => {
      const empId = rec.employee_id;
      if (!groups[empId]) {
        // حماية حتمية: نتأكد من المحافظة والحالة الإدارية أولاً
        const recGov = rec.employee?.governorate;
        if (activeGovernorate && activeGovernorate !== 'all' && recGov && recGov !== activeGovernorate) {
          return; // استبعاد قطعي لأي سجل من محافظة أخرى
        }
        if (isDeceasedBeforeMonth(rec.employee, year, month)) return;
        if (rec.employee?.is_retired && (!rec.employee?.retirement_date || monthStartStr >= rec.employee.retirement_date)) {
          return;
        }
        if (departmentId !== 'all' && rec.department_id !== departmentId && rec.employee?.department_id !== departmentId) {
          return;
        }
        if (employeeId !== 'all' && empId !== employeeId) {
          return;
        }

        groups[empId] = {
          employee: rec.employee || { id: empId, full_name: 'موظف' },
          records: [],
          totalWorkMins: 0,
          totalDeficit: 0,
          totalOvertime: 0,
          lateCount: 0,
          absenceCount: 0,
          leaveCount: 0
        };
      }
      
      groups[empId].records.push(rec);
    });

    const daysInMonth = new Date(year, month, 0).getDate();
    const result = Object.values(groups).sort((a, b) => a.employee.full_name.localeCompare(b.employee.full_name));

    result.forEach(group => {
       const newRecords = [];
       // تجميع كل البصمات الحقيقية للموظف حسب اليوم التقويمي الفعلي بتوقيت بغداد (00:00..23:59)
       // بحيث تُرحَّل أي بصمة بعد 00:00 (مثل 00:01 أو 00:40 أو 08:00) تلقائياً لليوم التالي وتُسقَط البصمات الوسطى في إثبات 1..4
       const punchesByDate = bucketEmployeeRealPunchesByBaghdadDate(group.records);
       const baseRecordByDate = new Map<string, any>();
       group.records.forEach(r => {
           const parts = getBaghdadDateParts(r.check_in || r.created_at);
           if (parts && !baseRecordByDate.has(parts.dateStr)) {
             baseRecordByDate.set(parts.dateStr, r);
           }
       });

       const empScheduleId = group.employee?.work_schedule_id;
       const empCompByDate = new Map<string, CompensatoryDayRecord>();
       for (const c of monthCompensatory) {
         if (c.employee_id === group.employee.id) empCompByDate.set(c.compensatory_date, c);
       }
       
       for (let day = 1; day <= 31; day++) {
           if (day <= daysInMonth) {
               const currentDateObj = new Date(year, month - 1, day);
               const prevDateObj = new Date(year, month - 1, day - 1);
               const dateStrKey = format(currentDateObj, 'yyyy-MM-dd');
               if (isDeceasedOnOrBeforeDate(group.employee, dateStrKey)) {
                   newRecords.push({
                       id: `deceased-${group.employee.id}-${dateStrKey}`,
                       _isDeceasedRow: true,
                       _projectedDateKey: dateStrKey,
                       status: 'deceased',
                       notes: 'إنا لله وإنا إليه راجعون',
                   });
                   continue;
               }
               const detachedPeriod = detachedStatusAt(group.employee, dateStrKey);
               if (detachedPeriod) {
                   newRecords.push({
                       id: `detached-${group.employee.id}-${dateStrKey}`,
                       _isDetachedRow: true,
                       _projectedDateKey: dateStrKey,
                       status: detachedPeriod.administrative_status,
                       detachedLabel: getAdministrativeStatusLabel(detachedPeriod.administrative_status) || 'معفى إدارياً',
                   });
                   continue;
               }
               const shiftInfo = getShiftInfo(empScheduleId, currentDateObj.toISOString(), group.employee?.id);
               const prevShiftInfo = getShiftInfo(empScheduleId, prevDateObj.toISOString(), group.employee?.id);
               const isExemption = shiftInfo.hasExemption;
               const dayType = isExemption ? 'تفرغ' : getDayTypeStr(currentDateObj, shiftInfo.schedule);
               const isRestOrHoliday = isExemption || dayType === 'استراحة' || dayType.startsWith('عطلة') || dayType === 'تفرغ';
               const dayLeave = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
               const dayDuty = (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey)) || null;
               const compDay = empCompByDate.get(dateStrKey);

               const baseRec = baseRecordByDate.get(dateStrKey);
               const projection = projectDayPunches({
                 dateStrKey,
                 currentDateObj,
                 dayType,
                 shiftInfo,
                 prevShiftInfo: withoutLeaveShifts(prevShiftInfo, (dayLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, format(prevDateObj, 'yyyy-MM-dd')))),
                 punchesByDate,
                 baseRecord: baseRec,
                 compensatoryDay: compDay,
                 hasApprovedFullDayLeave: Boolean(dayLeave && !dayLeave.is_mandatory),
                 approvedDuty: dayDuty,
                 approvedTimeOffs: shiftInfo.isRoster || prevShiftInfo?.isRoster
                   ? (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey)) : undefined,
                 dutyWindows: shiftInfo.dutyWindows
               });

               if (projection.totalRealPunchCount > 0 || projection.audit.isVirtualHandoverOut) {
                   const rec = buildProjectedRecord(baseRec, projection, dateStrKey);
                   rec._dayDuty = dayDuty;
                   if (!shiftInfo.isRoster) {
                     rec._approvedTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l,dateStrKey));
                     rec._approvedDispatch = dayLeave?.leave_type === 'dispatch';
                   }
                   newRecords.push(rec);

                   const shiftKind = shiftInfo.isRoster ? 'shift' : 'morning';
                   const netMins = computeWorkedMinutes(rec, undefined, shiftInfo.expectedOut, shiftKind);
                   let defMins = isRestOrHoliday
                     ? (projection.audit.handoverEarlyMins || 0)
                     : computeDeficitMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, shiftInfo.graceMinutes, shiftInfo.earlyLeaveEnd);
                   const ovtMins = (isRestOrHoliday && !projection.audit.isDocumentaryOnly && !projection.audit.handoverValid && !projection.audit.handoverPending) ? netMins : computeOvertimeMinutes(rec, shiftInfo.expectedIn, shiftInfo.expectedOut, shiftKind);

                   if (dayLeave) {
                     rec.dayLeave = dayLeave;
                     rec.leaveLabel = LEAVE_TYPE_LABELS[dayLeave.leave_type] || 'إجازة';
                     rec.leaveAwaiting = dayLeave.awaiting;
                     if (!rec.check_in && (dayLeave.is_mandatory || dayLeave.reason?.includes('إجازة اعتيادية إجبارية'))) {
                       rec.status = 'leave';
                     }
                     group.leaveCount++;
                   }

                   const timeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey) && (l as any).status !== 'canceled' && (l.time_duration_minutes || 0) > 0);
                   if (timeLeaves.length > 0) {
                       const totalTimeOffMins = timeLeaves.reduce((sum, l) => sum + (l.time_duration_minutes || 0), 0);
                       if (totalTimeOffMins > 0) {
                         if (shiftInfo.isRoster) defMins = Math.max(0, defMins - totalTimeOffMins);
                         const timeOffNote = `(إجازة زمنية: ${totalTimeOffMins} دقيقة)`;
                         if (!rec.notes) rec.notes = timeOffNote;
                         else if (!rec.notes.includes('إجازة زمنية')) rec.notes += ' | ' + timeOffNote;
                       }
                   }

                   group.totalWorkMins += netMins;
                   group.totalDeficit += defMins;
                   group.totalOvertime += ovtMins;
                   if (projection.audit.allScheduledShiftsAbsent) {
                     group.absenceCount++;
                   } else if (
                     (projection.audit.isRosterAudit
                       ? (projection.audit.morningLateMins > 0 || projection.audit.eveningLateMins > 0 || projection.audit.nightLateMins > 0)
                       : computeWallClockNetLateMins({
                           rec,
                           shiftInfo,
                           hasApprovedDayLeave: Boolean(dayLeave),
                           isMandatoryLeave: Boolean(dayLeave?.is_mandatory),
                           isRestOrHoliday
                         }) > 0) &&
                     !isRestOrHoliday &&
                     !dayLeave?.is_mandatory &&
                     !projection.audit.isDocumentaryOnly
                   ) {
                     group.lateCount++;
                   }
               } else {
                   const fakeDate = new Date(year, month - 1, day, 12, 0, 0).toISOString();
                   const isWorkingDay = !isExemption && !compDay && dayType === 'يوم عمل';

                   if (dayLeave) {
                     group.leaveCount++;
                   } else if (compDay || isExemption) {
                     // يوم تعويضية معتمدة أو تفرغ رسمي — معفى أصولياً ولا يُحتسب غياباً إطلاقاً
                   } else if (isWorkingDay) {
                     group.absenceCount++;
                   }

                   newRecords.push({
                       _isEmpty: true,
                       _audit: projection.audit,
                       _dayDuty: dayDuty,
                       check_in: fakeDate,
                       status: compDay ? 'compensatory' : (dayLeave ? 'leave' : (isExemption ? 'rest' : (isWorkingDay ? 'absent' : (dayType === 'استراحة' ? 'rest' : 'holiday')))),
                       leaveLabel: dayLeave ? (LEAVE_TYPE_LABELS[dayLeave.leave_type] || 'إجازة') : (isExemption ? 'تفرغ رسمي' : undefined),
                       leaveAwaiting: dayLeave?.awaiting
                   });
               }
           } else {
               newRecords.push({
                   _isPadding: true
               });
           }
       }
       group.records = newRecords;
    });

    return result.filter(group => group.records.some(record => !record._isPadding && !record._isDetachedRow));
  }, [records, allEmployees, departmentId, employeeId, getShiftInfo, getDayTypeStr, year, month, dayLeavesByEmp, timeLeavesByEmp, dutiesByEmp, monthCompensatory]);

  const exportToPDF = async () => {
    if (groupedData.length === 0) return toast.error('لا يوجد بيانات للتصدير');
    if (workSchedules.length === 0) {
      toast.error('جداول الدوام غير محمّلة بعد — جاري إعادة التحميل، يرجى المحاولة بعد ثوانٍ');
      loadFilters();
      return;
    }
    
    const toastId = toast.loading('جاري تجهيز الملف وتصديره كـ PDF... يرجى الانتظار');
    try {

      const lastDay = new Date(year, month, 0).getDate();
      const printDate = new Date().toLocaleDateString('en-GB', { calendar: 'gregory', timeZone: 'Asia/Baghdad' });

      // باني HTML لصفحة موظف واحد — يُستخدم في مسار الموظف الواحد (html2pdf)
      // ومسار الدفعة الكبيرة (jsPDF مباشرة) لضمان تطابق المخرجات 100%
      const buildEmployeeHtml = (group: any, i: number): string => {
        const pageBreakStyle = i > 0 ? 'page-break-before: always; padding-top: 10px;' : '';
        let html = '';

        html += `
          <div style="${pageBreakStyle}">
            <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 6px;">
                <div style="text-align: right; flex: 1;">
                    <div style="font-size: 16px; font-weight: bold; margin-bottom: 1px;">مديرية اتصالات ومعلوماتية</div>
                    <div style="font-size: 13px; font-weight: bold; margin-bottom: 1px;">كربلاء المقدسة</div>
                    <div style="font-size: 11px; font-weight: bold; color: #444;">تطبيق الادارة الموحد</div>
                </div>
                <div style="flex: 1; display: flex; justify-content: center; align-items: center;">
                    <img src="/icon-192.png" alt="شعار التطبيق" style="width: 50px; height: 50px; object-fit: contain;" crossorigin="anonymous" />
                </div>
                <div style="flex: 1; text-align: left;">
                    <div style="font-size: 9px; font-weight: bold; color: #555;">تاريخ الطباعة: ${printDate}</div>
                    <div style="font-size: 13px; font-weight: bold; margin-top: 2px; color: #0369a1;">تقرير البصمة لـ ${group.employee.full_name} لشهر ${format(new Date(year, month - 1, 1), 'MMMM', {locale: arSA})}</div>
                    <div style="font-size: 10px; color: #333; margin-top: 2px;">الفترة: 1-${month}-${year} إلى ${lastDay}-${month}-${year}</div>
                </div>
            </div>

            <table style="width: 100%; table-layout: fixed; border-collapse: collapse; text-align: center; margin-bottom: 3px;">
              <thead>
                <tr style="background-color: #f3f4f6; color: #111827;">
                  <th style="border: 1px solid #d1d5db; width: 94px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">التاريخ واليوم</span></th>
                  <th style="border: 1px solid #d1d5db; width: 46px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">نوع اليوم</span></th>
                  <th style="border: 1px solid #d1d5db; width: 32px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">التحقق</span></th>
                  <th style="border: 1px solid #d1d5db; width: 48px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">الدوام</span></th>

                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">دخول</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">إثبات 1</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">إثبات 2</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">إثبات 3</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">إثبات 4</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">خروج</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">الصافي</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">النقص</span></th>
                  <th style="border: 1px solid #d1d5db; width: 34px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">الإضافي</span></th>
                  <th style="border: 1px solid #d1d5db; width: 82px; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">الحالة</span></th>
                  <th style="border: 1px solid #d1d5db; height: 18px; line-height: 18px; font-size: 8px; font-weight: bold; padding: 0;"><span style="position: relative; top: -1px;">الملاحظات</span></th>
                </tr>
              </thead>
              <tbody>
        `;

        const ROW_H = '17px';
        // تحذير جوهري: في جداول CSS قيمة height للخلية حد أدنى فقط — أي line-height أكبر
        // من ارتفاع الصف (محاولة سابقة: 21px) يُنمّي كل صف فعلياً 17→21px فينزل يوم 30 و31
        // إلى صفحة ثانية، وoverflow:hidden لا يمنع هذا النمو.
        // الحل: line-height يبقى = ارتفاع الصف (17px) فيثبت الجدول بصفحة واحدة، ورفع النص
        // نحو المركز يتم بإزاحة relative على span شفاف يحيط بالنص وحده — html2canvas يرسم
        // النص من إحداثيات getClientRects الحقيقية فتُنقل الإزاحة النصَ 1:1 (كل 1px = 1px)
        // دون أي تأثير على ارتفاع الخلية. (الرفع المعتمد: 2px — يعادل تأثير lh=21px السابق).
        const TEXT_LIFT = '2px';
        const renderCell = (content: string, extraCss = '', isNumber = false) => {
          const fontCss = isNumber
            ? `font-family: 'Courier New', Courier, monospace; font-size: 8.5px; font-weight: bold; letter-spacing: 0.3px;`
            : `font-family: Arial, 'Segoe UI', Tahoma, sans-serif; font-size: 8.5px; font-weight: bold;`;
          return `<td style="border: 1px solid #d1d5db; height: ${ROW_H}; line-height: ${ROW_H}; padding: 0; text-align: center; vertical-align: middle; white-space: nowrap; overflow: hidden; ${fontCss} ${extraCss}"><span style="position: relative; top: -${TEXT_LIFT};">${content}</span></td>`;
        };

        for (const rec of group.records) {
          if (rec._isDeceasedRow) {
             const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
             const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
             const deceasedCell = `background-color: #262626; color: #ffffff; border: 1px solid #ffffff;`;
             html += `<tr style="height: ${ROW_H}; background-color: #262626; color: #ffffff;">`;
             html += renderCell(dStr, deceasedCell, false);
             for (let c = 0; c < 13; c++) {
                 html += renderCell('—', deceasedCell, false);
             }
             html += renderCell('إنا لله وإنا إليه راجعون', `${deceasedCell} font-family: 'Amiri', 'Cairo', serif;`, false);
             html += `</tr>`;
             continue;
          }
          if (rec._isDetachedRow) {
             const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
             const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
             const detCell = `background-color: #f1f5f9; color: #334155; border: 1px solid #cbd5e1;`;
             html += `<tr style="height: ${ROW_H}; background-color: #f1f5f9; color: #334155;">`;
             html += renderCell(dStr, detCell, false);
             for (let c = 0; c < 12; c++) {
                 html += renderCell('—', detCell, false);
             }
             html += renderCell(rec.detachedLabel || 'معفى إدارياً', `${detCell} color: #1e40af;`, false);
             html += renderCell('معفى من البصمة', detCell, false);
             html += `</tr>`;
             continue;
          }
          if (rec._isPadding) {
             html += `<tr style="height: ${ROW_H};">`;
             for(let c=0; c<15; c++) {
                 html += renderCell('&nbsp;');
             }
             html += `</tr>`;
             continue;
          }
          const dateStrRaw = rec._projectedDateKey
            ? `${rec._projectedDateKey}T12:00:00`
            : (rec.check_in || rec.check_out || new Date(year, month - 1, 1).toISOString());
          const dateObj = parseISO(dateStrRaw);
          const dateStr = format(dateObj, 'EEEE dd/MM/yyyy', { locale: arSA });
          const scheduleId = group.employee?.work_schedule_id || rec.work_schedule_id;
          const shiftInfo = getShiftInfo(scheduleId, dateStrRaw, group.employee?.id);
          const dayType = getDayTypeStr(dateObj, shiftInfo.schedule);
          
          if (rec._isEmpty) {
             const isLeaveDay = rec.status === 'leave';
             const dateStrKey = format(dateObj, 'yyyy-MM-dd');
             const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
             const dayDutyItem = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
             const dayTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey));

             const statusResult = getTimesheetDayStatus({
               rec,
               dayType,
               currentDateObj: dateObj,
               shiftInfo,
               deficitMins: 0,
               dayLeave: isLeaveDay ? (dayLeaveItem || { leave_type: rec.leave_type || 'regular' }) : undefined,
               dayDuty: dayDutyItem,
               timeLeaves: dayTimeLeaves
             });

             const smartNotes = getTimesheetSmartNotes({
               rec,
               dayType,
               currentDateObj: dateObj,
               shiftInfo,
               netMins: 0,
               deficitMins: 0,
               overtimeMins: 0,
               dayLeave: isLeaveDay ? (dayLeaveItem || { leave_type: rec.leave_type || 'regular' }) : undefined,
               dayDuty: dayDutyItem,
               timeLeaves: dayTimeLeaves
             });

             html += `<tr style="height: ${ROW_H};">`;
             html += renderCell(dateStr);
             html += renderCell(dayType);
             html += renderCell('--');
             html += renderCell(shiftInfo.label);
             html += renderCell('--:--', isLeaveDay ? 'color: #ea580c; font-weight: bold;' : '', true);
             html += renderCell('--:--', '', true);
             html += renderCell('--:--', '', true);
             html += renderCell('--:--', '', true);
             html += renderCell('--:--', '', true);
             html += renderCell('--:--', isLeaveDay ? 'color: #ea580c; font-weight: bold;' : '', true);
             html += renderCell('--', '', true);
             html += renderCell('--', '', true);
             html += renderCell('--', '', true);
             html += renderCell(statusResult.text, statusResult.style);
             html += renderCell(smartNotes, isLeaveDay ? 'color: #ea580c; font-weight: bold;' : 'color: #999;');
             html += `</tr>`;
             continue;
          }
          const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
          const inTime = rec.check_in ? format(parseISO(rec.check_in), 'HH:mm') : '--:--';
          const isPastDay = dateObj.toDateString() !== new Date().toDateString();
          const isDocOrAbsent = Boolean(rec._audit?.isDocumentaryOnly || rec._audit?.allScheduledShiftsAbsent || rec._audit?.handoverValid || rec._audit?.handoverPending);
          const isShiftEndDutyRec = isShiftEndDuty(rec._dayDuty);
          const isForgotCheckout = !rec.check_out && isPastDay && rec.check_in && !isRestOrHoliday && !rec._midnightVerifiedOnNextDay && !isDocOrAbsent && !isShiftEndDutyRec;
          
          const expectedCheckout = shiftInfo.expectedOut;
          const expectedCheckin = shiftInfo.expectedIn;
          
          const outTime = rec.check_out 
            ? format(parseISO(rec.check_out), 'HH:mm') 
            : (isForgotCheckout ? expectedCheckout : '--:--');

          const scheduleName = shiftInfo.label;

          const leaveOutStr = rec.time_leave_out ? format(parseISO(rec.time_leave_out), 'HH:mm') : '--:--';
          const leaveReturnStr = rec.time_leave_return ? format(parseISO(rec.time_leave_return), 'HH:mm') : '--:--';
          const leaveOut2Str = rec.time_leave_out_2 ? format(parseISO(rec.time_leave_out_2), 'HH:mm') : '--:--';
          const leaveReturn2Str = rec.time_leave_return_2 ? format(parseISO(rec.time_leave_return_2), 'HH:mm') : '--:--';
          
          const isShiftExtension = Boolean(rec.notes && (
            rec.notes.includes('انصراف خفارة ممتدة') || 
            rec.notes.includes('امتداد شفت ليلة الأمس') ||
            rec.notes.includes('خفارة ممتدة')
          ));
          const shiftKind = shiftInfo.isRoster ? 'shift' : 'morning';
          const netMins = computeWorkedMinutes(rec, undefined, expectedCheckout, shiftKind);
          const deficitMins = isRestOrHoliday ? (rec._audit?.handoverEarlyMins || 0) : computeDeficitMinutes(rec, expectedCheckin, expectedCheckout, shiftInfo.graceMinutes, shiftInfo.earlyLeaveEnd);
          const overtimeMins = (isRestOrHoliday && !isShiftExtension && !isDocOrAbsent) ? netMins : computeOvertimeMinutes(rec, expectedCheckin, expectedCheckout, shiftKind);
          
          // Verification logic
          let verifyMethod = 'يدوي';
          if (needsFaceReview(rec)) verifyMethod = 'مراجعة صورة';
          else if (rec.check_in_snapshot_url) verifyMethod = 'وجه';
          else if (rec.check_in_location) verifyMethod = 'موقع';
          else if (rec.is_auto_check_out) verifyMethod = 'تلقائي';
          

          // ─── تكامل الإجازات: يوم إجازة أدى فيه الموظف دواماً → عرض الأوقات بالبرتقالي ───
          const isLeaveOvertimeDay = hasLeaveOvertimeNote(rec.notes);
          const leaveOvertimeColor = 'color: #ea580c; font-weight: bold;';
          const isVirtualOut = rec.check_out_is_virtual || rec._isMidnightVirtual || rec._audit?.isVirtualHandoverOut;
          const isVirtualIn = rec.notes?.includes('دخول اولي افتراضي') || rec.notes?.includes('دخول أولي افتراضي');
          const isEarlyOut = Boolean(
            rec._audit?.handoverEarlyMins > 0 ||
            rec._audit?.shiftEarlyOutMins > 0 ||
            (!isShiftEndDutyRec && !isDocOrAbsent && !shiftInfo.isRoster && rec.check_out && !isVirtualOut && !isRestOrHoliday && (
              parseISO(rec.check_out).getHours() * 60 + parseISO(rec.check_out).getMinutes() < parseTimeToMinutes(shiftInfo.earlyLeaveEnd, 14 * 60 + 30)
            ))
          );
          const isOvertimePending = Boolean(
            rec.notes?.includes('ساعات إضافية غير معتمدة')
          );

          const outTimeColor = (isForgotCheckout || isVirtualOut || isEarlyOut || isOvertimePending) ? 'color: #e11d48; font-weight: bold;' : '';
          const isActualLateIn = !isDocOrAbsent && !isRestOrHoliday && (
            shiftInfo.isRoster
              ? Boolean(rec._audit?.morningLateMins > 0 || rec._audit?.eveningLateMins > 0 || rec._audit?.nightLateMins > 0)
              : (rec.status === 'late' || isVirtualIn)
          );
          const inTimeColor = isActualLateIn ? 'color: #e11d48; font-weight: bold;' : '';
          const deficitColor = deficitMins > 0 ? 'color: #e11d48; font-weight: bold;' : '';
          const overtimeColor = overtimeMins > 0 ? 'color: #059669; font-weight: bold;' : '';
          
          const dateStrKey = format(dateObj, 'yyyy-MM-dd');
          const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
          const dayDutyItem = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
          const dayTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey));

          const statusResult = getTimesheetDayStatus({
            rec,
            dayType,
            currentDateObj: dateObj,
            shiftInfo,
            deficitMins,
            dayLeave: dayLeaveItem,
            dayDuty: dayDutyItem,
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
            dayDuty: dayDutyItem,
            timeLeaves: dayTimeLeaves
          });

          const isOutsideLocation = smartNotes.includes('خارج موقع') || (rec.notes && rec.notes.includes('خارج موقع'));
          const notesStyle = (isVirtualIn || isVirtualOut || isOutsideLocation || smartNotes.includes('بصمة افتراضية'))
            ? 'font-size: 7.5px; color: #e11d48; font-weight: bold;'
            : smartNotes.includes('⚠️')
            ? 'font-size: 7.5px; color: #ea580c; font-weight: bold;'
            : 'font-size: 7.5px;';

          html += `
            <tr style="height: ${ROW_H};">
              ${renderCell(dateStr)}
              ${renderCell((isShiftExtension && dayType === 'استراحة') ? 'استراحة (خفارة ممتدة)' : dayType)}
              ${renderCell(verifyMethod)}
              ${renderCell(scheduleName)}

              ${renderCell(inTime, isLeaveOvertimeDay ? leaveOvertimeColor : inTimeColor, true)}
              ${renderCell(leaveOutStr, '', true)}
              ${renderCell(leaveReturnStr, '', true)}
              ${renderCell(leaveOut2Str, '', true)}
              ${renderCell(leaveReturn2Str, '', true)}
              ${renderCell(outTime, isLeaveOvertimeDay ? leaveOvertimeColor : outTimeColor, true)}
              ${renderCell(formatDurationDot(netMins), isLeaveOvertimeDay ? leaveOvertimeColor : '', true)}
              ${renderCell(deficitMins > 0 ? formatDurationDot(deficitMins) : '--', deficitColor, true)}
              ${renderCell(overtimeMins > 0 ? formatDurationDot(overtimeMins) : '--', isLeaveOvertimeDay ? leaveOvertimeColor : overtimeColor, true)}
              ${renderCell(statusResult.text, statusResult.style)}
              ${renderCell(smartNotes, notesStyle)}
            </tr>
          `;
        }

        html += `
                <tr style="background-color: #f8fafc; font-weight: bold;">
                  <td colspan="15" style="padding: 4px; border: 1px solid #d1d5db; text-align: left; color: #334155;">
                    إجمالي الصافي: ${formatDurationDot(group.totalWorkMins)} | 
                    إجمالي النقص: ${formatDurationDot(group.totalDeficit)} | 
                    إجمالي الإضافي: ${formatDurationDot(group.totalOvertime)} | 
                    تأخير: ${group.lateCount} | غياب: ${group.absenceCount} | إجازات: ${group.leaveCount}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        `;
        return html;
      };

      // ===== مسار الدفعة الكبيرة (أكثر من موظف واحد) =====
      // السبب الجذري للصفحات البيضاء سابقاً: html2pdf يرسم المستند كله في كانفس واحد ضخم،
      // والكانفس في المتصفح له حدود قصوى (نحو 268 مليون بكسل مساحةً وطول <= 32767px).
      // 355 موظفاً = كانفس بنحو 983 مليون بكسل → فشل تخصيص صامت → كانفس فارغ → صفحات بيضاء.
      // الحل: html2canvas لكل موظف على حدة (كانفس ~3 ملايين بكسل فقط) + بناء PDF مباشرة بـ jsPDF.
      if (groupedData.length > 1) {
        const [{ jsPDF: JsPDF }, html2canvasMod] = await Promise.all([
          import('jspdf'),
          import('html2canvas'),
        ]);
        const html2canvas: (el: HTMLElement, opts?: Record<string, unknown>) => Promise<HTMLCanvasElement> =
          (html2canvasMod as any).default ?? html2canvasMod;

        const pdf = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
        const pageW = pdf.internal.pageSize.getWidth();
        const pageH = pdf.internal.pageSize.getHeight();
        const margin = 5;
        const contentW = pageW - margin * 2;
        const contentH = pageH - margin * 2;

        // حاوية مخفية خارج الشاشة بنفس عرض windowWidth المعتمد سابقاً (1050px)
        const holder = document.createElement('div');
        holder.setAttribute('dir', 'rtl');
        holder.style.cssText = 'position: absolute; top: 0; left: -11000px; width: 1050px; background: #ffffff; margin: 0;';
        document.body.appendChild(holder);

        // ─── إصلاح التباطؤ التصاعدي (كان 5 ثوانٍ للموظف الأول → 3 دقائق عند الموظف 250) ───
        // السبب الجذري 1 (الأهم — تسرب ذاكرة): كل موظف يخصص كانفس بظهر ~12MB، والمتصفح
        //   يؤجل تحرير الظهور حتى GC، فتتراكم غيغابايتات عند مئات الموظفين → اختناق GC
        //   وتباطؤ تصاعدي وتجمد شبه كامل. العلاج: تصفير width/height بعد كل استخدام =
        //   تحرير فوري وحتمي لظهر الكانفس (لا ننتظر GC إطلاقاً).
        // السبب 2 (كلفة ثابتة عالية): html2canvas يستنسخ كامل مستند الصفحة (واجهة التطبيق
        //   بجداولها الضخمة) في كل استدعاء. العلاج: ignoreElements لاستنساخ holder وسلسلة
        //   أسلافه فقط → زمن ثابت ومنخفض لكل موظف.
        // السبب 3 (كلفة مخفية في jsPDF): addImage بلا alias يجعل jsPDF يحسب hash حرفاً
        //   بحرف على نص base64 كامل (~1MB) لكل صورة. العلاج: alias فريد قصير لكل صفحة.
        const keepForClone = new Set<Element>([
          document.documentElement, document.head, document.body, holder,
        ]);
        const ignoreExceptHolder = (el: Element) =>
          !(keepForClone.has(el) || holder.contains(el));

        // ─── إعدادات ضغط مخرجات الدفعة الكبيرة ───
        // المشكلة: 355 صفحة × 718KB (scale 2 + جودة 0.98) = 255MB.
        // الحل المعتمد: scale 1.6 (≈149DPI بدل 186) + جودة JPEG 0.85 → متوقع ~50MB (خفض ~80%)
        // مع بقاء النص حاداً: يُرسم vector عند 1.6×، و0.85 لا تُحدث تشوهات على النصوص.
        // (خفض الجودة وحدها إلى 0.80 مع scale 2 يُشوّه حروف 8.5px — مجرّب ومرفوض).
        // لتعديل الحساسية مستقبلاً: غيّر هذين الرقمين فقط (أعلى = أجود وأكبر حجماً).
        const EXPORT_SCALE = 1.6;
        const EXPORT_JPEG_QUALITY = 0.85;

        const total = groupedData.length;
        const t0 = performance.now();
        // مؤشر تقدم في عنوان التبويبة: يستمر بالتحديث أثناء عمل التبويبة بالخلفية
        // (وسيلة التحقق الرئيسية أن التصدير لم يتجمد عند مغادرة التبويبة)
        const prevTitle = document.title;

        try {
          for (let i = 0; i < total; i++) {
            const recStart = performance.now();
            const group = groupedData[i];
            toast.loading(
              `جاري التصدير: الموظف ${i + 1} من ${total} — ${group.employee.full_name}`,
              { id: toastId }
            );
            document.title = `تصدير PDF: ${i + 1}/${total}`;

            // 0 = بلا فاصل صفحات (كل موظف يُرسم وحده ويبدأ صفحة PDF جديدة أدناه)
            // ملاحظة: لا يوجد أي استعلام قاعدة بيانات داخل الحلقة — كل البيانات مقروءة
            // مسبقاً في groupedData (جلب واحد قبل التصدير، وSupabase بلا اتصالات دائمة)
            holder.innerHTML = buildEmployeeHtml(group, 0);

            // انتظار استقرار التخطيط قبل الالتقاط (آمن للخلفية — انظر settleFrames)
            await settleFrames();

            const canvas = await html2canvas(holder, {
              scale: EXPORT_SCALE,
              useCORS: true,
              logging: false,
              backgroundColor: '#ffffff',
              windowWidth: 1050,
              // استنساخ holder فقط دون واجهة التطبيق → ثبات زمن كل موظف
              ignoreElements: ignoreExceptHolder,
            });

            // إضافة الكانفس للـPDF مع تقطيعه إن تجاوز صفحة (نادر — التصميم يتسع بصفحة واحدة)
            const pxPerMm = canvas.width / contentW;
            const sliceHpx = Math.floor(contentH * pxPerMm);
            let y = 0;
            let sliceIdx = 0;
            while (y < canvas.height) {
              const h = Math.min(sliceHpx, canvas.height - y);
              let pageCanvas: HTMLCanvasElement = canvas;
              let isTempSlice = false;
              if (h < canvas.height) {
                pageCanvas = document.createElement('canvas');
                pageCanvas.width = canvas.width;
                pageCanvas.height = h;
                pageCanvas.getContext('2d')!.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
                isTempSlice = true;
              }
              if (!(y === 0 && i === 0)) pdf.addPage('a4', 'landscape');
              pdf.addImage(
                pageCanvas.toDataURL('image/jpeg', EXPORT_JPEG_QUALITY),
                'JPEG',
                margin,
                margin,
                contentW,
                h / pxPerMm,
                `emp${i}_p${sliceIdx}`,
                'FAST'
              );
              // تحرير فوري لأي شريحة مؤقتة
              if (isTempSlice) { pageCanvas.width = 0; pageCanvas.height = 0; }
              y += h;
              sliceIdx++;
            }

            // تحرير فوري وحتمي لظهر الكانفس الرئيسي (~12MB) — جوهر إصلاح التسرب
            canvas.width = 0;
            canvas.height = 0;
            holder.innerHTML = '';

            // إتاحة حلقة الأحداث بين الموظفين: واجهة سلسة + فرصة GC.
            // في الخلفية: إيقافة مهذبة 600ms تخفف الضغط عن المعالج كي لا يتباطأ
            // التطبيق/النظام أثناء استمرار التصدير خلفياً (انظر pauseBackground).
            if (document.hidden) await pauseBackground(600);
            else await yieldTask();

            // قياس زمن كل سجل (Console) للتحقق من ثبات الأداء عبر كامل العملية
            const perRec = ((performance.now() - recStart) / 1000).toFixed(1);
            const elapsedMin = ((performance.now() - t0) / 60000).toFixed(1);
            console.info(`[تصدير PDF] موظف ${i + 1}/${total}: ${perRec} ث | إجمالي منذ البداية: ${elapsedMin} د`);
          }
        } finally {
          document.body.removeChild(holder);
          document.title = prevTitle;
        }

        // ترقيم الصفحات بنفس أسلوب المسار الآخر
        const totalPages = pdf.getNumberOfPages();
        for (let p = 1; p <= totalPages; p++) {
          pdf.setPage(p);
          pdf.setFontSize(10);
          pdf.setTextColor(100);
          pdf.text(`${p} / ${totalPages}`, pageW / 2, pageH - 5, { align: 'center' });
        }

        await pdf.save(`جدول_الحضور_والانصراف_${month}_${year}.pdf`);
        toast.success('تم تصدير الملف بنجاح', { id: toastId });
        return;
      }

      // ===== مسار الموظف الواحد: html2pdf كما هو — مثبت ويعمل 100% =====
      let html = `
        <div style="direction: rtl; font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, sans-serif; color: black; background: white; width: 1030px; margin: 0 auto; padding: 0 10px; box-sizing: border-box;">
      `;

      for (let i = 0; i < groupedData.length; i++) {
        html += buildEmployeeHtml(groupedData[i], i);
      }

      html += `</div>`;

      const opt = {
          margin: [5, 5, 5, 5] as [number, number, number, number], // mm (top, left, bottom, right)
          filename: `جدول_الحضور_والانصراف_${month}_${year}.pdf`,
          image: { type: 'jpeg' as const, quality: 0.98 },
          html2canvas: {
              scale: 2,
              useCORS: true,
              logging: false,
              windowWidth: 1050
          },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' as const },
          enableLinks: true,
          pagebreak: { mode: ['css', 'legacy'], avoid: 'tr' }
      };

      const html2pdf = (await import('html2pdf.js')).default;
      // نمط Worker: الاحتفاظ بمرجع السلسلة قبل await — لأن await على .then()
      // يُعيد Promise<void> يفقد توابع الـWorker مثل .save() (خطأ TS2339)
      const worker = html2pdf().set(opt).from(html).toPdf();
      const pdf: any = await worker.get('pdf');
      const totalPages = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        pdf.setFontSize(10);
        pdf.setTextColor(100);
        pdf.text(
          `${i} / ${totalPages}`,
          pdf.internal.pageSize.getWidth() / 2,
          pdf.internal.pageSize.getHeight() - 5,
          { align: 'center' }
        );
      }
      await worker.save();

      toast.success('تم تصدير الملف بنجاح', { id: toastId });
    } catch (err: any) {
      console.error('Export Error:', err);
      toast.error('فشل تصدير الملف: ' + err.message, { id: toastId });
    }
  };

  // تصدير PDF لموظف واحد — بدون أي صور (خصوصية التقارير الورقية بعد الطباعة):
  // الصور تبقى حصرية لعرض الشاشة في واجهة المشرف (جدول التقارير المتقدمة + المعرض المطوي).
  const exportSingleEmployee = async (e: React.MouseEvent, targetGroup: any) => {
    e.stopPropagation();
    if (workSchedules.length === 0) {
      toast.error('جداول الدوام غير محمّلة بعد — جاري إعادة التحميل، يرجى المحاولة بعد ثوانٍ');
      loadFilters();
      return;
    }
    const toastId = toast.loading('جاري تجهيز التقرير كـ PDF... يرجى الانتظار');

    try {
      const printDate = new Date().toLocaleDateString('en-GB', { calendar: 'gregory', timeZone: 'Asia/Baghdad' });

      let html = `
        <div style="direction: rtl; font-family: 'Cairo', 'Tajawal', 'Segoe UI', Tahoma, sans-serif; color: black; background: white; width: 1030px; margin: 0 auto; padding: 0 10px; box-sizing: border-box;">
      `;

      const group = targetGroup;
      html += `
        <div style="page-break-inside: avoid; margin-bottom: 20px;">
          <div style="text-align: center; margin-bottom: 15px; border-bottom: 2px solid #1e293b; padding-bottom: 10px;">
            <h2 style="margin: 0; font-size: 20px; color: #0f172a;">تقرير البصمة لـ ${group.employee.full_name} لشهر ${month} / ${year}</h2>
            <p style="margin: 5px 0 0 0; font-size: 12px; color: #64748b;">تاريخ الطباعة: ${printDate}</p>
          </div>
          
          <table style="width: 100%; border-collapse: collapse; font-size: 10px; text-align: center;">
            <thead style="background-color: #f1f5f9; font-weight: bold; color: #334155;">
              <tr>
                <th style="padding: 2px; border: 1px solid #d1d5db;">التاريخ</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">نوع اليوم</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">التحقق</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">الدوام</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">دخول</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">إثبات 1</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">إثبات 2</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">إثبات 3</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">إثبات 4</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">خروج</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">الصافي</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">النقص</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">الإضافي</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">الحالة</th>
                <th style="padding: 2px; border: 1px solid #d1d5db;">ملاحظات</th>
              </tr>
            </thead>
            <tbody>
      `;

      const numStyle = `font-family: 'Courier New', Courier, monospace; font-size: 8.5px; font-weight: bold; letter-spacing: 0.3px;`;
      const textStyle = `font-family: Arial, 'Segoe UI', Tahoma, sans-serif; font-size: 8.5px; font-weight: bold;`;

      for (let j = 0; j < group.records.length; j++) {
        const rec = group.records[j];
        if (rec._isDeceasedRow) {
          const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
          const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
          const tdDeceased = `padding: 1px 2px; border: 1px solid #ffffff; height: 16px; vertical-align: middle; background-color: #262626; color: #ffffff; ${textStyle}`;
          html += `
            <tr style="background-color: #262626; color: #ffffff;">
              <td style="${tdDeceased}">${dStr}</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased}">—</td>
              <td style="${tdDeceased} font-family: 'Amiri', 'Cairo', serif;">إنا لله وإنا إليه راجعون</td>
            </tr>
          `;
          continue;
        }
        if (rec._isDetachedRow) {
          const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
          const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
          const tdDetached = `padding: 1px 2px; border: 1px solid #cbd5e1; height: 16px; vertical-align: middle; background-color: #f1f5f9; color: #334155; ${textStyle}`;
          html += `
            <tr style="background-color: #f1f5f9; color: #334155;">
              <td style="${tdDetached}">${dStr}</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached}">—</td>
              <td style="${tdDetached} color: #1e40af;">${rec.detachedLabel || 'معفى إدارياً'}</td>
              <td style="${tdDetached}">معفى من البصمة</td>
            </tr>
          `;
          continue;
        }
        if (rec._isPadding) continue;

        const tdStyle = `padding: 1px 2px; border: 1px solid #d1d5db; height: 16px; vertical-align: middle; ${textStyle}`;
        const tdNumStyle = `padding: 1px 2px; border: 1px solid #d1d5db; height: 16px; vertical-align: middle; ${numStyle}`;
        
        const dateStrRaw = rec._projectedDateKey
          ? `${rec._projectedDateKey}T12:00:00`
          : (rec.check_in || rec.check_out || new Date(year, month - 1, j + 1).toISOString());
        const dateObj = parseISO(dateStrRaw);
        const dateStr = format(dateObj, 'EEEE dd/MM/yyyy', { locale: arSA });
        const scheduleId = group.employee?.work_schedule_id || rec.work_schedule_id;
        const shiftInfo = getShiftInfo(scheduleId, dateStrRaw, group.employee?.id);
        const dayType = getDayTypeStr(dateObj, shiftInfo.schedule);

        if (rec._isEmpty) {
            const isWorking = dayType === 'يوم عمل';
            const isLeaveDay = rec.status === 'leave';
            const dateStrKey = format(dateObj, 'yyyy-MM-dd');
            const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
            const dayDutyItem = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
            const dayTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey));

            const statusResult = getTimesheetDayStatus({
              rec,
              dayType,
              currentDateObj: dateObj,
              shiftInfo,
              deficitMins: 0,
              dayLeave: isLeaveDay ? (dayLeaveItem || { leave_type: rec.leave_type || 'regular' }) : undefined,
              dayDuty: dayDutyItem,
              timeLeaves: dayTimeLeaves
            });

            const smartNotes = getTimesheetSmartNotes({
              rec,
              dayType,
              currentDateObj: dateObj,
              shiftInfo,
              netMins: 0,
              deficitMins: 0,
              overtimeMins: 0,
              dayLeave: isLeaveDay ? (dayLeaveItem || { leave_type: rec.leave_type || 'regular' }) : undefined,
              dayDuty: dayDutyItem,
              timeLeaves: dayTimeLeaves
            });

            html += `<tr style="border-bottom: 1px solid #e5e7eb; background-color: ${isWorking && !isLeaveDay ? '#fef2f2' : '#f8fafc'};">`;
            html += `<td style="${tdStyle} white-space: nowrap;">${dateStr}</td>`;
            html += `<td style="${tdStyle}">${isLeaveDay ? '<span style="color: #ea580c; font-weight: bold;">إجازة</span>' : dayType}</td>`;
            html += `<td style="${tdStyle}">--</td>`;
            html += `<td style="${tdStyle}">${shiftInfo.label}</td>`;
            html += `<td style="${tdNumStyle} ${isWorking && !isLeaveDay ? 'color: #e11d48;' : isLeaveDay ? 'color: #ea580c; font-weight: bold;' : ''}">--:--</td>`;
            html += `<td style="${tdNumStyle}">--:--</td>`;
            html += `<td style="${tdNumStyle}">--:--</td>`;
            html += `<td style="${tdNumStyle}">--:--</td>`;
            html += `<td style="${tdNumStyle}">--:--</td>`;
            html += `<td style="${tdNumStyle} ${isWorking && !isLeaveDay ? 'color: #e11d48;' : isLeaveDay ? 'color: #ea580c; font-weight: bold;' : ''}">--:--</td>`;
            html += `<td style="${tdNumStyle}">--</td>`;
            html += `<td style="${tdNumStyle}">--</td>`;
            html += `<td style="${tdNumStyle}">--</td>`;
            html += `<td style="${tdStyle} ${statusResult.style}">${statusResult.text}</td>`;
            html += `<td style="${tdStyle} font-size: 8px; ${isLeaveDay ? 'color: #ea580c; font-weight: bold;' : ''}">${smartNotes}</td>`;
            html += `</tr>`;
            continue;
        }
        
        const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
        const inTime = rec.check_in ? format(parseISO(rec.check_in), 'HH:mm') : '--:--';
        const isPastDay = dateObj.toDateString() !== new Date().toDateString();
        const isDocOrAbsent = Boolean(rec._audit?.isDocumentaryOnly || rec._audit?.allScheduledShiftsAbsent || rec._audit?.handoverValid || rec._audit?.handoverPending);
        const isShiftEndDutyBatch = isShiftEndDuty(rec._dayDuty);
        const isForgotCheckout = !rec.check_out && isPastDay && rec.check_in && !isRestOrHoliday && !rec._midnightVerifiedOnNextDay && !isDocOrAbsent && !isShiftEndDutyBatch;
        
        const expectedCheckout = shiftInfo.expectedOut;
        const expectedCheckin = shiftInfo.expectedIn;
        
        const outTime = rec.check_out 
          ? format(parseISO(rec.check_out), 'HH:mm') 
          : (isForgotCheckout ? expectedCheckout : '--:--');

        const scheduleName = shiftInfo.label;

        const leaveOutStr = rec.time_leave_out ? format(parseISO(rec.time_leave_out), 'HH:mm') : '--:--';
        const leaveReturnStr = rec.time_leave_return ? format(parseISO(rec.time_leave_return), 'HH:mm') : '--:--';
        const leaveOut2Str = rec.time_leave_out_2 ? format(parseISO(rec.time_leave_out_2), 'HH:mm') : '--:--';
        const leaveReturn2Str = rec.time_leave_return_2 ? format(parseISO(rec.time_leave_return_2), 'HH:mm') : '--:--';
        
        const isShiftExtension = Boolean(rec.notes && (
          rec.notes.includes('انصراف خفارة ممتدة') || 
          rec.notes.includes('امتداد شفت ليلة الأمس') ||
          rec.notes.includes('خفارة ممتدة')
        ));
        const shiftKind = shiftInfo.isRoster ? 'shift' : 'morning';
        const netMins = computeWorkedMinutes(rec, undefined, expectedCheckout, shiftKind);
        const deficitMins = isRestOrHoliday ? (rec._audit?.handoverEarlyMins || 0) : computeDeficitMinutes(rec, expectedCheckin, expectedCheckout, shiftInfo.graceMinutes, shiftInfo.earlyLeaveEnd);
        const overtimeMins = (isRestOrHoliday && !isShiftExtension && !isDocOrAbsent) ? netMins : computeOvertimeMinutes(rec, expectedCheckin, expectedCheckout, shiftKind);
        
        let verifyMethod = 'يدوي';
        if (needsFaceReview(rec)) verifyMethod = 'مراجعة صورة';
        else if (rec.check_in_snapshot_url) verifyMethod = 'وجه';
        else if (rec.check_in_location) verifyMethod = 'موقع';
        else if (rec.is_auto_check_out) verifyMethod = 'تلقائي';

        const isVirtualOut = rec.check_out_is_virtual || rec._isMidnightVirtual || rec._audit?.isVirtualHandoverOut;
        const isVirtualIn = rec.notes?.includes('دخول اولي افتراضي') || rec.notes?.includes('دخول أولي افتراضي');
        const isEarlyOut = Boolean(
          rec._audit?.handoverEarlyMins > 0 ||
          rec._audit?.shiftEarlyOutMins > 0 ||
          (!isShiftEndDutyBatch && !isDocOrAbsent && !shiftInfo.isRoster && rec.check_out && !isVirtualOut && !isRestOrHoliday && (
            parseISO(rec.check_out).getHours() * 60 + parseISO(rec.check_out).getMinutes() < parseTimeToMinutes(shiftInfo.earlyLeaveEnd, 14 * 60 + 30)
          ))
        );
        const isOvertimePending = Boolean(
          rec.notes?.includes('ساعات إضافية غير معتمدة')
        );

        const outTimeColor = (isForgotCheckout || isVirtualOut || isEarlyOut || isOvertimePending) ? 'color: #e11d48; font-weight: bold;' : '';
        const isActualLateIn = !isDocOrAbsent && !isRestOrHoliday && (
          shiftInfo.isRoster
            ? Boolean(rec._audit?.morningLateMins > 0 || rec._audit?.eveningLateMins > 0 || rec._audit?.nightLateMins > 0)
            : (rec.status === 'late' || isVirtualIn)
        );
        const inTimeColor = isActualLateIn ? 'color: #e11d48; font-weight: bold;' : '';
        const deficitColor = deficitMins > 0 ? 'color: #e11d48; font-weight: bold;' : '';
        const overtimeColor = overtimeMins > 0 ? 'color: #059669; font-weight: bold;' : '';
        
        const dateStrKey = format(dateObj, 'yyyy-MM-dd');
        const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
        const dayDutyItem = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
        const dayTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey));

        const statusResult = getTimesheetDayStatus({
          rec,
          dayType,
          currentDateObj: dateObj,
          shiftInfo,
          deficitMins,
          dayLeave: dayLeaveItem,
          dayDuty: dayDutyItem,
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
          dayDuty: dayDutyItem,
          timeLeaves: dayTimeLeaves
        });

        html += `
          <tr style="border-bottom: 1px solid #e5e7eb;">
            <td style="${tdStyle} white-space: nowrap;">${dateStr}</td>
            <td style="${tdStyle}">${(isShiftExtension && dayType === 'استراحة') ? 'استراحة (خفارة ممتدة)' : dayType}</td>
            <td style="${tdStyle}">${verifyMethod}</td>
            <td style="${tdStyle}">${scheduleName}</td>
            <td style="${tdNumStyle} ${inTimeColor}">${inTime}</td>
            <td style="${tdNumStyle}">${leaveOutStr}</td>
            <td style="${tdNumStyle}">${leaveReturnStr}</td>
            <td style="${tdNumStyle}">${leaveOut2Str}</td>
            <td style="${tdNumStyle}">${leaveReturn2Str}</td>
            <td style="${tdNumStyle} ${outTimeColor}">${outTime}</td>
            <td style="${tdNumStyle}">${formatDurationDot(netMins)}</td>
            <td style="${tdNumStyle} ${deficitColor}">${deficitMins > 0 ? formatDurationDot(deficitMins) : '--'}</td>
            <td style="${tdNumStyle} ${overtimeColor}">${overtimeMins > 0 ? formatDurationDot(overtimeMins) : '--'}</td>
            <td style="${tdStyle} ${statusResult.style}">${statusResult.text}</td>
            <td style="${tdStyle} font-size: 8px; ${(isVirtualIn || isVirtualOut || (smartNotes && smartNotes.includes('خارج موقع')) || (rec.notes && rec.notes.includes('خارج موقع'))) ? 'color: #e11d48; font-weight: bold;' : ''}">${smartNotes}</td>
          </tr>
        `;
      }

      html += `
              <tr style="background-color: #f8fafc; font-weight: bold;">
                <td colspan="15" style="padding: 4px; border: 1px solid #d1d5db; text-align: left; color: #334155;">
                  إجمالي الصافي: ${formatDurationDot(group.totalWorkMins)} | 
                  إجمالي النقص: ${formatDurationDot(group.totalDeficit)} | 
                  إجمالي الإضافي: ${formatDurationDot(group.totalOvertime)} | 
                  تأخير: ${group.lateCount} | غياب: ${group.absenceCount} | إجازات: ${group.leaveCount}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      `;

      html += `</div>`;

      const opt = {
          margin: [5, 5, 5, 5] as [number, number, number, number],
          filename: `جدول_حضور_${group.employee.full_name}_${month}_${year}.pdf`,
          image: { type: 'jpeg' as const, quality: 0.98 },
          html2canvas: {
              scale: 2,
              useCORS: true,
              logging: false,
              windowWidth: 1050
          },
          jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' as const },
          pagebreak: { mode: ['css', 'legacy'], avoid: 'tr' }
      };

      const html2pdf = (await import('html2pdf.js')).default;
      // نمط Worker: الاحتفاظ بمرجع السلسلة قبل await — لأن await على .then()
      // يُعيد Promise<void> يفقد توابع الـWorker مثل .save() (خطأ TS2339)
      const worker = html2pdf().set(opt).from(html).toPdf();
      const pdf: any = await worker.get('pdf');
      const totalPages = pdf.internal.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        pdf.setFontSize(10);
        pdf.setTextColor(100);
        pdf.text(
          `${i} / ${totalPages}`,
          pdf.internal.pageSize.getWidth() / 2,
          pdf.internal.pageSize.getHeight() - 5,
          { align: 'center' }
        );
      }
      await worker.save();

      toast.success('تم تصدير الملف بنجاح', { id: toastId });
    } catch (err: any) {
      console.error('Export Error:', err);
      toast.error('فشل تصدير الملف: ' + err.message, { id: toastId });
    }
  };



  return (
    <div className="space-y-2.5">
      {/* Header & Filters — تصميم مضغوط بدون فراغات */}
      <div className="bg-white dark:bg-slate-800 p-2.5 sm:p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm space-y-2">
        {/* Row 1: حقل الشهر والسنة المدمج + كل الأقسام في سطر واحد (تم حذف المحافظة لاختصار المساحة) */}
        <div className="grid grid-cols-2 gap-2 w-full">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-0.5">الشهر والسنة</label>
            <input
              type="month"
              value={`${year}-${String(month).padStart(2, '0')}`}
              onChange={e => {
                const val = e.target.value;
                if (!val) return;
                const [y, m] = val.split('-').map(Number);
                if (y && m) {
                  setYear(y);
                  setMonth(m);
                }
              }}
              className="w-full h-9 bg-slate-50 border border-slate-200 dark:bg-slate-900 dark:border-slate-700 rounded-xl px-2 sm:px-3 text-xs sm:text-sm outline-none dark:text-white font-bold cursor-pointer"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-0.5">القسم</label>
            <select 
              value={departmentId} 
              onChange={e => setDepartmentId(e.target.value)} 
              className="w-full h-9 bg-slate-50 border border-slate-200 dark:bg-slate-900 dark:border-slate-700 rounded-xl px-2 sm:px-3 text-xs sm:text-sm outline-none dark:text-white truncate font-medium"
            >
              <option value="all">كل الأقسام</option>
              {departments.map(dep => (
                <option key={dep.id} value={dep.id}>{dep.name}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: شريط البحث عن الموظف بعرض السطر بالكامل */}
        <div className="w-full">
          <TimesheetEmployeeFilter 
            onSelectEmployee={setEmployeeId} 
            currentEmpId={employeeId} 
            governorate={activeGovernorate} 
            className="w-full"
          />
        </div>

        {/* Row 3: أزرار التحديث والتصدير */}
        <div className="flex items-center justify-start sm:justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-700/60">
          <button 
            onClick={loadData}
            disabled={loading}
            className="flex-1 sm:flex-initial justify-center bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 px-4 py-2 rounded-xl flex items-center gap-2 transition-colors whitespace-nowrap text-xs sm:text-sm font-bold disabled:opacity-50"
            title="إعادة تحميل البيانات وتحديث التقرير"
          >
            <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${loading ? 'animate-spin' : ''}`} />
            تحديث التقرير
          </button>
          <button 
            onClick={() => exportToPDF()} 
            className="flex-1 sm:flex-initial justify-center bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded-xl flex items-center gap-2 transition-colors whitespace-nowrap text-xs sm:text-sm font-bold shadow-sm"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            تصدير PDF
          </button>
        </div>
      </div>

      {/* Loading state */}
      {loading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
        </div>
      ) : groupedData.length === 0 ? (
        <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-100 dark:border-slate-700 p-12 text-center">
          <Calendar className="w-12 h-12 text-slate-300 mx-auto mb-4" />
          <h3 className="text-lg font-bold text-slate-700 dark:text-slate-300">لا توجد سجلات</h3>
          <p className="text-slate-500 mt-2">لا توجد سجلات حضور للمحددات المختارة في هذا الشهر.</p>
        </div>
      ) : (
        /* قائمة الموظفين المتحدة بحاوية ذات ارتفاع أقصى وتمرير داخلي */
        <div className={`bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden divide-y divide-slate-100 dark:divide-slate-700/60 ${expandedEmp ? 'max-h-[72vh]' : 'max-h-[205px]'} overflow-y-auto scrollbar-thin transition-all`}>
          {groupedData.map(group => {
            const isExpanded = expandedEmp === group.employee.id;
            return (
              <div id={`timesheet-emp-${group.employee.id}`} key={group.employee.id} className="transition-colors">
                {/* Summary Row */}
                <div 
                  onClick={() => setExpandedEmp(isExpanded ? null : group.employee.id)}
                  className={`py-2.5 px-3 sm:py-3 sm:px-4 flex items-center justify-between cursor-pointer transition-colors ${
                    isExpanded 
                      ? 'bg-blue-50/70 dark:bg-blue-950/30' 
                      : 'hover:bg-slate-50/80 dark:hover:bg-slate-700/40'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <h4 className="font-bold text-xs sm:text-sm text-slate-800 dark:text-white truncate">
                      {getTripartiteName(group.employee.full_name)}
                    </h4>
                  </div>
                  
                  {/* Desktop KPI stats */}
                  <div className="hidden md:flex gap-5 text-center items-center">
                    <div>
                      <div className="text-[10px] text-slate-400 mb-0.5">الصافي</div>
                      <div className="font-bold text-xs text-blue-600">{formatDurationDot(group.totalWorkMins)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-400 mb-0.5">النقص</div>
                      <div className="font-bold text-rose-600">{formatDurationDot(group.totalDeficit)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-400 mb-0.5">الإضافي</div>
                      <div className="font-bold text-emerald-600">{formatDurationDot(group.totalOvertime)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-400 mb-0.5">متأخر/غياب</div>
                      <div className="font-bold text-xs text-slate-600 dark:text-slate-400">{group.lateCount} / {group.absenceCount}</div>
                    </div>
                  </div>

                  {/* Actions & Chevron (Always visible on mobile & desktop) */}
                  <div className="flex items-center gap-2 shrink-0">
                    {isExpanded && (
                      <button
                        onClick={(e) => exportSingleEmployee(e, group)}
                        className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-300 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors flex items-center gap-1 shadow-sm"
                        title="تصدير تقرير هذا الموظف كملف PDF"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5 text-red-600" />
                        <span className="hidden sm:inline">تصدير PDF</span>
                      </button>
                    )}
                    <div className={`p-1 rounded-lg transition-transform ${isExpanded ? 'text-blue-600' : 'text-slate-400'}`}>
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </div>
                  </div>
                </div>

              {/* Detailed Records (Expanded) */}
              {expandedEmp === group.employee.id && (
                <div className="bg-slate-50/50 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-700 p-4">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-right">
                      <thead className="text-xs text-slate-500 bg-slate-100 dark:bg-slate-800 rounded-lg">
                        <tr>
                          <th className="px-3 py-3 rounded-r-lg">التاريخ</th>
                          <th className="px-3 py-3">نوع اليوم</th>
                          <th className="px-3 py-3">التحقق</th>
                          <th className="px-3 py-3">الدوام</th>
                          <th className="px-2 py-2 text-center">الصور</th>
                          <th className="px-3 py-3">دخول</th>
                          <th className="px-3 py-3">إثبات 1</th>
                          <th className="px-3 py-3">إثبات 2</th>
                          <th className="px-3 py-3">إثبات 3</th>
                          <th className="px-3 py-3">إثبات 4</th>
                          <th className="px-3 py-3">خروج</th>
                          <th className="px-3 py-3">الصافي</th>
                          <th className="px-3 py-3">النقص</th>
                          <th className="px-3 py-3">الإضافي</th>
                          <th className="px-3 py-3">الحالة</th>
                          <th className="px-3 py-3 rounded-l-lg">ملاحظات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.records.map((rec, i) => {
                          if (rec._isDeceasedRow) {
                              const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
                              const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
                              return (
                                  <tr key={rec.id || `deceased-${i}`} className="bg-[#262626] text-white border-b border-white/80">
                                      <td className="px-2 py-2.5 text-xs font-bold whitespace-nowrap border-l border-white/70">{dStr}</td>
                                      <td colSpan={14} className="px-2 py-2.5 text-xs text-center text-white/70 border-l border-white/70">—</td>
                                      <td className="px-3 py-2.5 text-xs sm:text-sm font-bold text-center text-white" style={{ fontFamily: "'Amiri', 'Traditional Arabic', serif" }}>
                                          إنا لله وإنا إليه راجعون
                                      </td>
                                  </tr>
                              );
                          }
                          if (rec._isDetachedRow) {
                              const dObj = parseISO(`${rec._projectedDateKey}T12:00:00`);
                              const dStr = format(dObj, 'EEEE dd/MM/yyyy', { locale: arSA });
                              return (
                                  <tr key={rec.id || `detached-${i}`} className="bg-slate-50/90 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-700/60">
                                      <td className="px-3 py-2.5 text-xs font-bold whitespace-nowrap text-slate-700 dark:text-slate-200">{dStr}</td>
                                      <td colSpan={13} className="px-2 py-2.5 text-xs text-center text-slate-400">—</td>
                                      <td className="px-3 py-2.5">
                                          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap inline-block bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                                              {rec.detachedLabel || 'معفى إدارياً'}
                                          </span>
                                      </td>
                                      <td className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400 font-medium">معفى من البصمة</td>
                                  </tr>
                              );
                          }
                          if (rec._isPadding) {
                              return (
                                  <tr key={`padding-${i}`} className="border-b border-slate-100 dark:border-slate-800">
                                      <td colSpan={16} className="px-3 py-3 text-sm text-center">&nbsp;</td>
                                  </tr>
                              );
                          }
                          const dateStrRaw = rec._projectedDateKey
            ? `${rec._projectedDateKey}T12:00:00`
            : (rec.check_in || rec.check_out || new Date(year, month - 1, 1).toISOString());
                          const dateObj = parseISO(dateStrRaw);
                          const dateStr = format(dateObj, 'EEEE dd/MM/yyyy', { locale: arSA });
                          const scheduleId = group.employee?.work_schedule_id || rec.work_schedule_id;
                          const shiftInfo = getShiftInfo(scheduleId, dateStrRaw, group.employee?.id);
                          const dayType = getDayTypeStr(dateObj, shiftInfo.schedule);
                          
                          if (rec._isEmpty) {
                              const isLeaveDay = rec.status === 'leave';
                              const leaveLabel = rec.leaveLabel || 'إجازة';

                              let emptyStatusText = 'لا توجد بصمات';
                              let emptyStatusColor = 'text-slate-400';

                              const todayKey = format(new Date(), 'yyyy-MM-dd');
                              const rowDateKey = format(dateObj, 'yyyy-MM-dd');
                              const isToday = rowDateKey === todayKey;
                              const isPast = rowDateKey < todayKey;

                              const dayDutyEmpty = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, rowDateKey));

                              if (rec.status === 'compensatory' || rec._audit?.isCompensatoryDay) {
                                  const compRef = rec._audit?.compensatoryWorkDate;
                                  emptyStatusText = compRef ? `تعويضية عن يوم ${compRef}` : 'تعويضية معتمدة';
                                  emptyStatusColor = 'text-emerald-600 font-bold dark:text-emerald-400';
                              } else if (isLeaveDay) {
                                  emptyStatusText = rec.leaveAwaiting ? withAwaiting(leaveLabel, true) : `${leaveLabel} (يوم إجازة معتمدة)`;
                                  emptyStatusColor = 'text-orange-600 font-bold';
                              } else if (dayDutyEmpty && (dayType === 'استراحة' || dayType.startsWith('عطلة'))) {
                                  emptyStatusText = `${getDutyLabel(dayDutyEmpty)}${dayDutyEmpty.destination ? ` — ${dayDutyEmpty.destination}` : ''}`;
                                  emptyStatusColor = 'text-indigo-700 font-bold dark:text-indigo-400';
                              } else if (dayType === 'استراحة') {
                                  emptyStatusText = (isToday && rec._audit?.prevNightAttendanceProven) ? 'دوام مستمر ومتصل بالخفر' : 'يوم استراحة';
                                  emptyStatusColor = (isToday && rec._audit?.prevNightAttendanceProven) ? 'text-emerald-600 font-bold dark:text-emerald-400' : 'text-slate-400';

                              } else if (dayType.startsWith('عطلة')) {
                                  emptyStatusText = (isToday && rec._audit?.prevNightAttendanceProven) ? `${dayType} — دوام مستمر ومتصل بالخفر` : dayType;
                                  emptyStatusColor = (isToday && rec._audit?.prevNightAttendanceProven) ? 'text-emerald-600 font-bold dark:text-emerald-400' : 'text-amber-600 font-bold';

                              } else if (isPast) {
                                  if (dayDutyEmpty) {
                                      emptyStatusText = `غياب (لم يتم تسجيل بصمة بداية الدوام) — ${getDutyLabel(dayDutyEmpty)}`;
                                  } else if (shiftInfo.isRoster) {
                                      const mShifts: string[] = [];
                                      if (shiftInfo.isMorning) mShifts.push('الصباحي');
                                      if (shiftInfo.isEvening) mShifts.push('المسائي');
                                      if (shiftInfo.isNight) mShifts.push('الخفر');
                                      if (mShifts.length === 1) {
                                          emptyStatusText = `غياب عن شفت ${mShifts[0]} (لم يتم تسجيل أي بصمة)`;
                                      } else if (mShifts.length === 2) {
                                          emptyStatusText = `غياب عن شفتي ${mShifts[0]} و${mShifts[1]} (لم يتم تسجيل أي بصمة)`;
                                      } else if (mShifts.length >= 3) {
                                          emptyStatusText = `غياب عن شفتات ${mShifts.join(' و')} (لم يتم تسجيل أي بصمة)`;
                                      } else {
                                          emptyStatusText = 'غياب (لم يتم تسجيل أي بصمة)';
                                      }
                                  } else {
                                      emptyStatusText = 'غياب (لم يتم تسجيل أي بصمة)';
                                  }
                                  emptyStatusColor = 'text-rose-600 font-bold dark:text-rose-400';
                              } else if (isToday) {
                                  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
                                  if (rec._audit?.prevNightAttendanceProven) {
                                      emptyStatusText = shiftInfo.isRoster && shiftInfo.isMorning ? 'دوام صباحي متصل مع الخفر' : 'دوام متصل مع الخفر';
                                      emptyStatusColor = 'text-emerald-600 font-bold dark:text-emerald-400';
                                  } else if (shiftInfo.isRoster && shiftInfo.label.includes('مسائي') && shiftInfo.label.includes('خفر')) {
                                      if (nowMinutes >= 20 * 60) {
                                          emptyStatusText = 'غياب الشفت المسائي (لم يُبصم) — شفت الخفر جارٍ';
                                          emptyStatusColor = 'text-rose-600 font-semibold dark:text-rose-400';
                                      } else {
                                          emptyStatusText = 'بانتظار البصمة (الدوام جارٍ)';
                                          emptyStatusColor = 'text-amber-600 font-medium dark:text-amber-400';
                                      }
                                  } else {
                                      emptyStatusText = 'بانتظار البصمة (الدوام جارٍ)';
                                      emptyStatusColor = 'text-amber-600 font-medium dark:text-amber-400';
                                  }
                              }

                              return (
                                  <tr key={`empty-${i}`} className="border-b border-slate-100 dark:border-slate-800">
                                      <td className="px-3 py-3 font-medium text-slate-700 dark:text-slate-300">{dateStr}</td>
                                      <td className="px-3 py-3 text-sm">
                                        {isLeaveDay ? (
                                          <span className="bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300 px-2 py-0.5 rounded-md font-bold text-xs">
                                            إجازة
                                          </span>
                                        ) : (
                                          <span className={dayType === 'استراحة' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 px-2 py-0.5 rounded-md font-bold text-xs' : dayType.startsWith('عطلة') ? 'text-amber-600 font-bold text-xs' : 'text-slate-500'}>
                                            {dayType}
                                          </span>
                                        )}
                                      </td>
                                      <td className="px-3 py-3 text-sm text-slate-400">--</td>
                                      <td className="px-3 py-3 text-sm">
                                        <span className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded-md text-xs">{shiftInfo.label}</span>
                                      </td>
                                      <td colSpan={12} className={`px-3 py-3 text-sm text-center ${emptyStatusColor}`}>
                                        {emptyStatusText}
                                      </td>
                                  </tr>
                              );
                          }
                          const isRestOrHoliday = dayType === 'استراحة' || dayType.startsWith('عطلة');
                          const inTime = rec.check_in ? format(parseISO(rec.check_in), 'HH:mm') : '--:--';
                          const isPastDay = dateObj.toDateString() !== new Date().toDateString();
                          const isDocOrAbsent = Boolean(rec._audit?.isDocumentaryOnly || rec._audit?.allScheduledShiftsAbsent || rec._audit?.handoverValid || rec._audit?.handoverPending);
                          const isShiftEndDutyUI = isShiftEndDuty(rec._dayDuty);
                          const isForgotCheckout = !rec.check_out && isPastDay && rec.check_in && !isRestOrHoliday && !rec._midnightVerifiedOnNextDay && !isDocOrAbsent && !isShiftEndDutyUI;
                          const expectedCheckout = shiftInfo.expectedOut;
                          const expectedCheckin = shiftInfo.expectedIn;
                          
                          const outTime = rec.check_out 
                            ? format(parseISO(rec.check_out), 'HH:mm') 
                            : (isForgotCheckout ? expectedCheckout : '--:--');
                          
                          const scheduleName = shiftInfo.label;

                          const leaveOutStr = rec.time_leave_out ? format(parseISO(rec.time_leave_out), 'HH:mm') : '--:--';
                          const leaveReturnStr = rec.time_leave_return ? format(parseISO(rec.time_leave_return), 'HH:mm') : '--:--';
                          const leaveOut2Str = rec.time_leave_out_2 ? format(parseISO(rec.time_leave_out_2), 'HH:mm') : '--:--';
                          const leaveReturn2Str = rec.time_leave_return_2 ? format(parseISO(rec.time_leave_return_2), 'HH:mm') : '--:--';
                          
                          const isShiftExtension = Boolean(rec.notes && (
                            rec.notes.includes('انصراف خفارة ممتدة') || 
                            rec.notes.includes('امتداد شفت ليلة الأمس') ||
                            rec.notes.includes('خفارة ممتدة')
                          ));
                          const shiftKind = shiftInfo.isRoster ? 'shift' : 'morning';
                          const netMins = computeWorkedMinutes(rec, undefined, expectedCheckout, shiftKind);
                          const deficitMins = isRestOrHoliday ? (rec._audit?.handoverEarlyMins || 0) : computeDeficitMinutes(rec, expectedCheckin, expectedCheckout, shiftInfo.graceMinutes, shiftInfo.earlyLeaveEnd);
                          const overtimeMins = (isRestOrHoliday && !isShiftExtension && !isDocOrAbsent) ? netMins : computeOvertimeMinutes(rec, expectedCheckin, expectedCheckout, shiftKind);
                          
                          let verifyMethod = 'يدوي';
                          if (needsFaceReview(rec)) verifyMethod = 'مراجعة صورة';
                          else if (rec.check_in_snapshot_url) verifyMethod = 'وجه';
                          else if (rec.check_in_location) verifyMethod = 'موقع';
                          else if (rec.is_auto_check_out) verifyMethod = 'تلقائي';

                          const unverified = rec.notes && (
                            rec.notes.includes('الكاميرا') ||
                            rec.notes.includes('وجه') ||
                            rec.notes.includes('خلل') ||
                            rec.notes.includes('فشل') ||
                            rec.notes.includes('بدون')
                          );

                          // ─── تكامل الإجازات: يوم إجازة أدى فيه الموظف دواماً → عرض الأوقات بالبرتقالي ───
                          const isLeaveOvertimeDay = hasLeaveOvertimeNote(rec.notes);

                          // ─── لقطات اليوم كاملة (تطابق 1:1 مع البصمات الحقيقية لليوم بلا صور خروج افتراضي) ───
                          const daySnaps: PunchGalleryItem[] = (rec._projection?.snapshots || extractPunchSnapshots(rec)).map((s: any) => ({
                            url: s.url,
                            time: s.time, timestamp: s.timestamp,
                            source: s.source || resolvePunchSource(s.url, rec, s.url === rec.check_in_snapshot_url)
                          }));
                          const checkInUrl = rec.check_in_snapshot_url || '';
                          const restSnaps = checkInUrl
                            ? daySnaps.filter((s) => s.url !== checkInUrl)
                            : daySnaps;
                          const isVirtualSnapshotBlocked = Boolean(rec.check_out_is_virtual || rec._isMidnightVirtual);
                          const lastSnapItem = restSnaps.length ? restSnaps[restSnaps.length - 1] : null;
                          const lastSnapUrl = lastSnapItem
                            ? lastSnapItem.url
                            : (!isVirtualSnapshotBlocked ? rec.check_out_snapshot_url : null);
                          const openCheckoutSeat = () => {
                            if (restSnaps.length > 1) {
                              setPunchGallery({ items: restSnaps, title: `${group.employee.full_name} — ${dateStr}` });
                            } else if (lastSnapUrl) {
                              setSelectedImage({
                                url: lastSnapUrl, timestamp: lastSnapItem?.timestamp ?? rec.check_out,
                                title: 'بصمات أخرى',
                                source: lastSnapItem?.source || resolvePunchSource(lastSnapUrl, rec, false)
                              });
                            }
                          };

                          const dateStrKey = format(dateObj, 'yyyy-MM-dd');
                          const dayLeaveItem = shiftInfo.partialLeaveLabel ? undefined : (dayLeavesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
                          const dayDutyItem = rec._dayDuty || (dutiesByEmp[group.employee.id] || []).find(l => coversDate(l, dateStrKey));
                          const dayTimeLeaves = (timeLeavesByEmp[group.employee.id] || []).filter(l => coversDate(l, dateStrKey));

                          const statusResult = getTimesheetDayStatus({
                            rec,
                            dayType,
                            currentDateObj: dateObj,
                            shiftInfo,
                            deficitMins,
                            dayLeave: dayLeaveItem,
                            dayDuty: dayDutyItem,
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
                            dayDuty: dayDutyItem,
                            timeLeaves: dayTimeLeaves
                          });

                          const isVirtualOut = rec.check_out_is_virtual || rec._isMidnightVirtual || rec._audit?.isVirtualHandoverOut;
                          const isVirtualIn = rec.notes?.includes('دخول اولي افتراضي') || rec.notes?.includes('دخول أولي افتراضي');
                          const isEarlyOut = Boolean(
                            rec._audit?.handoverEarlyMins > 0 ||
                            rec._audit?.shiftEarlyOutMins > 0 ||
                            (!isShiftEndDutyUI && !isDocOrAbsent && !shiftInfo.isRoster && rec.check_out && !isVirtualOut && !isRestOrHoliday && (
                              parseISO(rec.check_out).getHours() * 60 + parseISO(rec.check_out).getMinutes() < parseTimeToMinutes(shiftInfo.earlyLeaveEnd, 14 * 60 + 30)
                            ))
                          );
                          const isOvertimePending = Boolean(
                            rec.notes?.includes('ساعات إضافية غير معتمدة')
                          );
                          const isLateIn = !isDocOrAbsent && !isRestOrHoliday && (
                            shiftInfo.isRoster
                              ? Boolean(rec._audit?.morningLateMins > 0 || rec._audit?.eveningLateMins > 0 || rec._audit?.nightLateMins > 0)
                              : (rec.status === 'late' || isVirtualIn || unverified)
                          );
                          const isOutRed = isForgotCheckout || isVirtualOut || isEarlyOut || isOvertimePending || (!isDocOrAbsent && unverified);

                          return (
                            <tr key={rec.id || i} className={rec.is_device_pending ? "bg-red-50/70 dark:bg-red-950/20 hover:bg-red-100/70 dark:hover:bg-red-950/30" : "border-b border-slate-100 dark:border-slate-800 last:border-0 hover:bg-white dark:hover:bg-slate-800 transition-colors"}>
                              <td className="px-3 py-3 font-medium text-slate-700 dark:text-slate-300">{dateStr}</td>
                              <td className="px-3 py-3 text-sm text-slate-500 dark:text-slate-400">
                                {isShiftExtension && dayType === 'استراحة' ? (
                                  <span className="bg-teal-50 text-teal-800 dark:bg-teal-950/40 dark:text-teal-300 px-2 py-0.5 rounded-md font-bold text-xs border border-teal-200">
                                    استراحة (خفارة ممتدة)
                                  </span>
                                ) : (
                                  <span className={dayType === 'استراحة' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 px-2 py-0.5 rounded-md font-bold text-xs' : dayType === 'عطلة' ? 'text-amber-600 font-bold' : ''}>{dayType}</span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-sm text-slate-500 dark:text-slate-400">{verifyMethod}</td>
                              <td className="px-3 py-3 text-sm text-slate-500 dark:text-slate-400">
                                <span className="bg-slate-100 dark:bg-slate-800 px-2 py-1 rounded-md text-xs">{scheduleName}</span>
                              </td>
                              <td className="px-2 py-2 min-w-[100px]">
                                <div className="flex items-center justify-center gap-1">
                                  {rec.check_in_snapshot_url ? (
                                    <div role="button" tabIndex={0} onClick={() => setSelectedImage({ url: rec.check_in_snapshot_url!, timestamp: daySnaps.find(s => s.url === checkInUrl)?.timestamp ?? rec.check_in, title: 'بصمة حضور', source: resolvePunchSource(rec.check_in_snapshot_url!, rec, true) })} className="relative group overflow-hidden rounded-md border-2 border-emerald-100 dark:border-emerald-900/30 hover:border-emerald-500 dark:hover:border-emerald-500 transition-all w-10 h-10 shrink-0 bg-slate-100 dark:bg-slate-800 shadow-sm cursor-pointer block" title="تكبير بصمة الحضور">
                                      <SignedImg src={rec.check_in_snapshot_url} alt="بصمة حضور" className="w-full h-full object-cover md:group-hover:scale-110 transition-transform duration-300 pointer-events-none block" loading="lazy" />
                                    </div>
                                  ) : (
                                    <div className="w-10 h-10 shrink-0 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-dashed border-slate-200 dark:border-slate-700" />
                                  )}
                                  
                                  {lastSnapUrl ? (
                                    <div className="relative shrink-0">
                                      <div role="button" tabIndex={0} onClick={openCheckoutSeat} className="relative group overflow-hidden rounded-md border-2 border-teal-100 dark:border-teal-900/30 hover:border-teal-500 dark:hover:border-teal-500 transition-all w-10 h-10 bg-slate-100 dark:bg-slate-800 shadow-sm cursor-pointer block" title={restSnaps.length > 1 ? `بصمات أخرى (${restSnaps.length}) — انقر لعرض القائمة` : 'تكبير بصمات أخرى'}>
                                        <SignedImg src={lastSnapUrl} alt="بصمات أخرى" className="w-full h-full object-cover md:group-hover:scale-110 transition-transform duration-300 pointer-events-none block" loading="lazy" />
                                      </div>
                                      {restSnaps.length > 1 && (
                                        <span className="absolute -top-1.5 -left-1.5 z-10 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-amber-500 text-white text-[10px] font-bold shadow ring-2 ring-white dark:ring-slate-900" title={`${restSnaps.length} لقطات ما بعد الدخول لهذا اليوم`}>
                                          {restSnaps.length}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="w-10 h-10 shrink-0 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-dashed border-slate-200 dark:border-slate-700" />
                                  )}
                                </div>
                              </td>
                              <td className={`px-3 py-3 font-mono ${isLeaveOvertimeDay ? 'text-orange-600 font-bold' : isLateIn ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>{inTime}</td>
                              <td className="px-3 py-3 text-amber-600 font-mono">{leaveOutStr}</td>
                              <td className="px-3 py-3 text-amber-600 font-mono">{leaveReturnStr}</td>
                              <td className="px-3 py-3 text-amber-600 font-mono">{leaveOut2Str}</td>
                              <td className="px-3 py-3 text-amber-600 font-mono">{leaveReturn2Str}</td>
                              <td className={`px-3 py-3 font-mono ${isLeaveOvertimeDay ? 'text-orange-600 font-bold' : isOutRed ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>{outTime}</td>
                              <td className={`px-3 py-3 font-bold ${isLeaveOvertimeDay ? 'text-orange-600' : 'text-blue-600'}`}>{netMins > 0 ? formatDurationDot(netMins) : '--'}</td>
                              <td className="px-3 py-3 font-bold text-rose-600">{deficitMins > 0 ? formatDurationDot(deficitMins) : '--'}</td>
                              <td className={`px-3 py-3 font-bold ${isLeaveOvertimeDay ? 'text-orange-600' : 'text-emerald-600'}`}>{overtimeMins > 0 ? formatDurationDot(overtimeMins) : '--'}</td>
                              <td className="px-3 py-3">
                                <span className={`px-2.5 py-1 rounded-full text-[11px] whitespace-nowrap inline-block ${statusResult.badgeClass}`}>
                                  {statusResult.text}
                                </span>
                              </td>
                              <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300 max-w-[280px]">
                                {smartNotes !== '--' ? (
                                  <div className="flex flex-col gap-1 text-[11px] leading-relaxed">
                                    {smartNotes.split(' | ').map((notePart, nIdx) => (
                                      <span 
                                        key={nIdx} 
                                        className={`inline-block px-1.5 py-0.5 rounded ${
                                          notePart.includes('⚠️') || notePart.includes('بصمة افتراضية') || notePart.includes('بصمة منتصف الليل') || notePart.includes('بدون بصمة')
                                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 font-bold border border-rose-200 dark:border-rose-900/40'
                                            : notePart.includes('🚨')
                                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 font-bold border border-amber-200 dark:border-amber-900/40'
                                            : notePart.includes('إجازة زمنية')
                                            ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 font-medium border border-blue-100 dark:border-blue-900/30'
                                            : notePart.includes('استراحة')
                                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 font-medium'
                                            : 'text-slate-600 dark:text-slate-300'
                                        }`}
                                      >
                                        {notePart}
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">--</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        </div>
      )}

      {/* Image Modal */}
      {selectedImage && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto" onClick={() => setSelectedImage(null)}>
          <div className="relative max-w-lg w-full bg-white dark:bg-slate-800 rounded-2xl overflow-hidden shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="p-4 flex justify-between items-center border-b dark:border-slate-700 gap-2">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h3 className="font-bold text-slate-800 dark:text-white">{selectedImage.title}</h3>
                {selectedImage.source === 'kiosk' ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    <Monitor className="w-3.5 h-3.5" />
                    من الطرفية
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                    <Smartphone className="w-3.5 h-3.5" />
                    من الهاتف الشخصي
                  </span>
                )}
              </div>
              <button onClick={() => setSelectedImage(null)} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors shrink-0">
                <X className="w-6 h-6 text-slate-500" />
              </button>
            </div>
            <div className="p-4 flex flex-col items-center gap-3 bg-slate-50 dark:bg-slate-900">
              <SignedImg src={selectedImage.url} alt={selectedImage.title} className="max-w-full rounded-xl shadow-md border border-slate-200 dark:border-slate-700" />
              <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
                وقت البصمة <bdi dir="ltr" className="font-mono tabular-nums">{formatPunchClock(selectedImage.timestamp)}</bdi>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* معرض لقطات اليوم المطوية — يفتح من مقعد البصمات الأخرى عند تعدد اللقطات (بلا أي حذف) */}
      {punchGallery && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 pb-28 md:pb-32 overflow-y-auto" onClick={() => setPunchGallery(null)}>
          <div className="relative max-w-lg w-full bg-white dark:bg-slate-800 rounded-2xl overflow-hidden shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="p-4 flex justify-between items-center border-b dark:border-slate-700">
              <div className="min-w-0">
                <h3 className="font-bold text-slate-800 dark:text-white">بصمات أخرى ({punchGallery.items.length})</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{punchGallery.title}</p>
              </div>
              <button onClick={() => setPunchGallery(null)} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full transition-colors shrink-0">
                <X className="w-6 h-6 text-slate-500" />
              </button>
            </div>
            <div className="p-4 bg-slate-50 dark:bg-slate-900 max-h-[65vh] overflow-y-auto">
              <div className="flex flex-wrap gap-3 justify-center">
                {punchGallery.items.map((snap, idx) => (
                  <div
                    key={`${snap.url}-${idx}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => { setSelectedImage({ url: snap.url, timestamp: snap.timestamp, title: 'بصمات أخرى', source: snap.source || 'mobile' }); setPunchGallery(null); }}
                    className="group cursor-pointer text-center"
                    title={`تكبير لقطة ${snap.time}`}
                  >
                    <div className="w-24 h-24 rounded-lg overflow-hidden border-2 border-teal-100 dark:border-teal-900/30 group-hover:border-teal-500 dark:group-hover:border-teal-500 transition-all shadow-sm bg-slate-100 dark:bg-slate-800">
                      <SignedImg src={snap.url} alt={`لقطة ${snap.time}`} className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-300 pointer-events-none" loading="lazy" />
                    </div>
                    <div className="mt-1 flex items-center justify-center gap-1">
                      <span className="inline-block text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded-md">{snap.time}</span>
                      <span className={snap.source === 'kiosk' ? 'inline-block text-[10px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-1.5 py-0.5 rounded-md' : 'inline-block text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-1.5 py-0.5 rounded-md'}>
                        {snap.source === 'kiosk' ? 'طرفية' : 'هاتف'}
                      </span>
                    </div>
                    {snap.review && <span className="block text-center text-xs font-bold text-amber-800 dark:text-amber-300">مراجعة الوجه</span>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

