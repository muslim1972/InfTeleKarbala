import { detachedStatusAt, formatAdministrativeStatusBadge } from '../../../utils/employeeStatusHelpers';
import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../../lib/supabase';
import { fetchDailyAttendanceStats, baghdadDateStr, baghdadDayRange, type DailyAttendanceStats } from '../../../lib/attendanceHelpers';

export function useLiveAttendance(selectedGov?: string, customDateStr?: string) {
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detachedBadges, setDetachedBadges] = useState(new Map<string, string>());
  const [totalEmployees, setTotalEmployees] = useState(0);
  const [trueAbsentCount, setTrueAbsentCount] = useState(0);
  const [dutyInfo, setDutyInfo] = useState<DailyAttendanceStats | null>(null);
  // تاريخ بغداد المعتمد (لا UTC) — يتحدث تلقائياً عند منتصف ليل بغداد
  const [currentDateStr, setCurrentDateStr] = useState(() => baghdadDateStr());

  const effectiveDateStr = customDateStr || currentDateStr;
  const isLive = !customDateStr || customDateStr === baghdadDateStr();

  // Check for day changes (midnight transition — Baghdad time)
  useEffect(() => {
    if (!isLive) return;
    const intervalId = setInterval(() => {
      const newDateStr = baghdadDateStr();
      if (newDateStr !== currentDateStr) {
        setCurrentDateStr(newDateStr);
      }
    }, 60000); // Check every minute
    return () => clearInterval(intervalId);
  }, [currentDateStr, isLive]);

  const fetchInitialData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const dateStr = effectiveDateStr;
      const { startIso, endIso } = baghdadDayRange(dateStr);

      const gov = selectedGov || 'karbala';

      // 1. Fetch attendance records for the selected date
      const recordsRes = await supabase
        .from('attendance_records')
        .select('*, employee:profiles!attendance_records_employee_id_fkey(id, full_name, job_number, department_id, governorate), department:departments(name)')
        .gte('created_at', startIso)
        .lte('created_at', endIso);

      if (recordsRes.error) throw recordsRes.error;

      // Filter records for the current governorate if needed
      const filteredRecords = (gov && gov !== 'all') 
        ? (recordsRes.data || []).filter((r: any) => r.employee?.governorate === gov)
        : (recordsRes.data || []);


      // 2. Fetch active profiles count for current governorate (excluding retired/detached/kiosk)
      let pQuery = supabase
        .from('profiles')
        .select('id, is_retired, retirement_date, administrative_status, admin_status_detachment_date, admin_status_history')
        .in('role', ['user', 'admin']);

      if (gov && gov !== 'all') {
        pQuery = pQuery.eq('governorate', gov);
      }

      const countRes = await pQuery;
      if (countRes.error) throw countRes.error;
      const badges = new Map<string, string>();
      const activeProfilesCount = (countRes.data || []).filter((p: any) => {
        if (p.is_retired && (!p.retirement_date || dateStr >= p.retirement_date)) return false;
        const detached = detachedStatusAt(p, dateStr);
        if (detached) {
          badges.set(p.id, formatAdministrativeStatusBadge(detached));
          return false;
        }
        return true;
      }).length;
      setDetachedBadges(badges);
      setRecords(filteredRecords.filter((r: any) => r.status !== 'absent' || !badges.has(r.employee_id)));
      setTotalEmployees(activeProfilesCount);

      // 3. Compute accurate daily attendance stats (with holiday & shift worker schedule)
      const stats = await fetchDailyAttendanceStats(dateStr, gov);
      setDutyInfo(stats);
      setTrueAbsentCount(stats.absentCount);

    } catch (err: any) {
      console.error('Error fetching live attendance:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedGov, effectiveDateStr]);

  useEffect(() => {
    fetchInitialData();
    if (!isLive) return;

    const channel = supabase
      .channel('live-attendance-' + (selectedGov || 'all'))
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'attendance_records' },
        () => {
          fetchInitialData();
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [fetchInitialData, selectedGov, isLive]);

  return { 
    records, 
    allEmployees: dutyInfo?.allEmployees || [],
    loading, 
    error, 
    refetch: fetchInitialData, 
    totalEmployees, 
    detachedBadges,
    trueAbsentCount,
    dutyInfo,
    isLive,
    effectiveDateStr
  };
}
