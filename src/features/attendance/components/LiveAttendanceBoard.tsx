import { formatDate } from '../../../utils/formatDate';
import { DateInput } from '../../../components/ui/DateInput';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useLiveAttendance } from '../hooks/useLiveAttendance';
import { useGovernorate } from '../../../context/GovernorateContext';
import { GOVERNORATES } from '../../../constants/governorates';
import { motion } from 'framer-motion';
import { EmployeeSearch } from '../../../components/shared/EmployeeSearch';
import { 
  AlertCircle, 
  Filter, 
  Calendar, 
  LayoutGrid, 
  Table as TableIcon, 
  Printer, 
  RefreshCw, 
  ShieldAlert, 
  Building2,
  FileCheck
} from 'lucide-react';
import type { ScheduledEmployeeLiveInfo, LiveEmployeeStatus } from '../../../lib/attendanceHelpers';
import { baghdadDateStr } from '../../../lib/attendanceHelpers';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';

// A simple timer component that ticks every minute to update the "worked duration" visually
const LiveDurationBadge = ({ employee, isLive = true }: { employee: ScheduledEmployeeLiveInfo; isLive?: boolean }) => {
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    if (!isLive) return;
    if (employee.liveStatus === 'working' || employee.liveStatus === 'on_break' || employee.liveStatus === 'late') {
      const interval = setInterval(() => setNow(new Date()), 60000);
      return () => clearInterval(interval);
    }
  }, [employee.liveStatus, isLive]);

  if (!employee.checkIn) {
    if (employee.workedMinutes > 0) {
      const h = Math.floor(employee.workedMinutes / 60);
      const m = Math.floor(employee.workedMinutes % 60);
      return (
        <span className="font-mono font-bold text-xs whitespace-nowrap text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 px-2 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/40 print:border-0 print:px-1">
          {`${h} س و ${m.toString().padStart(2, '0')} د`}
        </span>
      );
    }
    return <span className="text-slate-400 font-mono text-xs">--</span>;
  }

  // Calculate duration
  const inDate = new Date(employee.checkIn);
  const outDate = employee.checkOut ? new Date(employee.checkOut) : isLive ? now : inDate;
  let mins = Math.max(0, Math.floor((outDate.getTime() - inDate.getTime()) / 60000));
  
  if (employee.timeLeaveOut && employee.timeLeaveReturn) {
    const lOut = new Date(employee.timeLeaveOut);
    const lRet = new Date(employee.timeLeaveReturn);
    mins = Math.max(0, mins - Math.floor((lRet.getTime() - lOut.getTime()) / 60000));
  } else if (employee.timeLeaveOut && !employee.timeLeaveReturn && !employee.checkOut) {
    const lOut = new Date(employee.timeLeaveOut);
    const refDate = isLive ? now : inDate;
    mins = Math.max(0, mins - Math.floor((refDate.getTime() - lOut.getTime()) / 60000));
  }

  if (mins === 0 && !employee.checkOut && !isLive) {
    return <span className="text-slate-400 font-mono text-xs">لم ينصرف</span>;
  }

  const h = Math.floor(mins / 60);
  const m = Math.floor(mins % 60);
  const formatted = `${h} س و ${m.toString().padStart(2, '0')} د`;

  return (
    <span className="font-mono font-bold text-xs whitespace-nowrap text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 px-2 py-0.5 rounded-md border border-blue-200/60 dark:border-blue-800/40 print:border-0 print:px-1">
      {formatted}
    </span>
  );
};

const formatDisplayTime = (isoString?: string | null) => {
  if (!isoString) return '--:--';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString('ar-IQ', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Baghdad'
  });
};

export default function LiveAttendanceBoard() {
  const { activeGovernorate } = useGovernorate();
  const todayStr = useMemo(() => baghdadDateStr(), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const isLive = selectedDate === todayStr;

  const { 
    allEmployees, 
    loading, 
    error, 
    refetch, 
    detachedBadges,
    dutyInfo 
  } = useLiveAttendance(activeGovernorate, selectedDate);

  const governorateLabel = GOVERNORATES.find(g => g.id === activeGovernorate)?.name || 'كربلاء المقدسة';

  const handleResetToToday = () => {
    setSelectedDate(todayStr);
  };

  const [search, setSearch] = useState('');
  const [selectedSearchEmp, setSelectedSearchEmp] = useState<any>(null);
  const [selectedDept, setSelectedDept] = useState<string>('all');

  useEffect(() => {
    setSelectedDept('all');
  }, [activeGovernorate]);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'table' | 'grid'>('table');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const printRef = useRef<HTMLDivElement>(null);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await refetch();
    } finally {
      setIsRefreshing(false);
    }
  };

  // Distinct departments list for filtering
  const departments = useMemo(() => {
    if (dutyInfo?.departments && dutyInfo.departments.length > 0) {
      return dutyInfo.departments;
    }
    const depts = new Set<string>();
    allEmployees.forEach(e => {
      if (e.departmentName && e.departmentName !== 'بدون قسم') depts.add(e.departmentName);
    });
    return Array.from(depts).sort().map(name => ({ id: name, name }));
  }, [dutyInfo, allEmployees]);

  // Status Badge Helper
  const getStatusConfig = (status: LiveEmployeeStatus) => {
    switch (status) {
      case 'working':
        return {
          bg: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
          dot: 'bg-emerald-500 animate-pulse',
          label: 'على رأس العمل',
          printLabel: 'متواجد'
        };
      case 'on_break':
        return {
          bg: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
          dot: 'bg-amber-500',
          label: 'في استراحة / زمنية',
          printLabel: 'استراحة / زمنية'
        };
      case 'checked_out':
        return {
          bg: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
          dot: 'bg-slate-400',
          label: 'أكمل دوامه (انصرف)',
          printLabel: 'انصراف'
        };
      case 'missing_checkout':
        return {
          bg: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800',
          dot: 'bg-orange-500 animate-ping',
          label: 'معلق (لم يسجل خروج)',
          printLabel: 'معلق'
        };
      case 'late':
        return {
          bg: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800',
          dot: 'bg-rose-500',
          label: 'متأخر (على رأس العمل)',
          printLabel: 'متأخر'
        };
      case 'on_leave':
        return {
          bg: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
          dot: 'bg-blue-500',
          label: 'مجاز برخصة رسمية',
          printLabel: 'مجاز'
        };
      case 'on_duty':
        return {
          bg: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800',
          dot: 'bg-purple-500',
          label: 'واجب رسمي / إيفاد',
          printLabel: 'واجب رسمي'
        };
      case 'on_rest':
        return {
          bg: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800',
          dot: 'bg-teal-500',
          label: 'استراحة / إعفاء رسمي',
          printLabel: 'استراحة'
        };
      case 'upcoming_shift':
        return {
          bg: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
          dot: 'bg-sky-400',
          label: 'بانتظار بدء المناوبة',
          printLabel: 'بانتظار المناوبة'
        };
      case 'absent':
      default:
        return {
          bg: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
          dot: 'bg-red-500',
          label: 'غائب غير مبرر',
          printLabel: 'غائب'
        };
    }
  };

  // Filter employees
  const filteredEmployees = useMemo(() => {
    return allEmployees.filter(emp => {
      // 1. Search Query
      const q = search.trim().toLowerCase();
      const matchesSearch = !q || 
        emp.fullName?.toLowerCase().includes(q) ||
        emp.jobNumber?.toLowerCase().includes(q) ||
        emp.departmentName?.toLowerCase().includes(q) ||
        emp.liveStatusLabel?.toLowerCase().includes(q) ||
        emp.notes?.toLowerCase().includes(q);

      // 2. Department Filter
      const matchesDept = selectedDept === 'all' || 
        emp.departmentName === selectedDept || 
        emp.departmentId === selectedDept;

      // 3. Status Filter
      let matchesStatus = true;
      if (statusFilter === 'all') {
        matchesStatus = true;
      } else if (statusFilter === 'active_now') {
        matchesStatus = emp.liveStatus === 'working' || emp.liveStatus === 'on_break' || emp.liveStatus === 'late';
      } else if (statusFilter === 'checked_out') {
        matchesStatus = emp.liveStatus === 'checked_out';
      } else if (statusFilter === 'authorized') {
        matchesStatus = emp.liveStatus === 'on_leave' || emp.liveStatus === 'on_duty' || emp.liveStatus === 'on_rest';
      } else if (statusFilter === 'late') {
        matchesStatus = emp.liveStatus === 'late' || (!!emp.checkIn && emp.liveStatusLabel.includes('متأخر'));
      } else if (statusFilter === 'absent') {
        matchesStatus = emp.liveStatus === 'absent';
      } else if (statusFilter === 'missing_checkout') {
        matchesStatus = emp.liveStatus === 'missing_checkout';
      } else if (statusFilter === 'upcoming_shift') {
        matchesStatus = emp.liveStatus === 'upcoming_shift';
      } else if (statusFilter === 'present_today') {
        matchesStatus = !!emp.checkIn;
      }

      return matchesSearch && matchesDept && matchesStatus;
    });
  }, [allEmployees, search, selectedDept, statusFilter]);

  const handlePrint = () => {
    window.print();
  };

  if (loading && allEmployees.length === 0) {
    return (
      <div className="flex flex-col justify-center items-center h-80 gap-3">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
        <span className="text-sm font-bold text-slate-500">جاري تحميل بيانات الموقف الحي لدوام اليوم...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-rose-50 text-rose-600 p-5 rounded-2xl border border-rose-200 flex items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <p className="text-sm font-bold">{error}</p>
        </div>
        <button 
          onClick={handleRefresh}
          className="px-3 py-1.5 bg-rose-600 text-white rounded-xl text-xs font-bold hover:bg-rose-700 transition"
        >
          إعادة المحاولة
        </button>
      </div>
    );
  }

  // Fallback counters from dutyInfo
  const totalScheduled = dutyInfo?.totalScheduled ?? allEmployees.length;
  const totalPresent = dutyInfo?.totalPresent ?? allEmployees.filter(e => !!e.checkIn).length;
  const activeNow = dutyInfo?.activeNow ?? allEmployees.filter(e => e.liveStatus === 'working' || e.liveStatus === 'on_break' || e.liveStatus === 'late').length;
  const completedDuty = dutyInfo?.completedDuty ?? allEmployees.filter(e => e.liveStatus === 'checked_out').length;
  const missingCheckout = dutyInfo?.missingCheckout ?? allEmployees.filter(e => e.liveStatus === 'missing_checkout').length;
  const onLeaveCount = dutyInfo?.onLeaveCount ?? allEmployees.filter(e => e.liveStatus === 'on_leave').length;
  const onDutyCount = dutyInfo?.onDutyCount ?? allEmployees.filter(e => e.liveStatus === 'on_duty').length;
  const onRestCount = dutyInfo?.onRestCount ?? allEmployees.filter(e => e.liveStatus === 'on_rest').length;
  const excusedTotal = onLeaveCount + onDutyCount + onRestCount;
  const absentCount = dutyInfo?.absentCount ?? allEmployees.filter(e => e.liveStatus === 'absent').length;
  const upcomingShiftCount = dutyInfo?.upcomingShiftCount ?? allEmployees.filter(e => e.liveStatus === 'upcoming_shift').length;
  const coveragePercent = dutyInfo?.coveragePercent ?? Math.round(((totalPresent + excusedTotal) / (totalScheduled || 1)) * 100);

  return (
    <div id="live-board-print-root" className="print-area space-y-2 print:space-y-2" ref={printRef}>

      {/* ─── Official Print Header (وزارة الاتصالات - الكتب الرسمية) ─── */}
      <div className="hidden print:block text-center mb-2">
        <h1 className="text-base font-bold text-black">وزارة الاتصالات - الشركة العامة للاتصالات والمعلوماتية</h1>
        <h2 className="text-sm font-bold text-slate-900 mt-0.5">مديرية اتصالات ومعلوماتية {governorateLabel}</h2>
        <h3 className="text-xs font-bold text-slate-700 mt-1">
          تقرير موقف حضور وانصراف الموظفين {isLive ? 'اللحظي' : 'المعتمد'} لتاريخ: {formatDate(selectedDate)} ({dutyInfo?.dayTypeLabel || ''})
        </h3>
        <div className="w-full border-b-2 border-slate-900 mt-2 mb-2"></div>
      </div>

      {/* ─── 1. شريط التاريخ المدمج + البحث (ملاصقاً للأعلى) ─── */}
      <div className="bg-white/95 dark:bg-slate-800/95 backdrop-blur-md rounded-2xl border border-slate-200/80 dark:border-slate-700/80 shadow-2xs p-2 sm:p-2.5 space-y-2 no-print">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {isLive ? (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                </span>
                <span className="text-xs font-bold whitespace-nowrap">الموقف المباشر ليوم</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">سجل ليوم</span>
                <button
                  type="button"
                  onClick={handleResetToToday}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition-all cursor-pointer"
                  title="العودة للموقف المباشر لليوم"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>اليوم</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-900 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700 text-xs shrink-0">
            <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <DateInput
              max={todayStr}
              value={selectedDate}
              onChange={isoDate => {
                if (isoDate) setSelectedDate(isoDate);
              }}
              className="bg-transparent border-none outline-none font-bold text-slate-700 dark:text-slate-200 text-xs cursor-pointer"
            />
          </div>
        </div>

        {/* حقل البحث العالمي عن موظف (منسدل 4 أسماء فقط) */}
        <div className="w-full space-y-1.5">
          <EmployeeSearch
            value={search}
            onChange={(val) => {
              setSearch(val);
              if (!val.trim()) setSelectedSearchEmp(null);
            }}
            onSelect={(emp) => {
              setSearch(emp.full_name || emp.job_number || '');
              setSelectedSearchEmp(emp);
            }}
            limit={4}
            placeholder="البحث بالاسم، الرقم الوظيفي، أو القسم..."
            inputClassName="!py-2 !text-xs sm:!text-sm !rounded-xl"
          />
          {selectedSearchEmp && detachedBadges.has(selectedSearchEmp.id) && (
            <div className="px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-xs font-bold text-indigo-800 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                {getTripartiteName(selectedSearchEmp.full_name)}: {detachedBadges.get(selectedSearchEmp.id)} (محجوب من التقارير والبصمة)
              </span>
            </div>
          )}
        </div>
      </div>

      {/* ─── 2. شريط النسبة والطباعة والتحديث (مضغوط بدون الكتلة العلوية) ─── */}
      <div className="px-3 py-2 print:py-1.5 print:px-3 rounded-2xl border bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white shadow-sm flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="text-lg sm:text-xl font-black text-white">{coveragePercent}%</span>
          <span className="text-xs text-slate-300 font-medium">
            ({totalPresent + excusedTotal} من {totalScheduled})
          </span>
          {upcomingShiftCount > 0 && (
            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'upcoming_shift' ? 'all' : 'upcoming_shift')}
              title="عرض المناوبين الذين لم يبدأ شفتهم بعد"
              className={`px-2 py-0.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer border whitespace-nowrap ${
                statusFilter === 'upcoming_shift'
                  ? 'bg-sky-500 text-white border-sky-300'
                  : 'bg-sky-500/20 text-sky-200 border-sky-400/30 hover:bg-sky-500/30 print:text-slate-700 print:border-slate-300'
              }`}
            >
              بانتظار الشفت: {upcomingShiftCount}
            </button>
          )}
          <div className="w-20 sm:w-28 bg-white/20 h-1.5 rounded-full overflow-hidden hidden sm:block">
            <div
              className="bg-emerald-400 h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, coveragePercent)}%` }}
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 print:hidden">
          <button
            onClick={handlePrint}
            title="طباعة تقرير الموقف اللحظي"
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition flex items-center justify-center cursor-pointer"
          >
            <Printer className="w-4 h-4" />
          </button>
          <button
            onClick={handleRefresh}
            disabled={isRefreshing}
            title="تحديث البيانات فوراً"
            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-blue-300' : ''}`} />
          </button>
        </div>
      </div>

      {/* ─── 3. البطاقات الست التفاعلية (سطر واحد لكل بطاقة بدون أيقونات) ─── */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-1.5 sm:gap-2 print:grid-cols-6 print:gap-1.5">
        {/* 1. حضر اليوم */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'present_today' ? 'all' : 'present_today')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'present_today'
              ? 'bg-blue-50 border-blue-500 ring-2 ring-blue-500/20 dark:bg-blue-950/40 dark:border-blue-500'
              : 'bg-white dark:bg-slate-800 border-slate-200/80 dark:border-slate-700 hover:border-slate-300'
          }`}
        >
          <span className="text-xs font-bold text-slate-700 dark:text-slate-200 truncate">حضر اليوم</span>
          <span className="text-base sm:text-lg font-black text-slate-800 dark:text-white shrink-0">{totalPresent}</span>
        </button>

        {/* 2. متواجد */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'active_now' ? 'all' : 'active_now')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'active_now'
              ? 'bg-emerald-100 border-emerald-500 ring-2 ring-emerald-500/20 dark:bg-emerald-950/60 dark:border-emerald-500'
              : 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/40 hover:border-emerald-400'
          }`}
        >
          <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 truncate">متواجد</span>
          <span className="text-base sm:text-lg font-black text-emerald-700 dark:text-emerald-300 shrink-0">{activeNow}</span>
        </button>

        {/* 3. انصرفوا */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'checked_out' ? 'all' : 'checked_out')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'checked_out'
              ? 'bg-slate-200 border-slate-500 ring-2 ring-slate-500/20 dark:bg-slate-700 dark:border-slate-400'
              : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 hover:border-slate-300'
          }`}
        >
          <span className="text-xs font-bold text-slate-700 dark:text-slate-300 truncate">انصرفوا</span>
          <span className="text-base sm:text-lg font-black text-slate-800 dark:text-slate-100 shrink-0">{completedDuty}</span>
        </button>

        {/* 4. معلق */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'missing_checkout' ? 'all' : 'missing_checkout')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'missing_checkout'
              ? 'bg-orange-100 border-orange-500 ring-2 ring-orange-500/20 dark:bg-orange-950/60 dark:border-orange-400'
              : missingCheckout > 0
                ? 'bg-orange-50/70 dark:bg-orange-950/20 border-orange-200 dark:border-orange-800/40 hover:border-orange-400'
                : 'bg-white dark:bg-slate-800 border-slate-200/80 dark:border-slate-700'
          }`}
        >
          <span className="text-xs font-bold text-orange-700 dark:text-orange-300 truncate">معلق</span>
          <span className="text-base sm:text-lg font-black text-orange-700 dark:text-orange-300 shrink-0">{missingCheckout}</span>
        </button>

        {/* 5. بعذر */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'authorized' ? 'all' : 'authorized')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'authorized'
              ? 'bg-blue-100 border-blue-500 ring-2 ring-blue-500/20 dark:bg-blue-950/60 dark:border-blue-400'
              : 'bg-blue-50/50 dark:bg-blue-950/20 border-blue-200/80 dark:border-blue-800/40 hover:border-blue-400'
          }`}
        >
          <span className="text-xs font-bold text-blue-700 dark:text-blue-300 truncate">بعذر</span>
          <span className="text-base sm:text-lg font-black text-blue-700 dark:text-blue-300 shrink-0">{excusedTotal}</span>
        </button>

        {/* 6. غياب */}
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'absent' ? 'all' : 'absent')}
          className={`px-3 py-2 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
            statusFilter === 'absent'
              ? 'bg-red-100 border-red-500 ring-2 ring-red-500/20 dark:bg-red-950/60 dark:border-red-400'
              : 'bg-red-50/50 dark:bg-red-950/20 border-red-200/80 dark:border-red-800/40 hover:border-red-400'
          }`}
        >
          <span className="text-xs font-bold text-red-700 dark:text-red-300 truncate">غياب</span>
          <span className="text-base sm:text-lg font-black text-red-700 dark:text-red-300 shrink-0">{absentCount}</span>
        </button>
      </div>

      {/* ─── 4. فلتر القسم/الشعبة ومبدل العرض فقط (تم حذف تبويبات الكل المكررة) ─── */}
      <div className="bg-white dark:bg-slate-800 px-2.5 py-2 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 shadow-2xs flex items-center gap-2 print:hidden">
        <div className="flex-1 min-w-0 flex items-center gap-1.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-medium">
          <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <select
            value={selectedDept}
            onChange={(e) => setSelectedDept(e.target.value)}
            className="w-full bg-transparent border-none outline-none text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer truncate"
          >
            <option value="all">كافة الأقسام والشعب</option>
            {departments.map((dept) => (
              <option key={dept.id} value={dept.name}>{dept.name}</option>
            ))}
          </select>
        </div>

        <div className="flex items-center bg-slate-100 dark:bg-slate-900 p-0.5 rounded-xl border border-slate-200/80 dark:border-slate-700 shrink-0">
          <button
            onClick={() => setViewMode('table')}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
            title="عرض الجدول التنفيذي"
          >
            <TableIcon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">جدول</span>
          </button>
          <button
            onClick={() => setViewMode('grid')}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
              viewMode === 'grid'
                ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-2xs'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
            title="عرض البطاقات"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">بطاقات</span>
          </button>
        </div>
      </div>

      {/* ─── Main Content: High-Density Table or Grid View ─── */}
      {viewMode === 'table' ? (
        <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden print:overflow-visible print:border-0 print:shadow-none">
          {/* الحاوية المحددة بارتفاع 4 أسماء كحد أقصى مع سكرول داخلي وترويسة ثابتة */}
          <div className="overflow-x-auto max-h-[252px] overflow-y-auto scrollbar-thin print:max-h-none print:overflow-visible">
            <table className="w-full text-right text-xs print:text-[10px] border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 shadow-sm print:static">
                <tr className="text-slate-600 dark:text-slate-400 font-extrabold select-none">
                  <th className="py-3 px-3 w-10 text-center print:w-[4%] print:py-1.5 print:px-1">#</th>
                  <th className="py-2.5 px-2.5 min-w-[140px] print:min-w-0 print:w-[15%] print:py-1.5 print:px-1.5">
                    <span className="print:hidden">الموظف</span>
                    <span className="hidden print:inline">اسم الموظف</span>
                  </th>
                  <th className="py-3 px-3 min-w-[140px] print:min-w-0 print:w-[14%] print:py-1.5 print:px-1.5">القسم / الشعبة</th>
                  <th className="py-3 px-3 min-w-[120px] print:min-w-0 print:w-[9%] print:py-1.5 print:px-1">جدول الدوام</th>
                  <th className="py-3 px-2 text-center min-w-[72px] print:min-w-0 print:w-[6%] print:whitespace-nowrap print:py-1.5 print:px-1" title="خروج من خفر الأمس">خ.خ.أمس</th>
                  <th className="py-3 px-2.5 text-center min-w-[82px] print:min-w-0 print:w-[6%] print:py-1.5 print:px-1">الحضور</th>
                  <th className="py-3 px-2.5 text-center min-w-[82px] print:min-w-0 print:w-[6%] print:py-1.5 print:px-1">الانصراف</th>
                  <th className="py-3 px-3 text-center min-w-[100px] print:min-w-0 print:w-[10%] print:whitespace-nowrap print:py-1.5 print:px-1">ساعات التواجد</th>
                  <th className="py-3 px-3 text-center min-w-[140px] print:min-w-0 print:w-[10%] print:py-1.5 print:px-1">الحالة المباشرة</th>
                  <th className="py-3 px-3 min-w-[180px] print:min-w-0 print:w-[20%] print:py-1.5 print:px-1.5">الملاحظات والجزاءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60 font-medium">
                {filteredEmployees.map((emp, idx) => {
                  const cfg = getStatusConfig(emp.liveStatus);
                  const isPendingDevice = emp.isDevicePending;
                  const rowNumber = idx + 1;

                  return (
                    <tr 
                      key={emp.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-700/30 transition-colors ${
                        isPendingDevice ? 'bg-red-50/30 dark:bg-red-950/20' : ''
                      }`}
                    >
                      {/* # */}
                      <td className="py-3 px-3 text-center text-slate-400 font-mono text-[11px]">
                        {rowNumber}
                      </td>

                      {/* Employee — اسم ثلاثي فقط بدون دائرة أو رقم وظيفي */}
                      <td className="py-2.5 px-2.5 print:py-1.5 print:px-1.5">
                        <span className="font-bold text-slate-800 dark:text-white block whitespace-nowrap print:hidden">
                          {getTripartiteName(emp.fullName)}
                        </span>
                        <span className="hidden print:block font-bold text-black leading-tight">
                          {getTripartiteName(emp.fullName)}
                        </span>
                      </td>

                      {/* Department */}
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300 text-xs print:py-1.5 print:px-1.5 print:text-[10px]">
                        <span className="truncate block max-w-[160px] print:max-w-none print:whitespace-normal print:leading-tight" title={emp.departmentName}>
                          {emp.departmentName}
                        </span>
                      </td>

                      {/* Schedule Pattern */}
                      <td className="py-3 px-3 print:py-1.5 print:px-1 text-center">
                        <span className="inline-block px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-700/60 dark:text-slate-300 border border-slate-200 dark:border-slate-600 print:hidden">
                          {emp.shiftLabel}
                        </span>
                        <span className="hidden print:inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border border-slate-300 whitespace-nowrap">
                          {(emp.shiftLabel || '').replace(/^دوام\s+/, '')}
                        </span>
                      </td>

                      {/* Prev Night Handover Checkout (خ.خ.أمس) */}
                      <td className="py-3 px-2 text-center font-mono font-bold text-xs">
                        {emp.prevNightCheckout ? (
                          <span className="text-indigo-700 dark:text-indigo-300" title="خروج من خفر الأمس">
                            {formatDisplayTime(emp.prevNightCheckout)}
                          </span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">--:--</span>
                        )}
                      </td>

                      {/* Check-in */}
                      <td className="py-3 px-2.5 text-center font-mono font-bold text-xs">
                        {emp.checkIn ? (
                          <span className={emp.liveStatus === 'late' ? 'text-rose-600 dark:text-rose-400 font-black' : 'text-slate-800 dark:text-slate-200'}>
                            {formatDisplayTime(emp.checkIn)}
                          </span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">--:--</span>
                        )}
                      </td>

                      {/* Check-out */}
                      <td className="py-3 px-3 text-center font-mono font-bold text-xs">
                        {emp.checkOut ? (
                          <span className="text-slate-800 dark:text-slate-200">
                            {formatDisplayTime(emp.checkOut)}
                          </span>
                        ) : emp.liveStatus === 'missing_checkout' ? (
                          <span className="text-orange-600 dark:text-orange-400 text-[10px] font-bold">لم يبصم</span>
                        ) : (
                          <span className="text-slate-300 dark:text-slate-600">--:--</span>
                        )}
                      </td>

                      {/* Worked Duration */}
                      <td className="py-3 px-3 text-center">
                        <LiveDurationBadge employee={emp} isLive={isLive} />
                      </td>

                      {/* Live Status Badge */}
                      <td className="py-3 px-3 text-center print:py-1.5 print:px-1">
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 print:px-1.5 print:py-0.5 rounded-lg text-[11px] print:text-[10px] font-bold border ${cfg.bg}`}>
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 print:hidden ${cfg.dot}`} />
                          <span className="print:hidden">{emp.liveStatus === 'on_rest' ? emp.liveStatusLabel : cfg.label}</span>
                          <span className="hidden print:inline whitespace-nowrap">{emp.liveStatus === 'on_rest' ? emp.liveStatusLabel : cfg.printLabel}</span>
                        </span>
                      </td>

                      {/* Notes / Details */}
                      <td className="py-3 px-3 text-xs print:py-1.5 print:px-1.5 print:text-[10px]">
                        {isPendingDevice ? (
                          <span className="text-rose-600 dark:text-rose-400 font-bold flex items-center gap-1">
                            <ShieldAlert className="w-3.5 h-3.5 shrink-0 print:hidden" />
                            جهاز غير معتمد (معلق)
                          </span>
                        ) : (emp.liveStatus === 'on_leave' || emp.liveStatus === 'on_duty') && emp.leaveInfo ? (
                          <span className="text-blue-700 dark:text-blue-300 font-bold flex items-center gap-1 truncate print:whitespace-normal print:leading-tight" title={emp.leaveInfo.reason || ''}>
                            <FileCheck className="w-3.5 h-3.5 shrink-0 text-blue-500 print:hidden" />
                            {emp.liveStatusLabel}
                            {emp.leaveInfo.destination ? ` (${emp.leaveInfo.destination})` : ''}
                          </span>
                        ) : emp.notes ? (
                          <span className={`truncate block max-w-[200px] print:max-w-none print:whitespace-normal print:leading-tight ${
                            emp.notes === 'دوام مكتمل' || emp.notes === 'منتظم'
                              ? 'text-emerald-700 dark:text-emerald-400 font-semibold print:text-slate-700'
                              : 'text-slate-500 dark:text-slate-400'
                          }`} title={emp.notes}>
                            {emp.notes}
                          </span>
                        ) : emp.liveStatus === 'on_rest' ? (
                          <span className="text-teal-700 dark:text-teal-300 text-[11px] print:text-[10px] font-bold">
                            {emp.liveStatusLabel}
                          </span>
                        ) : emp.liveStatus === 'upcoming_shift' ? (
                          <span className="text-sky-600 dark:text-sky-400 text-[11px] print:text-[10px]">
                            الموعد المقرر: {emp.expectedStart}
                          </span>
                        ) : emp.liveStatus === 'absent' ? (
                          <span className="text-red-500 text-[11px] print:text-[10px] font-medium">
                            تخلف عن الحضور
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400 text-[11px] print:text-[10px] font-semibold">
                            {emp.liveStatus === 'checked_out' ? 'دوام مكتمل' : 'منتظم'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}

                {filteredEmployees.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-12 text-center text-slate-500">
                      <Filter className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                      <p className="font-bold text-sm">لا توجد سجلات تطابق عوامل التصفية الحالية</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ─── Grid View (Cards) ─── */
        <motion.div layout className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 max-h-[320px] overflow-y-auto scrollbar-thin pr-0.5">
          {filteredEmployees.map((emp) => {
            const cfg = getStatusConfig(emp.liveStatus);
            const isPendingDevice = emp.isDevicePending;

            return (
              <motion.div
                layout
                key={emp.id}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className={`bg-white dark:bg-slate-800 rounded-2xl border p-4 shadow-sm hover:shadow-md transition-all relative overflow-hidden flex flex-col justify-between ${
                  isPendingDevice 
                    ? 'border-red-300 bg-red-50/20 dark:border-red-800 dark:bg-red-950/20' 
                    : 'border-slate-200/80 dark:border-slate-700'
                }`}
              >
                {/* Top status accent line */}
                <div className={`absolute top-0 left-0 right-0 h-1.5 ${
                  emp.liveStatus === 'working' ? 'bg-emerald-500' :
                  emp.liveStatus === 'checked_out' ? 'bg-slate-400' :
                  emp.liveStatus === 'on_break' ? 'bg-amber-500' :
                  emp.liveStatus === 'missing_checkout' ? 'bg-orange-500' :
                  emp.liveStatus === 'late' ? 'bg-rose-500' :
                  emp.liveStatus === 'on_leave' ? 'bg-blue-500' :
                  emp.liveStatus === 'on_duty' ? 'bg-purple-500' :
                  emp.liveStatus === 'on_rest' ? 'bg-teal-500' :
                  emp.liveStatus === 'upcoming_shift' ? 'bg-sky-400' : 'bg-red-500'
                }`} />

                <div>
                  <div className="flex items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <h4 className="font-bold text-slate-800 dark:text-white truncate text-sm">
                          {getTripartiteName(emp.fullName)}
                        </h4>
                        {isPendingDevice && (
                          <span className="text-[10px] bg-red-600 text-white font-bold px-1.5 py-0.5 rounded shrink-0">
                            ⚠️ غير معتمد
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {emp.jobNumber || 'بدون رقم'} • {emp.departmentName}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3.5 space-y-2 bg-slate-50 dark:bg-slate-900/60 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 text-xs">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500 dark:text-slate-400">الجدول:</span>
                      <span className="font-bold text-slate-700 dark:text-slate-300">{emp.shiftLabel}</span>
                    </div>
                    {emp.prevNightCheckout && (
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500 dark:text-slate-400">خ.خ.أمس:</span>
                        <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300">
                          {formatDisplayTime(emp.prevNightCheckout)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500 dark:text-slate-400">وقت الدخول:</span>
                      <span className={`font-mono font-bold ${emp.liveStatus === 'late' ? 'text-rose-600' : 'text-slate-800 dark:text-slate-200'}`}>
                        {formatDisplayTime(emp.checkIn)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500 dark:text-slate-400">وقت الانصراف:</span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                        {emp.checkOut ? formatDisplayTime(emp.checkOut) : emp.liveStatus === 'missing_checkout' ? 'لم يبصم' : '--:--'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                      <span className="text-slate-500 dark:text-slate-400">ساعات التواجد:</span>
                      <LiveDurationBadge employee={emp} isLive={isLive} />
                    </div>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-700 flex items-center justify-between">
                  <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-[10px] font-bold border ${cfg.bg}`}>
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cfg.dot}`} />
                    <span>{cfg.label}</span>
                  </span>

                  {emp.leaveInfo ? (
                    <span className="text-[10px] text-blue-600 dark:text-blue-400 font-bold truncate max-w-[120px]">
                      {emp.liveStatusLabel}
                    </span>
                  ) : emp.liveStatus === 'upcoming_shift' ? (
                    <span className="text-[10px] text-sky-600 dark:text-sky-400 font-medium">
                      يبدأ {emp.expectedStart}
                    </span>
                  ) : null}
                </div>
              </motion.div>
            );
          })}

          {filteredEmployees.length === 0 && (
            <div className="col-span-full py-12 text-center text-slate-500">
              <Filter className="w-10 h-10 mx-auto mb-2 text-slate-300" />
              <p className="font-bold text-sm">لا توجد سجلات تطابق عوامل التصفية الحالية</p>
            </div>
          )}
        </motion.div>
      )}

    </div>
  );
}
