import { supabase } from '../../../lib/supabase';
import { startOfMonth, endOfMonth } from 'date-fns';

export const timesheetService = {
  async getMonthlyTimesheets(year: number, month: number, departmentId?: string, employeeId?: string, governorate?: string) {
    // month is 1-indexed (1 = Jan, 12 = Dec)
    // نوسّع نافذة الاستعلام ±1 يوم بتوقيت بغداد لاستيعاب شفتات الخفر العابرة لمنتصف الليل في أول وآخر الشهر،
    // ثم يوزّع المحرك timesheetPunchProjector كل بصمة على يومها التقويمي الفعلي (00:00..23:59) حصراً.
    const monthStart = startOfMonth(new Date(year, month - 1));
    const monthEnd = endOfMonth(new Date(year, month - 1));
    const start = new Date(monthStart.getTime() - 24 * 3600 * 1000).toISOString();
    const end = new Date(monthEnd.getTime() + 24 * 3600 * 1000).toISOString();

    const pageSize = 1000;
    const maxPages = 30;
    const allRows: any[] = [];

    for (let page = 0; page < maxPages; page++) {
      const from = page * pageSize;
      const to = from + pageSize - 1;

      let query = supabase
        .from('attendance_records')
        .select(`
          *,
          employee:profiles!inner!attendance_records_employee_id_fkey(id, full_name, job_number, department_id, work_schedule_id, governorate, is_retired, retirement_date, administrative_status, admin_status_entity, admin_status_order_number, admin_status_order_date, admin_status_detachment_date, admin_status_history),
          department:departments(name, governorate)
        `)
        .or(`and(check_in.gte.${start},check_in.lte.${end}),and(check_in.is.null,created_at.gte.${start},created_at.lte.${end})`)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);

      if (departmentId && departmentId !== 'all') {
        query = query.eq('department_id', departmentId);
      }

      if (employeeId && employeeId !== 'all') {
        query = query.eq('employee_id', employeeId);
      }

      if (governorate && governorate !== 'all') {
        query = query.eq('employee.governorate', governorate);
      }

      const { data, error } = await query;
      if (error) throw error;

      const batch = data || [];
      allRows.push(...batch);
      if (batch.length < pageSize) break;
    }

    return allRows;
  },

  async getDepartments(governorate?: string) {
    let query = supabase.from('departments').select('id, name, governorate').order('name');
    if (governorate && governorate !== 'all') {
      query = query.eq('governorate', governorate);
    }
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  },

  async getEmployees(departmentId?: string, governorate?: string) {
    let query = supabase
      .from('profiles')
      .select('id, full_name, job_number, department_id, work_schedule_id, governorate, is_retired, retirement_date, administrative_status, admin_status_entity, admin_status_order_number, admin_status_order_date, admin_status_detachment_date, admin_status_history')
      .order('full_name');
    if (departmentId && departmentId !== 'all') {
      query = query.eq('department_id', departmentId);
    }
    if (governorate && governorate !== 'all') {
      query = query.eq('governorate', governorate);
    }
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  },

  async getWorkSchedules() {
    const { data, error } = await supabase
      .from('work_schedules')
      .select('*, days:work_schedule_days(*)');
    if (error) throw error;
    return data || [];
  }
};
