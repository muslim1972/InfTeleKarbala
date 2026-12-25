import { createRoot } from 'react-dom/client';
import RegularLeaveForm from '../../../src/features/regularLeave/components/RegularLeaveForm';
import { ApprovalModal } from '../../../src/features/requests/components/ApprovalModal';
import { buildRegularLeaveForm } from '../../../src/features/regularLeave/services/printRegularLeave';
import { MonthClosedCard } from '../../../src/features/leaveExecution';
const v = location.hash.slice(1); const root = document.getElementById('root')!;
const d = { id: 'a1b2c3d4-0000', governorate: 'karbala', employee: { full_name: 'محمد عبد الرضا جاسم الموسوي', job_number: '10452', position: 'مهندس أقدم', department: 'قسم الصيانة', dept_text: 'قسم الصيانة', section_text: 'شعبة البدالات', unit_text: null }, start_date: '2026-12-01', end_date: '2026-12-03', days: 3, unpaid_days: 1, reason: 'سفر عائلي إلى محافظة البصرة لمراجعة معاملة في دائرة التسجيل العقاري. '.repeat(v === 'print' ? 1 : 6), requested_at: '2026-11-29T07:10:00Z', shifts: null, ends_at: null, substitute: 'حيدر كاظم', approved_by: 'علي حسين عباس', approved_position: 'مدير قسم الصيانة', approved_at: '2026-11-29T09:30:00Z', cut_at: null, original_days: null, balance: 12, finance_by: 'زينب كريم', finance_at: '2026-12-07T06:00:00Z' };
if (v === 'print') root.innerHTML = buildRegularLeaveForm(d);
else if (v === 'printauto') root.innerHTML = buildRegularLeaveForm({ ...d, approved_by: 'اعتُمدت لإغلاق تقرير شهر كانون الأول', approved_position: null, approved_at: '2026-12-31T21:00:00Z', cut_at: '2026-12-06T05:02:00Z', original_days: 7 });
else createRoot(root).render(v === 'form' ? <div className="p-3 bg-slate-50"><RegularLeaveForm /></div>
  : v === 'card' ? <div className="p-4 bg-slate-50"><div className="bg-white rounded-xl border p-3"><h5 className="font-bold text-sm">تم اعتماده لإغلاق تقرير شهر كانون الأول</h5><p className="text-xs font-bold mt-1">طلب الموظف (محمد جاسم): إجازة زمنية يوم 2026-12-23 من 08:00 إلى 09:00.</p><MonthClosedCard onAcknowledge={() => {}} /></div></div>
  : <ApprovalModal request={{ id: 'a', user_id: 'x', start_date: '2026-12-29', end_date: '2026-12-30', days_count: 2, reason: 'سفر', status: 'pending', created_at: '', leave_type: 'regular', substitute_id: v === 'sub' ? 'x' : null, profiles: { full_name: 'محمد جاسم', job_number: '1' } }} onClose={() => {}} onProcessed={() => {}} />);
