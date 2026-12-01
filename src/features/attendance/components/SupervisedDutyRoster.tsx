/**
 * SupervisedDutyRoster.tsx
 * تبويبة إدارة دوام الكادر (صباحي / مناوب) لمسؤولي التشكيلات الإدارية
 * مديرية اتصالات ومعلوماتية كربلاء — إطار عمل B.R.I.C.K (النواة المعمارية FE-ATT-01 / OPS-03)
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Users,
  Edit2,
  Loader2,
  AlertCircle,
  ChevronDown,
  Building2
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../../lib/supabase';
import { getTripartiteName } from '../../hr/utils/printContinuityDirect';
import EmployeeRosterModal from './EmployeeRosterModal';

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

export const SupervisedDutyRoster: React.FC<SupervisedDutyRosterProps> = ({ user }) => {
  const [loading, setLoading] = useState(true);
  const [managedDepts, setManagedDepts] = useState<ManagedDepartment[]>([]);
  const [selectedDeptId, setSelectedDeptId] = useState<string>('');
  const [employees, setEmployees] = useState<ManagedEmployee[]>([]);
  const [workSchedules, setWorkSchedules] = useState<any[]>([]);
  const [loadingEmployees, setLoadingEmployees] = useState(false);

  // حالة التحديث المباشر للموظف عند التبديل إلى صباحي
  const [updatingEmpId, setUpdatingEmpId] = useState<string | null>(null);

  // حالة مودال تخصيص شفتات المناوبة
  const [rosterEmployee, setRosterEmployee] = useState<any | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  // 1. جلب التشكيلات التي يكون المستخدم مسؤولاً عنها أو بديلاً لها
  const loadManagedDepartments = useCallback(async () => {
    if (!user?.id) return;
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
  }, [user?.id]);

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
    }
  }, [selectedDeptId, loadDepartmentEmployees]);

  const currentDept = useMemo(() => {
    return managedDepts.find(d => d.id === selectedDeptId);
  }, [managedDepts, selectedDeptId]);

  // تبديل نوع الدوام مباشرة من القائمة المنسدلة (صباحي / مناوب)
  const handleDutyChange = async (emp: ManagedEmployee, nextType: 'morning' | 'roster') => {
    const empSchedule = emp.work_schedule || workSchedules.find(s => s.id === emp.work_schedule_id);
    const currentIsRoster = empSchedule?.type === 'roster';

    if (nextType === 'roster') {
      // فتح نافذة إعدادات المناوبة مباشرة لاختيار شفتات الأسبوع
      setRosterEmployee({
        ...emp,
        work_schedule_id: emp.work_schedule_id
      });
      return;
    }

    // التحويل إلى صباحي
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
    <div>
      {/* حاوية الموظفين المرتفعة للأعلى — تستوعب 4 موظفين والباقي بالتمرير */}
      <div className="bg-white dark:bg-slate-800/95 rounded-2xl shadow-md border border-slate-200/70 dark:border-slate-700/60 p-2.5 sm:p-3.5 flex flex-col">
        {/* محدد التشكيل يظهر بشكل مدمج ورشيق فقط إذا كان المسؤول يدير أكثر من تشكيل */}
        {managedDepts.length > 1 && (
          <div className="flex items-center justify-between gap-2 pb-2.5 mb-2 border-b border-slate-100 dark:border-slate-700/50">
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
            className="divide-y divide-slate-100 dark:divide-slate-700/50 max-h-[248px] overflow-y-auto custom-scrollbar pr-0.5 outline-none rounded-xl"
          >
            {employees.map((emp) => {
              const empSchedule = emp.work_schedule || workSchedules.find(s => s.id === emp.work_schedule_id);
              const isRoster = empSchedule?.type === 'roster';
              const isUpdating = updatingEmpId === emp.id;

              return (
                <div
                  key={emp.id}
                  className="h-[58px] px-2 sm:px-3 rounded-xl transition-colors flex items-center justify-between gap-2 sm:gap-3 hover:bg-slate-50/80 dark:hover:bg-slate-700/30"
                >
                  {/* الاسم الثلاثي للموظف */}
                  <span className="font-bold text-xs sm:text-sm text-slate-800 dark:text-slate-100 truncate flex-1">
                    {getTripartiteName(emp.full_name)}
                  </span>

                  {/* أدوات التحكم: منسدلة (صباحي / مناوب) + أيقونة القلم */}
                  <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                    {/* المستطيل المنسدل: صباحي / مناوب */}
                    <div className="relative">
                      <select
                        value={isRoster ? 'roster' : 'morning'}
                        disabled={isUpdating}
                        onChange={(e) => handleDutyChange(emp, e.target.value as 'morning' | 'roster')}
                        aria-label={`نوع دوام ${getTripartiteName(emp.full_name)}`}
                        className={`appearance-none cursor-pointer text-xs font-bold pl-6 pr-3 py-1.5 rounded-xl border transition-all outline-none focus:ring-2 ${
                          isRoster
                            ? 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100/80 focus:ring-purple-500/30 dark:bg-purple-900/30 dark:text-purple-300 dark:border-purple-800/60'
                            : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100/80 focus:ring-sky-500/30 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-800/60'
                        } ${isUpdating ? 'opacity-60 cursor-wait' : ''}`}
                      >
                        <option value="morning" className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                          صباحي
                        </option>
                        <option value="roster" className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                          مناوب
                        </option>
                      </select>
                      {isUpdating ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none text-current" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none opacity-70" />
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
                      className={`p-2 rounded-xl border transition-all flex items-center justify-center ${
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

      {/* مودال تخصيص شفتات المناوبة الأسبوعية */}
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
    </div>
  );
};
