import { supabase } from '../../../lib/supabase';
import { sendPushNotification } from '../../../services/notifications';
import { submitTracked } from '../../requests/submissionAudit';
import type { LeaveShift, LeaveShiftKey } from '../policy/regularLeavePolicy';

export interface RegularLeaveContext {
  is_roster: boolean;
  is_director: boolean;
  has_approver: boolean;
  anchor_label: string | null;
  lead_name: string | null;
  alternate_name: string | null;
  min_date: string;
  off_reason: string | null;
  shifts: LeaveShift[];
}

/** كل ما يحتاجه النموذج لتاريخ واحد في طلب شبكة واحد */
export async function fetchRegularLeaveContext(date: string, source: string | null): Promise<RegularLeaveContext> {
  const { data, error } = await supabase.rpc('rlv_context', { p_date: date, p_source: source });
  if (error) throw error;
  return data as RegularLeaveContext;
}

export interface SubmitResult { success: boolean; message?: string; request_id?: string; code?: string }

export async function submitRegularLeave(p: {
  userId?: string; date: string; days: number | null; shifts: LeaveShiftKey[] | null; withPay: boolean;
  substituteId: string | null; reason: string; images: string[]; source: string | null;
}): Promise<SubmitResult> {
  const { data, error } = await submitTracked(p.userId, 'regular', p.date, 'rlv_submit', {
    p_date: p.date, p_days: p.days, p_shifts: p.shifts, p_with_pay: p.withPay, p_substitute: p.substituteId,
    p_reason: p.reason.trim(), p_images: p.images, p_source: p.source,
  });
  if (error) throw error;
  return data as SubmitResult;
}

export interface ActiveRegularLeave {
  id: string;
  start_date: string;
  end_date: string;
  days_count: number;
  leave_shifts: LeaveShiftKey[] | null;
  status: 'pending' | 'approved';
  substitute_id: string | null;
  substitute_status: string | null;
  cancellation_status: string | null;
}

/** الطلبات المعلقة، والإجازات المعتمدة التي لم تنتهِ */
export async function fetchActiveRegularLeaves(userId: string, today: string): Promise<ActiveRegularLeave[]> {
  const { data, error } = await supabase
    .from('leave_requests')
    .select('id, start_date, end_date, days_count, leave_shifts, status, substitute_id, substitute_status, cancellation_status')
    .eq('user_id', userId)
    .eq('leave_type', 'regular')
    .or('is_mandatory.is.null,is_mandatory.eq.false')
    .or(`status.eq.pending,and(status.eq.approved,end_date.gte.${today})`)
    .order('start_date', { ascending: true })
    .limit(10);
  if (error) throw error;
  return (data ?? []) as ActiveRegularLeave[];
}

/** المعلق يُسحب فوراً، والمعتمد قبل بدايته يصل طلب إلغائه إلى المدير */
export async function withdrawRegularLeave(id: string): Promise<{ success: boolean; message?: string; request_id?: string }> {
  const { data, error } = await supabase.rpc('modify_leave_request', {
    p_request_id: id, p_modification_type: 'canceled', p_cancellation_reason: 'إلغاء بواسطة الموظف',
  });
  if (error) throw error;
  return data;
}

// ─── تعبئة النموذج: تعديل، أو إعادة لتحديد بديل، أو اعتذار البديل ─────────────

export interface RegularLeaveDraft {
  id: string; date: string; days: number; shifts: LeaveShiftKey[] | null; with_pay: boolean;
  reason: string | null; images: string[]; need_substitute: boolean;
}

export async function fetchRegularLeaveDraft(id: string): Promise<RegularLeaveDraft | null> {
  const { data, error } = await supabase.rpc('rlv_retry_data', { p_request: id });
  if (error) throw error;
  return data as RegularLeaveDraft | null;
}

export const REGULAR_RETRY_EVENT = 'rlv_retry';
let pendingRetry: string | null = null;
export const hasRegularLeaveRetry = () => pendingRetry !== null;
export function takeRegularLeaveRetry(): string | null {
  const id = pendingRetry;
  pendingRetry = null;
  return id;
}
/** يفتح نموذج الإجازة الاعتيادية معبأً بالطلب المُعاد */
export function openRegularLeaveRetry(requestId: string) {
  pendingRetry = requestId;
  window.dispatchEvent(new CustomEvent('switch_admin_view_mode', { detail: { mode: 'user' } }));
  window.dispatchEvent(new CustomEvent('switch_dashboard_tab', { detail: { tab: 'requests' } }));
  window.dispatchEvent(new CustomEvent('navigate_to_user_requests', { detail: { type: 'regular' } }));
  window.dispatchEvent(new Event(REGULAR_RETRY_EVENT));
}

// ─── قرار المدير الثالث: إعادة لتحديد بديل ────────────────────────────────────

export async function canReturnForSubstitute(requestId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('rlv_can_return', { p_request: requestId });
  return !error && data === true;
}

export async function returnForSubstitute(requestId: string): Promise<void> {
  const { data, error } = await supabase.rpc('rlv_return_for_substitute', { p_request: requestId });
  if (error) throw error;
  if (!data?.success) throw new Error(data?.message || 'تعذرت إعادة الطلب');
  void sendPushNotification(data.employee_id, 'أُعيد طلبك لتحديد موظف بديل. افتح التطبيق للاطلاع.', { title: 'طلبات الموظفين', url: '/' });
}

// ─── البصمة أثناء الإجازة ────────────────────────────────────────────────────

export interface LeaveCutPreview { requestId: string; message: string }

/** هل تقطع البصمة الآن إجازة قائمة؟ تعذر الفحص لا يمنع البصمة. الطرفية العامة تمرر عميلها المعزول. */
export async function previewPunchDuringLeave(employeeId: string, client: Pick<typeof supabase, 'rpc'> = supabase): Promise<LeaveCutPreview | null> {
  try {
    const { data, error } = await client.rpc('rlv_punch_preview', { p_employee: employeeId });
    if (error) throw error;
    return data?.cut ? { requestId: data.request_id, message: data.message } : null;
  } catch {
    console.warn('تعذر فحص أثر البصمة على الإجازة.');
    return null;
  }
}

/**
 * الاعتيادية المنتهية من 2026-12-25 فصاعداً تُطبع من مسار الإضبارة وحده (rlv_finalize)،
 * فلا تظهر في قائمة الطباعة القديمة حتى لا تُطبع مرتين.
 */
export const LEGACY_PRINT_QUEUE_FILTER = 'leave_type.neq.regular,end_date.lt.2026-12-25,is_mandatory.eq.true';

// ─── الإضبارة: موافقة المالية ثم الطباعة ─────────────────────────────────────

export async function approveDossier(requestId: string): Promise<string> {
  const { data, error } = await supabase.rpc('rlv_finance_approve', { p_request: requestId });
  if (error) throw error;
  if (!data?.success) throw new Error(data?.message || 'تعذرت الموافقة');
  return data.message;
}

/** يطبع الاستمارة. التوثيق يقع مرة واحدة بعد تأكيد موظف الطابعة، وإعادة الطباعة لا تغيّر شيئاً. */
export async function printDossier(requestId: string, confirm: boolean): Promise<boolean> {
  const [{ data, error }, { printRegularLeaveForm }] = await Promise.all([
    supabase.rpc('rlv_print_data', { p_request: requestId }),
    import('./printRegularLeave'),
  ]);
  if (error) throw error;
  const printed = await printRegularLeaveForm(data, confirm);
  if (!printed || !confirm) return printed;
  const receipt = await supabase.rpc('rlv_mark_printed', { p_request: requestId });
  if (receipt.error) throw receipt.error;
  if (!receipt.data?.success) throw new Error(receipt.data?.message || 'تعذر توثيق الطباعة');
  return true;
}
