// بدائل للاختبار: لا شبكة ولا قاعدة
const w = window as any;
export const supabase = { from: (table: string) => {
  const q: any = { select: () => q, eq: () => q, lte: () => q, gte: () => q,
    order: () => (table === 'temporary_work_hour_overrides' ? { ...q, then: (r: any) => r({ data: w.overrides ?? [], error: null }) } : q),
    maybeSingle: async () => { w.log.push(table); return w.failKind ? { data: null, error: new Error('x') } : { data: w.schedule, error: null }; },
    single: async () => { w.log.push(table); await new Promise(r => setTimeout(r, 30)); return w.fail ? { data: null, error: new Error('x') } : { data: { work_schedule: w.schedule }, error: null }; } };
  return q; } };
export const useAuth = () => ({ user: w.user });
export const useAttendance = () => ({ todayAttendance: null, attendanceHistory: [], stats: null, loading: false, error: null, loadTodayAttendance: w.noop, loadAttendanceHistory: w.noop, loadStats: w.noop });
export default function Stub() { return <div className="h-64" />; }
export const BiometricEnrollment = Stub;
export const supabaseUrl = 'http://t.localhost', supabaseAnonKey = 'x';
