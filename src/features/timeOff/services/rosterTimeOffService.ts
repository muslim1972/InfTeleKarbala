import { supabase } from '../../../lib/supabase';
import { sendPushNotification } from '../../../services/notifications';
import { submitTracked } from '../../requests/submissionAudit';
import type { TofSubmitResult } from './timeOffService';
import type { RosterBlock, RosterTimeOffSubtype } from '../policy/rosterTimeOffPolicy';

export interface RosterDayRequest {
  id: string;
  start_date: string;
  subtype: RosterTimeOffSubtype;
  start_time: string;
  end_time: string;
  minutes: number;
  status: 'pending' | 'approved';
  substitute_status: string | null;
  substitute_name: string | null;
  cancellation_status: string | null;
}

export interface RosterContext {
  is_roster: boolean;
  is_director?: boolean;
  anchor_label?: string | null;
  lead_id?: string | null;
  lead_name?: string | null;
  alternate_name?: string | null;
  blocks?: RosterBlock[];
  requests?: RosterDayRequest[];
}

/** كل ما يحتاجه النموذج لتاريخ واحد في طلب شبكة واحد */
export async function fetchRosterContext(date: string): Promise<RosterContext> {
  const { data, error } = await supabase.rpc('tof_roster_context', { p_date: date });
  if (error) throw error;
  return data as RosterContext;
}

export async function submitRosterTimeOff(params: {
  userId?: string;
  date: string;
  blockKey: string;
  subtype: RosterTimeOffSubtype;
  time: string;
  /** اختياري: بلا بديل يصل الطلب مباشرة إلى مدير القسم وبديله */
  substituteId: string | null;
  reason?: string;
}): Promise<TofSubmitResult> {
  const { data, error } = await submitTracked(params.userId, 'time_off', params.date, 'tof_roster_submit', {
    p_date: params.date,
    p_block_key: params.blockKey,
    p_subtype: params.subtype,
    p_time: `${params.time}:00`,
    p_substitute_id: params.substituteId,
    p_reason: params.reason?.trim() || null,
  });
  if (error) throw error;
  return data as TofSubmitResult;
}

export interface RosterExitCheck {
  blocked: boolean;
  message?: string;
  /** من يُنبَّه خارجياً: يعود ممتلئاً أول مرة فقط لكل طلب */
  notify?: string[];
}

/** هل بصمة الخروج محجوزة بانتظار البديل؟ الخادم يعيد الفحص نفسه عند تثبيت البصمة. */
export async function checkRosterExit(): Promise<RosterExitCheck> {
  const { data, error } = await supabase.rpc('tof_roster_exit_check');
  if (error) throw error;
  const result = data as RosterExitCheck;
  for (const id of result.notify ?? []) {
    void sendPushNotification(id, 'مناوب بانتظار تسليم الموقع. افتح التطبيق للاطلاع.', { title: 'تسليم المناوبة', url: '/' });
  }
  return result;
}

export async function releaseRosterExit(requestId: string, reason: string): Promise<{ success: boolean; message?: string }> {
  const { data, error } = await supabase.rpc('tof_release_exit', { p_request: requestId, p_reason: reason });
  if (error) throw error;
  const result = data as { success: boolean; message?: string; employee_id?: string };
  if (result.success && result.employee_id) {
    void sendPushNotification(result.employee_id, 'سُمح لك بالمغادرة. ثبّت بصمة الخروج الآن.', { title: 'تسليم المناوبة', url: '/' });
  }
  return result;
}

/** بعد رد البديل: تنبيه خارجي لصاحب الطلب، ولمدير القسم وبديله عند الموافقة */
export async function notifyAfterSubstituteReply(requestId: string): Promise<void> {
  try {
    const { data, error } = await supabase.rpc('tof_substitute_push_targets', { p_request: requestId });
    if (error || !Array.isArray(data)) return;
    await Promise.all((data as string[]).map(id =>
      sendPushNotification(id, 'لديك تحديث على طلب إجازة. افتح التطبيق للاطلاع.', { title: 'طلبات الموظفين', url: '/' })
    ));
  } catch {
    console.warn('تعذر إرسال التنبيه الخارجي بعد رد البديل.');
  }
}

// ─── إعادة التقديم بعد اعتذار البديل أو إعادة المدير ───────────────────────────────────────

export interface RosterRetry { date: string; subtype: RosterTimeOffSubtype; time: string }
export const ROSTER_RETRY_EVENT = 'tof_roster_retry';
let pendingRetry: string | null = null;

export const hasRosterRetry = () => pendingRetry !== null;

/** يفتح نموذج الزمنية نفسه معبأً بالطلب الذي اعتذر عنه البديل أو أعاده المدير لتحديد بديل */
export function openRosterRetry(requestId: string) {
  pendingRetry = requestId;
  window.dispatchEvent(new CustomEvent('switch_admin_view_mode', { detail: { mode: 'user' } }));
  window.dispatchEvent(new CustomEvent('switch_dashboard_tab', { detail: { tab: 'requests' } }));
  window.dispatchEvent(new CustomEvent('navigate_to_user_requests', { detail: { type: 'time_off' } }));
  window.dispatchEvent(new Event(ROSTER_RETRY_EVENT));
}

export async function takeRosterRetry(): Promise<RosterRetry | null> {
  const id = pendingRetry;
  if (!id) return null;
  pendingRetry = null;
  const { data, error } = await supabase.rpc('tof_roster_retry_data', { p_request: id });
  return error ? null : (data as RosterRetry | null);
}
