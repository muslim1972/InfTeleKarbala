import { IssueRecoveryCode } from '../../../components/auth/IssueRecoveryCode';
import {createPortal} from 'react-dom';
/**
 * SupervisedDutyRoster.tsx
 * تبويبة إدارة دوام الكادر (صباحي / مناوب) وتقرير البصمة الشهري لمسؤولي التشكيلات الإدارية
 * مديرية اتصالات ومعلوماتية كربلاء — إطار عمل B.R.I.C.K (النواة المعمارية FE-ATT-01 / OPS-03)
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Users,
  Edit2,
  Loader2,
  AlertCircle,
  ChevronDown,
  Building2,
  Printer,
  RotateCcw,
  Calendar,
  Search,
  WifiOff
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../../lib/supabase';
import { useAuth } from '../../../context/AuthContext';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';
import EmployeeRosterModal from './EmployeeRosterModal';
import { SupervisedEmployeeReportModal } from './SupervisedEmployeeReportModal';
import { CompensatoryDayModal } from './CompensatoryDayModal';

interface SupervisedDutyRosterProps {
  user: any;
}

interface ManagedDepartment {
  id: string;
  name: string;
  role: 'manager' | 'deputy';
}

interface ManagedEmployee {
  id: string;
  full_name: string;
  work_schedule_id?: string | null;
  work_schedule?: any;
}

interface MonthOption {
  key: string; // YYYY-MM
  year: number;
  month: number;
  label: string;
}

const ARABIC_MONTHS = [
  'كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران',
  'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'
];

export const SupervisedDutyRoster: React.FC<SupervisedDutyRosterProps> = ({ user }) => {
  const { isOfflineMode } = useAuth();
  const [loading, setLoading] = useState(true);
  const [managedDepts, setManagedDepts] = useState<ManagedDepartment[]>([]);
  const [selectedDeptId, setSelectedDeptId] = useState<string>('');
  const [employees, setEmployees] = useState<ManagedEmployee[]>([]);
  const [workSchedules, setWorkSchedules] = useState<any[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);

  // حالة التحديث المباشر للموظف عند التبديل إلى صباحي
  const [updatingEmpId, setUpdatingEmpId] = useState<string | null>(null);
  // قائمة منسدلة مفتوحة لصف موظف معين (لضمان سهم واحد فقط)
  const [menuAt,setMenuAt]=useState({top:0,left:0});
  useEffect(()=>{
    const close=()=>setOpenDutyMenuId(null);
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape') close()};
    window.addEventListener('resize',close);
    window.addEventListener('scroll',close,true);
    window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('resize',close);window.removeEventListener('scroll',close,true);window.removeEventListener('keydown',key)};
  },[]);
  const [openDutyMenuId, setOpenDutyMenuId] = useState<string | null>(null);

  const [recoveryTarget,setRecoveryTarget]=useState<ManagedEmployee | null>(null);
  const reviewRecovery = async (emp: ManagedEmployee) => {
    setOpenDutyMenuId(null);
    setUpdatingEmpId(emp.id);
    try {
      const { data: requestId, error } = await supabase.rpc('pending_staff_referral', { p_employee: emp.id });
      if (error) throw error;
      if (!requestId) {
        setRecoveryTarget(emp);
        return;
      }
      if (!window.confirm('هل تحققت حضورياً من هوية ' + emp.full_name + '؟ ستُحال معاملة استعادة كلمة المرور إلى المخوّل في المحافظة دون تغيير كلمة المرور.')) return;
      const result = await supabase.rpc('forward_recovery', { p_id: requestId });
      if (result.error) throw result.error;
      toast.success('تمت إحالة طلب الاسترداد إلى المخوّل.');
    } catch {
      toast.error('تعذرت مراجعة الطلب. تحقق من الاتصال وصلاحية الطلب والمصادقة الثنائية.');
    } finally {
      setUpdatingEmpId(null);
    }
  };

  // حالة مودال تخصيص شفتات المناوبة ومودال منح التعويضية
  const [rosterEmployee, setRosterEmployee] = useState<any | null>(null);
  const [compModalTarget, setCompModalTarget] = useState<{
    employee: { id: string; full_name: string };
    initialCompensatoryDate?: string;
    initialCompensatedWorkDate?: string;
    initialReason?: string;
    requestId?: string | null;
  } | null>(null);

  // حالات قسم تقرير البصمة الشهري أسفل الحاوية
  const [selectedReportMonth, setSelectedReportMonth] = useState<MonthOption | null>(null);
  const [monthDropdownOpen, setMonthDropdownOpen] = useState(false);

  const [reportEmployeeQuery, setReportEmployeeQuery] = useState('');
  const [selectedReportEmployee, setSelectedReportEmployee] = useState<ManagedEmployee | null>(null);
  const [empDropdownOpen, setEmpDropdownOpen] = useState(false);

  // حالة فتح معاينة وطباعة تقرير الموظف الشهري
  const [activeReportTarget, setActiveReportTarget] = useState<{
    employeeId: string;
    employeeName: string;
    year: number;
    month: number;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const monthMenuRef = useRef<HTMLDivElement>(null);
  const empMenuRef = useRef<HTMLDivElement>(null);

  // توليد قائمة الأشهر الـ 12 الأخيرة
  const monthOptions = useMemo<MonthOption[]>(() => {
    const now = new Date();
    const list: MonthOption[] = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      list.push({
        key: `${y}-${String(m).padStart(2, '0')}`,
        year: y,
        month: m,
        label: `${ARABIC_MONTHS[m - 1]} ${y} (${m})`
      });
    }
    return list;
  }, []);

  // إغلاق القوائم المنسدلة عند النقر خارجها
  useEffect(() => {
    const onOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (openDutyMenuId && !(target as HTMLElement).closest?.('[data-duty-dropdown]')) {
        setOpenDutyMenuId(null);
      }
      if (monthDropdownOpen && monthMenuRef.current && !monthMenuRef.current.contains(target)) {
        setMonthDropdownOpen(false);
      }
      if (empDropdownOpen && empMenuRef.current && !empMenuRef.current.contains(target)) {
        setEmpDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [openDutyMenuId, monthDropdownOpen, empDropdownOpen]);

  // 1. جلب التشكيلات التي يكون المستخدم مسؤولاً عنها أو بديلاً لها
  const loadManagedDepartments = useCallback(async () => {
    if (!user?.id) return;
    if (isOfflineMode || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('departments')
        .select('id, name, manager_id, deputy_manager_id')
        .or(`manager_id.eq.${user.id},deputy_manager_id.eq.${user.id}`)
        .order('name');

      if (error) throw error;

      const mapped: ManagedDepartment[] = (data || []).map(d => ({
        id: d.id,
        name: d.name,
        role: d.manager_id === user.id ? 'manager' : 'deputy'
      }));

      setManagedDepts(mapped);
      if (mapped.length > 0) {
        setSelectedDeptId(mapped[0].id);
      }
    } catch (err: any) {
      console.error('Failed to load managed departments:', err);
      toast.error('تعذر جلب بيانات التشكيلات الإشرافية');
    } finally {
      setLoading(false);
    }
  }, [user?.id, isOfflineMode]);

  // 2. جلب جداول الدوام المعتمدة
  const loadWorkSchedules = useCallback(async () => {
    try {
      const { data } = await supabase.from('work_schedules').select('*');
      if (data) {
        setWorkSchedules(data);
        return data;
      }
      return [];
    } catch (err) {
      console.warn('Failed to load work schedules:', err);
      return [];
    }
  }, []);

  // 3. جلب موظفي التشكيل المحدد
  const loadDepartmentEmployees = useCallback(async (deptId: string, customSchedules?: any[]) => {
    if (!deptId) return;
    try {
      setLoadingEmployees(true);
      const activeSchedules = customSchedules || workSchedules;

      let empRows: any[] = [];
      const { data: rpcData, error: rpcError } = await supabase
        .rpc('get_supervised_department_employees', { p_department_id: deptId });

      if (!rpcError && rpcData) {
        empRows = rpcData;
      } else {
        const { data: directData, error: directError } = await supabase
          .from('profiles')
          .select('id, full_name, work_schedule_id')
          .eq('department_id', deptId)
          .neq('id', user?.id)
          .order('full_name');

        if (directError) throw directError;
        empRows = directData || [];
      }

      const formatted: ManagedEmployee[] = empRows
        .filter((p: any) => p.id !== user?.id)
        .map((p: any) => ({
          id: p.id,
          full_name: p.full_name,
          work_schedule_id: p.work_schedule_id,
          work_schedule: activeSchedules.find(s => s.id === p.work_schedule_id) || null
        }));

      setEmployees(formatted);
    } catch (err: any) {
      console.error('Failed to load department employees:', err);
      toast.error('تعذر جلب أسماء موظفي التشكيل');
    } finally {
      setLoadingEmployees(false);
    }
  }, [workSchedules, user?.id]);

  useEffect(() => {
    loadManagedDepartments();
    loadWorkSchedules();
  }, [loadManagedDepartments, loadWorkSchedules]);

  useEffect(() => {
    if (selectedDeptId) {
      loadDepartmentEmployees(selectedDeptId);
      setSelectedReportEmployee(null);
      setReportEmployeeQuery('');
    }
  }, [selectedDeptId, loadDepartmentEmployees]);

  const currentDept = useMemo(() => {
    return managedDepts.find(d => d.id === selectedDeptId);
  }, [managedDepts, selectedDeptId]);

  // فلترة أسماء موظفي التشكيل في حقل البحث الخاص بالتقرير الشهري
  const filteredReportEmployees = useMemo(() => {
    const q = reportEmployeeQuery.trim().toLowerCase();
    if (!q || (selectedReportEmployee && getTripartiteName(selectedReportEmployee.full_name).toLowerCase() === q)) {
      return employees;
    }
    return employees.filter(e =>
      e.full_name?.toLowerCase().includes(q) ||
      getTripartiteName(e.full_name).toLowerCase().includes(q)
    );
  }, [employees, reportEmployeeQuery, selectedReportEmployee]);

  // تبديل نوع الدوام مباشرة من القائمة المنسدلة (صباحي / مناوب / تعويضية)
  const handleDutyChange = async (emp: ManagedEmployee, nextType: 'morning' | 'roster' | 'compensatory') => {
    setOpenDutyMenuId(null);
    if (nextType === 'compensatory') {
      setCompModalTarget({ employee: { id: emp.id, full_name: emp.full_name } });
      return;
    }
    const empSchedule = emp.work_schedule || workSchedules.find(s => s.id === emp.work_schedule_id);
    const currentIsRoster = empSchedule?.type === 'roster';

    if (nextType === 'roster') {
      setRosterEmployee({
        ...emp,
        work_schedule_id: emp.work_schedule_id
      });
      return;
    }

    if (!currentIsRoster) return;

    try {
      setUpdatingEmpId(emp.id);
      const defaultMorning = workSchedules.find(s => s.is_default) || workSchedules.find(s => s.name?.includes('صباحي'));
      const targetScheduleId = defaultMorning?.id || null;

      const { error: rpcUpdateErr } = await supabase.rpc('update_supervised_employee_schedule', {
        p_employee_id: emp.id,
        p_schedule_id: targetScheduleId
      });

      if (rpcUpdateErr) throw rpcUpdateErr;

      toast.success(`تم تحويل دوام ${getTripartiteName(emp.full_name)} إلى صباحي`);
      await loadDepartmentEmployees(selectedDeptId);
    } catch (err: any) {
      console.error('Failed to switch employee to morning duty:', err);
      toast.error('تعذر تحديث نوع الدوام إلى صباحي');
    } finally {
      setUpdatingEmpId(null);
    }
  };

  // تنفيذ طباعة تقرير البصمة الشهري
  const handlePrintReport = () => {
    if (!selectedReportMonth) {
      toast.error('يرجى اختيار شهر البصمة أولاً');
      return;
    }
    if (!selectedReportEmployee) {
      toast.error('يرجى اختيار اسم الموظف من القائمة');
      return;
    }
    setActiveReportTarget({
      employeeId: selectedReportEmployee.id,
      employeeName: selectedReportEmployee.full_name,
      year: selectedReportMonth.year,
      month: selectedReportMonth.month
    });
  };

  // تراجع وتفريغ حقول تقرير البصمة
  const handleResetReportFields = () => {
    setSelectedReportMonth(null);
    setSelectedReportEmployee(null);
    setReportEmployeeQuery('');
    setMonthDropdownOpen(false);
    setEmpDropdownOpen(false);
  };

  if (isOfflineMode) {
    return (
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-8 text-center shadow-sm border border-amber-200/70 dark:border-amber-800/40">
        <WifiOff className="w-10 h-10 text-amber-500 mx-auto mb-2" />
        <h3 className="text-base font-bold text-slate-800 dark:text-white mb-1">الإدارة الإشرافية تتطلب اتصالاً بالإنترنت</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          إدارة دوام الكادر وتعديل الشفتات متاحة فقط عند الاتصال بالخادم؛ يمكنك الاطلاع على بياناتك الشخصية في وضع عدم الاتصال.
        </p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-10 text-center shadow-sm border border-slate-100 dark:border-slate-700">
        <Loader2 className="w-7 h-7 animate-spin mx-auto text-indigo-600 mb-2" />
        <p className="text-slate-500 font-bold text-xs">جاري جلب بيانات الكادر...</p>
      </div>
    );
  }

  if (managedDepts.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-800 rounded-2xl p-8 text-center shadow-sm border border-slate-100 dark:border-slate-700">
        <AlertCircle className="w-10 h-10 text-amber-500 mx-auto mb-2" />
        <h3 className="text-base font-bold text-slate-800 dark:text-white mb-1">لا توجد صلاحيات إشرافية مرتبطة</h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          حسابك غير مسجل حالياً كمسؤول أو بديل لأي تشكيل إداري.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 1. حاوية الموظفين المرتفعة للأعلى — تستوعب 6 موظفين والباقي بالتمرير */}
      <div className="bg-white dark:bg-slate-800/95 rounded-2xl shadow-md border border-slate-200/70 dark:border-slate-700/60 p-2 sm:p-3 flex flex-col">
        {/* محدد التشكيل يظهر بشكل مدمج ورشيق فقط إذا كان المسؤول يدير أكثر من تشكيل */}
        {managedDepts.length > 1 && (
          <div className="flex items-center justify-between gap-2 pb-2 mb-1.5 border-b border-slate-100 dark:border-slate-700/50">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300">
              <Building2 className="w-4 h-4 text-indigo-500 shrink-0" />
              <span>التشكيل:</span>
            </div>
            <select
              value={selectedDeptId}
              onChange={e => setSelectedDeptId(e.target.value)}
              className="text-xs font-bold bg-slate-50 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 dark:bg-slate-900 text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500/30"
            >
              {managedDepts.map(d => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.role === 'manager' ? 'مسؤول' : 'بديل'})
                </option>
              ))}
            </select>
          </div>
        )}

        {loadingEmployees ? (
          <div className="py-12 text-center">
            <Loader2 className="w-7 h-7 animate-spin mx-auto text-indigo-600 mb-2" />
            <p className="text-xs text-slate-500">جاري تحميل موظفي التشكيل...</p>
          </div>
        ) : employees.length === 0 ? (
          <div className="py-10 text-center text-slate-500">
            <Users className="w-9 h-9 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
            <p className="text-xs font-bold">لا يوجد موظفون مسجلون ضمن هذا التشكيل حالياً.</p>
          </div>
        ) : (
          <div
            ref={containerRef}
            tabIndex={0}
            className="divide-y divide-slate-100 dark:divide-slate-700/50 max-h-[282px] overflow-y-auto custom-scrollbar pr-0.5 outline-none rounded-xl"
          >
            {employees.map((emp) => {
              const empSchedule = emp.work_schedule || workSchedules.find(s => s.id === emp.work_schedule_id);
              const isRoster = empSchedule?.type === 'roster';
              const isUpdating = updatingEmpId === emp.id;
              const isMenuOpen = openDutyMenuId === emp.id;

              return (
                <div
                  key={emp.id}
                  className="h-[46px] px-2 sm:px-3 rounded-xl transition-colors flex items-center justify-between gap-2 sm:gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-700/30"
                >
                  {/* الاسم الثلاثي للموظف */}
                  <span className="font-bold text-xs sm:text-sm text-slate-800 dark:text-slate-100 truncate flex-1">
                    {getTripartiteName(emp.full_name)}
                  </span>

                  {/* أدوات التحكم: منسدلة مخصصة بسهم واحد فقط + أيقونة القلم */}
                  <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                    {/* القائمة المنسدلة المخصصة (سهم واحد فقط بدون سهم المتصفح المزدوج) */}
                    <div className="relative" data-duty-dropdown>
                      <button
                        type="button"
                        disabled={isUpdating}
                        aria-expanded={isMenuOpen}
                        onClick={e=>{
                          const r=e.currentTarget.getBoundingClientRect();
                          setMenuAt({left:Math.max(8,Math.min(innerWidth-152,r.left)),top:Math.max(8,r.bottom+156<innerHeight?r.bottom+4:r.top-152)});
                          setOpenDutyMenuId(isMenuOpen ? null : emp.id)
                        }}
                        className={`flex items-center justify-between gap-1.5 min-w-[78px] text-xs font-bold px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer active:scale-95 ${
                          isRoster
                            ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100/80 dark:bg-purple-900/30 dark:text-purple-300 dark:border-purple-800/60'
                            : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100/80 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-800/60'
                        } ${isUpdating ? 'opacity-60 cursor-wait' : ''}`}
                      >
                        <span>{isRoster ? 'مناوب' : 'صباحي'}</span>
                        {isUpdating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${isMenuOpen ? 'rotate-180' : ''}`} />
                        )}
                      </button>

                      {isMenuOpen && createPortal(
                        <div data-duty-dropdown dir="rtl" style={menuAt} className="fixed z-[100100] w-36 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-lg max-h-[calc(100dvh-16px)] overflow-y-auto animate-in fade-in zoom-in-95 duration-150">
                          <button
                            type="button"
                            onClick={() => handleDutyChange(emp, 'morning')}
                            className={`w-full text-right px-3 py-1.5 text-xs font-bold transition-colors ${
                              !isRoster
                                ? 'bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            صباحي
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDutyChange(emp, 'roster')}
                            className={`w-full text-right px-3 py-1.5 text-xs font-bold transition-colors border-t border-slate-100 dark:border-slate-800 ${
                              isRoster
                                ? 'bg-purple-50 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'
                                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            مناوب
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDutyChange(emp, 'compensatory')}
                            className="w-full text-right px-3 py-1.5 text-xs font-bold transition-colors border-t border-slate-100 dark:border-slate-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                          >
                            تعويضية
                          </button>
                          <button type="button" onClick={() => void reviewRecovery(emp)}
                            className="w-full text-right px-3 py-1.5 text-xs font-bold border-t border-slate-100 dark:border-slate-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40">
                            كلمة المرور
                          </button>
                        </div>, document.body
                      )}
                    </div>

                    {/* أيقونة القلم فقط — مفعلة عند المناوب ومعطلة عند الصباحي */}
                    <button
                      type="button"
                      disabled={!isRoster || isUpdating}
                      onClick={() => {
                        setRosterEmployee({
                          ...emp,
                          work_schedule_id: emp.work_schedule_id
                        });
                      }}
                      title={isRoster ? 'تعديل جدول المناوبة والشفتات' : 'متاح فقط عند اختيار دوام مناوب'}
                      className={`p-1.5 rounded-xl border transition-all flex items-center justify-center ${
                        isRoster
                          ? 'bg-blue-50 text-blue-600 border-blue-200 hover:bg-blue-100 active:scale-95 cursor-pointer dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800/60'
                          : 'bg-slate-100 text-slate-400 border-slate-200/70 opacity-45 cursor-not-allowed dark:bg-slate-800/60 dark:text-slate-500 dark:border-slate-700/50'
                      }`}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. قسم طباعة تقرير البصمة الشهري لأحد منتسبي التشكيل */}
      <div className="bg-white dark:bg-slate-800/95 rounded-2xl shadow-md border border-slate-200/70 dark:border-slate-700/60 p-3 sm:p-4 space-y-2.5">
        {/* سطر 1: تقرير البصمة لشهر (قائمة منسدلة من 3 أشهر مع سكرول) */}
        <div className="flex items-center justify-between gap-2.5">
          <label className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap flex items-center gap-1.5 shrink-0">
            <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>تقرير البصمة لشهر</span>
          </label>

          <div className="relative flex-1 max-w-[230px]" ref={monthMenuRef}>
            <button
              type="button"
              onClick={() => {
                setMonthDropdownOpen(v => !v);
                setEmpDropdownOpen(false);
              }}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 hover:border-emerald-400 transition-colors cursor-pointer"
            >
              <span className={selectedReportMonth ? '' : 'text-slate-400 font-normal'}>
                {selectedReportMonth ? selectedReportMonth.label : 'اختر الشهر...'}
              </span>
              <ChevronDown className={`w-4 h-4 text-slate-500 shrink-0 transition-transform duration-200 ${monthDropdownOpen ? 'rotate-180' : ''}`} />
            </button>

            {monthDropdownOpen && (
              <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-[114px] overflow-y-auto custom-scrollbar divide-y divide-slate-100 dark:divide-slate-800">
                {monthOptions.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setSelectedReportMonth(opt);
                      setMonthDropdownOpen(false);
                    }}
                    className={`w-full text-right px-3 h-[37px] text-xs font-bold flex items-center justify-between transition-colors ${
                      selectedReportMonth?.key === opt.key
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* سطر 2: اختر الموظف (بحث واختيار من موظفي هذا التشكيل فقط - 3 أسماء مع سكرول) */}
        <div className="flex items-center justify-between gap-2.5">
          <label className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap flex items-center gap-1.5 shrink-0">
            <Search className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>اختر الموظف</span>
          </label>

          <div className="relative flex-1 max-w-[230px]" ref={empMenuRef}>
            <div className="relative flex items-center">
              <input
                type="text"
                value={reportEmployeeQuery}
                onFocus={() => {
                  setEmpDropdownOpen(true);
                  setMonthDropdownOpen(false);
                }}
                onChange={(e) => {
                  setReportEmployeeQuery(e.target.value);
                  setSelectedReportEmployee(null);
                  setEmpDropdownOpen(true);
                }}
                placeholder="ابحث أو اختر موظفاً..."
                className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 placeholder:font-normal outline-none focus:border-blue-400 transition-colors"
              />
              <button
                type="button"
                onClick={() => {
                  setEmpDropdownOpen(v => !v);
                  setMonthDropdownOpen(false);
                }}
                className="absolute left-2 p-1 text-slate-500 hover:text-slate-700 cursor-pointer"
                aria-label="عرض موظفي التشكيل"
              >
                <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${empDropdownOpen ? 'rotate-180' : ''}`} />
              </button>
            </div>

            {empDropdownOpen && (
              <div className="absolute left-0 right-0 top-full mt-1 z-50 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl max-h-[114px] overflow-y-auto custom-scrollbar divide-y divide-slate-100 dark:divide-slate-800">
                {filteredReportEmployees.length === 0 ? (
                  <div className="px-3 py-3 text-center text-xs text-slate-400">
                    لا يوجد موظف مطابق في التشكيل
                  </div>
                ) : (
                  filteredReportEmployees.map((emp) => (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => {
                        setSelectedReportEmployee(emp);
                        setReportEmployeeQuery(getTripartiteName(emp.full_name));
                        setEmpDropdownOpen(false);
                      }}
                      className={`w-full text-right px-3 h-[37px] text-xs font-bold truncate transition-colors ${
                        selectedReportEmployee?.id === emp.id
                          ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {getTripartiteName(emp.full_name)}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* سطر 3: زرا طباعة وتراجع */}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            onClick={handlePrintReport}
            className="flex items-center justify-center gap-1.5 py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>طباعة</span>
          </button>

          <button
            type="button"
            onClick={handleResetReportFields}
            className="flex items-center justify-center gap-1.5 py-2 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-700/70 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-bold border border-slate-200 dark:border-slate-600 transition-all active:scale-95 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4 shrink-0" />
            <span>تراجع</span>
          </button>
        </div>
      </div>

      {/* مودال تخصيص شفتات المناوبة الأسبوعية */}
      {recoveryTarget && <IssueRecoveryCode employee={recoveryTarget.id} name={recoveryTarget.full_name} close={()=>setRecoveryTarget(null)} />}
      {rosterEmployee && (
        <EmployeeRosterModal
          employee={rosterEmployee}
          locationName={currentDept?.name}
          onClose={() => setRosterEmployee(null)}
          onSave={async () => {
            setRosterEmployee(null);
            const freshSchedules = await loadWorkSchedules();
            if (selectedDeptId) {
              await loadDepartmentEmployees(selectedDeptId, freshSchedules);
            }
          }}
        />
      )}

      {/* مودال منح وتثبيت يوم تعويضية */}
      {compModalTarget && (
        <CompensatoryDayModal
          employee={compModalTarget.employee}
          initialCompensatoryDate={compModalTarget.initialCompensatoryDate}
          initialCompensatedWorkDate={compModalTarget.initialCompensatedWorkDate}
          initialReason={compModalTarget.initialReason}
          requestId={compModalTarget.requestId}
          onClose={() => setCompModalTarget(null)}
        />
      )}

      {/* نافذة معاينة وطباعة تقرير البصمة الشهري لموظف واحد */}
      {activeReportTarget && (
        <SupervisedEmployeeReportModal
          employeeId={activeReportTarget.employeeId}
          employeeName={activeReportTarget.employeeName}
          year={activeReportTarget.year}
          month={activeReportTarget.month}
          onClose={() => setActiveReportTarget(null)}
        />
      )}
    </div>
  );
};
