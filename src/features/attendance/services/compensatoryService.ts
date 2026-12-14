import { submitTracked } from '../../requests/submissionAudit';
/**
 * compensatoryService.ts
 * خدمة إدارة أيام التعويضيات المعتمدة وطلباتها (للموظف الصباحي والمناوب)
 * مديرية اتصالات ومعلوماتية كربلاء — النواة المعمارية FE-ATT-01
 */

import { supabase } from '../../../lib/supabase';

export interface CompensatoryDayRecord {
  id: string;
  employee_id: string;
  compensatory_date: string;       // YYYY-MM-DD (يوم منح التعويضية)
  compensated_work_date: string;   // YYYY-MM-DD (اليوم المعوّض عنه)
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requested_by?: string | null;
  granted_by?: string | null;
  governorate?: string | null;
  created_at?: string;
}

/**
 * التحقق النقي من شرط الـ 30 يوماً بين تاريخ التعويضية وتاريخ اليوم المعوّض عنه
 */
export function validateCompensatory30DayRule(
  compensatoryDate: string,
  compensatedWorkDate: string
): { valid: boolean; diffDays: number; message?: string } {
  if (!compensatoryDate || !compensatedWorkDate) {
    return { valid: false, diffDays: 0, message: 'يرجى تحديد تاريخ يوم التعويضية وتاريخ اليوم المعوّض عنه.' };
  }
  const [y1, m1, d1] = compensatoryDate.split('-').map(Number);
  const [y2, m2, d2] = compensatedWorkDate.split('-').map(Number);
  const dt1 = Date.UTC(y1, m1 - 1, d1);
  const dt2 = Date.UTC(y2, m2 - 1, d2);
  if (Number.isNaN(dt1) || Number.isNaN(dt2)) {
    return { valid: false, diffDays: 0, message: 'صيغة التاريخ غير صالحة.' };
  }
  const diffDays = Math.round(Math.abs(dt1 - dt2) / 86400000);
  if (diffDays > 30) {
    return {
      valid: false,
      diffDays,
      message: `الفرق بين يوم التعويضية واليوم المعوّض عنه (${diffDays} يوماً) يتجاوز الحد الأقصى المسموح به (30 يوماً). يرجى اختيار تاريخ ضمن 30 يوماً.`
    };
  }
  return { valid: true, diffDays };
}

export const compensatoryService = {
  /** تقديم طلب تعويضية من قبل الموظف إلى المسؤول المباشر */
  async requestCompensatoryDay(params: {
    userId?: string;
    compensatoryDate: string;
    compensatedWorkDate: string;
    reason?: string;
  }) {
    const check = validateCompensatory30DayRule(params.compensatoryDate, params.compensatedWorkDate);
    if (!check.valid) throw new Error(check.message);

    const { data, error } = await submitTracked(params.userId, 'compensation', params.compensatoryDate, 'request_compensatory_day', {
      p_compensatory_date: params.compensatoryDate,
      p_compensated_work_date: params.compensatedWorkDate,
      p_reason: params.reason?.trim() || 'عن دوام إضافي'
    });
    if (error) throw error;
    return data;
  },

  /** منح / اعتماد تعويضية مباشرة من المسؤول المباشر أو مشرف البصمة */
  async grantCompensatoryDay(params: {
    employeeId: string;
    compensatoryDate: string;
    compensatedWorkDate: string;
    reason?: string;
    requestId?: string | null;
  }) {
    const check = validateCompensatory30DayRule(params.compensatoryDate, params.compensatedWorkDate);
    if (!check.valid) throw new Error(check.message);

    const { data, error } = await supabase.rpc('grant_compensatory_day', {
      p_employee_id: params.employeeId,
      p_compensatory_date: params.compensatoryDate,
      p_compensated_work_date: params.compensatedWorkDate,
      p_reason: params.reason?.trim() || 'عن دوام إضافي',
      p_request_id: params.requestId || null
    });
    if (error) throw error;
    return data;
  },

  /** رد المسؤول المباشر من الإشعار (موافق / رفض) */
  async respondCompensatoryRequest(requestId: string, decision: 'approved' | 'rejected') {
    const { data, error } = await supabase.rpc('respond_compensatory_request', {
      p_request_id: requestId,
      p_decision: decision
    });
    if (error) throw error;
    return data;
  },

  /** جلب التعويضيات المعتمدة ضمن نطاق تواريخ محدد (لتقارير البصمة والموقف المباشر) */
  async getApprovedCompensatoryInRange(
    startDate: string,
    endDate: string,
    employeeId?: string
  ): Promise<CompensatoryDayRecord[]> {
    let query = supabase
      .from('compensatory_days')
      .select('*')
      .eq('status', 'approved')
      .gte('compensatory_date', startDate)
      .lte('compensatory_date', endDate)
      .order('compensatory_date', { ascending: true });

    if (employeeId && employeeId !== 'all') {
      query = query.eq('employee_id', employeeId);
    }

    const { data, error } = await query;
    if (error) {
      console.warn('[compensatoryService] getApprovedCompensatoryInRange error:', error);
      return [];
    }
    return (data || []) as CompensatoryDayRecord[];
  },

  /** جلب كافة تعويضيات موظف معين (معتمدة/معلقة/مرفوضة) */
  async getEmployeeCompensatoryDays(employeeId: string): Promise<CompensatoryDayRecord[]> {
    const { data, error } = await supabase
      .from('compensatory_days')
      .select('*')
      .eq('employee_id', employeeId)
      .order('compensatory_date', { ascending: false })
      .limit(30);

    if (error) {
      console.warn('[compensatoryService] getEmployeeCompensatoryDays error:', error);
      return [];
    }
    return (data || []) as CompensatoryDayRecord[];
  },

  /** حذف تعويضية مسجلة */
  async deleteCompensatoryDay(id: string): Promise<void> {
    const { error } = await supabase.from('compensatory_days').delete().eq('id', id);
    if (error) throw error;
  }
};
