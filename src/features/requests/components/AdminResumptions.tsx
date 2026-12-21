import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { supabase } from '../../../lib/supabase';
import { getAdministrativeStatusLabel } from '../../../utils/employeeStatusHelpers';
import { formatDate } from '../../../utils/formatDate';
import { extractStorageBucketAndPath, useSignedStorageUrl } from '../../../utils/storageUrlResolver';

type PendingResumption = {
  id: string;
  full_name: string;
  job_number: string;
  administrative_status: string;
  admin_status_detachment_date?: string;
  effective_date: string;
  leave_order_number?: string;
  leave_order_date?: string;
  attachment_url?: string;
};

function OrderAttachment({ url }: { url: string }) {
  const valid = extractStorageBucketAndPath(url)?.bucket === 'leave-order-attachments';
  const href = useSignedStorageUrl(valid ? url : undefined);
  return href
    ? <a className="text-blue-600 underline" target="_blank" rel="noopener noreferrer" href={href}>معاينة الكتاب</a>
    : <span>المرفق غير متاح حالياً</span>;
}

/** صندوق اعتماد مستقل عن الإشعارات. يحدد الخادم صلاحية المسؤول وبديله ونطاق المحافظة. */
export function AdminResumptions() {
  const [rows, setRows] = useState<PendingResumption[]>([]);
  const [reload, setReload] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<{ id: string; action: 'approved' | 'rejected' }>();

  useEffect(() => {
    let active = true;
    void supabase.rpc('list_pending_admin_resumptions').then(({ data, error }) => {
      if (!active) return;
      setFailed(Boolean(error));
      setRows(Array.isArray(data) ? data : []);
    });
    return () => { active = false; };
  }, [reload]);

  async function confirmDecision() {
    if (!decision || busy) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('process_hr_movement_finance', {
        p_request_id: decision.id, p_action: decision.action, p_notes: null,
      });
      if (error || !data?.success) {
        toast.error(data?.message || 'تعذّر تأكيد القرار. راجع قائمة المباشرات.');
        setReload(n => n + 1);
        return;
      }
      setRows(current => current.filter(row => row.id !== decision.id));
      toast.success(decision.action === 'approved' ? 'اعتُمدت المباشرة وانتهى الإعفاء' : 'رُفض الطلب وبقي الإعفاء سارياً');
    } finally {
      setBusy(false);
      setDecision(undefined);
    }
  }

  if (failed) return <button type="button" className="text-sm underline" onClick={() => setReload(n => n + 1)}>تعذر تحميل المباشرات. إعادة المحاولة</button>;
  if (!rows.length) return null;
  return (
    <section className="space-y-3 rounded-2xl border border-emerald-500/40 bg-emerald-500/5 p-4 text-sm">
      <h2 className="font-bold">طلبات المباشرة بانتظار اعتمادك ({rows.length})</h2>
      {rows.map(row => (
        <article key={row.id} className="space-y-2 border-t border-emerald-500/20 pt-3">
          <h3 className="font-bold">{row.full_name} <bdi>{row.job_number}</bdi> · {getAdministrativeStatusLabel(row.administrative_status)}</h3>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <span>الانفكاك <bdi>{formatDate(row.admin_status_detachment_date) || 'غير مسجّل'}</bdi></span>
            <span>المباشرة <bdi>{formatDate(row.effective_date)}</bdi></span>
            {row.leave_order_number && <span>رقم الكتاب <bdi>{row.leave_order_number}</bdi></span>}
            {row.leave_order_date && <span>تاريخه <bdi>{formatDate(row.leave_order_date)}</bdi></span>}
            {row.attachment_url && <OrderAttachment url={row.attachment_url} />}
          </div>
          <fieldset disabled={busy} className="flex flex-wrap items-center gap-3">
            {decision?.id === row.id ? (
              <>
                <span>{decision.action === 'approved' ? 'تأكيد إنهاء الإعفاء من يوم المباشرة؟' : 'تأكيد الرفض والإبقاء على الإعفاء؟'}</span>
                <button type="button" className="rounded-lg bg-blue-700 px-4 py-2 text-white" onClick={confirmDecision}>تأكيد</button>
                <button type="button" className="rounded-lg border px-4 py-2" onClick={() => setDecision(undefined)}>إلغاء</button>
              </>
            ) : (
              <>
                <button type="button" className="rounded-lg bg-emerald-700 px-4 py-2 text-white" onClick={() => setDecision({ id: row.id, action: 'approved' })}>اعتماد المباشرة</button>
                <button type="button" className="rounded-lg border border-rose-500 px-4 py-2 text-rose-700 dark:text-rose-300" onClick={() => setDecision({ id: row.id, action: 'rejected' })}>رفض</button>
              </>
            )}
          </fieldset>
        </article>
      ))}
    </section>
  );
}
