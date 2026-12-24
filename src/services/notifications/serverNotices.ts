import { supabase } from '../../lib/supabase';
import { sendPushNotification } from './PushService';

/** أحداث البصمة التي يصوغ الخادم إشعارها (D274) */
export type AttendanceNoticeKind =
  | 'morning_late' | 'morning_late_after_guard' | 'time_off_late' | 'morning_early' | 'time_off_early'
  | 'off_day' | 'early_morning'
  | 'official_duty' | 'midnight_audit' | 'time_leave_missing' | 'pending_request' | 'rejected_leave';

type NoticeRpc = 'ntf_attendance' | 'ntf_admin_notice' | 'ntf_roster_reminders';
interface NoticeRow { recipient_id: string; title: string; content: string }

/**
 * المتصفح لا يكتب في جدول الإشعارات. يسمّي الحدث، والخادم يتحقق منه ويحدد المستلمين والنص ويمنع التكرار،
 * ثم يُرسل الإشعار الفوري لمن أُدرج له إشعار جديد فقط.
 */
async function sendServerNotices(rpc: NoticeRpc, args: Record<string, unknown>, push: { subjectId?: string; url?: string }): Promise<number> {
  const { data, error } = await supabase.rpc(rpc, args);
  if (error) throw error;
  const rows = (data || []) as NoticeRow[];
  void Promise.allSettled(rows.map(n => sendPushNotification(n.recipient_id, n.content, { title: n.title, ...push })));
  return rows.length;
}

export async function sendAttendanceNotice(
  kind: AttendanceNoticeKind, employeeId: string, detail: { minutes?: number; dayLabel?: string } = {}, url?: string
): Promise<number> {
  try {
    return await sendServerNotices('ntf_attendance', {
      p_kind: kind, p_employee: employeeId, p_minutes: detail.minutes ?? null, p_detail: detail.dayLabel ?? null,
    }, { subjectId: employeeId, url });
  } catch (err) {
    console.warn('تعذر إرسال إشعار البصمة', kind, err); // لا يعطل البصمة
    return 0;
  }
}

/** إشعار إداري للموظف. يرمي الخطأ ليراه المشرف */
export const sendAdminNotice = (kind: 'device_revoked' | 'device_review' | 'leave_conflict', employeeId: string, ref: { requestId?: string; date?: string }) =>
  sendServerNotices('ntf_admin_notice', { p_kind: kind, p_employee: employeeId, p_ref: ref.requestId ?? null, p_date: ref.date ?? null }, { subjectId: employeeId });

export const sendRosterReminders = () => sendServerNotices('ntf_roster_reminders', {}, {});

/** مطالبة البديل بالبصمة عند مغادرة الأصيل أو عودته */
export async function promptSubstitute(action: 'check_in' | 'check_out'): Promise<void> {
  const { error } = await supabase.rpc('ntf_substitute_prompt', { p_action: action });
  if (error) console.warn('تعذر إشعار البديل', error.code);
}
