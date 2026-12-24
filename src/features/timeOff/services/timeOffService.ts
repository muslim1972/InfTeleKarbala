import { supabase } from '../../../lib/supabase';
import { submitTracked } from '../../requests/submissionAudit';
import type { MorningTimeOffSubtype } from '../policy/timeOffPolicy';

export interface TofApproversInfo {
  lead_id: string | null;
  lead_name: string | null;
  alternate_id: string | null;
  alternate_name: string | null;
  anchor_label: string | null;
  is_director: boolean;
}

export interface TofSubmitResult {
  success: boolean;
  code?: string;
  message?: string;
  request_id?: string;
  minutes?: number;
  anchor?: string;
}

export interface TofHistoryRow {
  id: string;
  start_date: string;
  time_off_subtype: MorningTimeOffSubtype | null;
  leave_start_time: string | null;
  leave_end_time: string | null;
  time_duration_minutes: number | null;
  status: string;
  cancellation_status: string | null;
  notes: string | null;
  reason: string | null;
  created_at: string;
  decided_by: string | null;
  decider_name: string | null;
  decider_position: string | null;
  adjusted_count: number;
}

export interface TofDeciderLabel {
  user_id: string;
  full_name: string;
  position_label: string;
}

export async function fetchMyApprovers(): Promise<TofApproversInfo | null> {
  const { data, error } = await supabase.rpc('tof_my_approvers');
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return (row as TofApproversInfo) || null;
}

export async function submitMorningTimeOff(params: {
  userId?: string;
  date: string;
  subtype: MorningTimeOffSubtype;
  startTime: string;
  endTime: string;
  reason?: string;
}): Promise<TofSubmitResult> {
  const { data, error } = await submitTracked(
    params.userId,
    'time_off',
    params.date,
    'tof_submit_morning',
    {
      p_date: params.date,
      p_subtype: params.subtype,
      p_start: `${params.startTime}:00`,
      p_end: `${params.endTime}:00`,
      p_reason: params.reason?.trim() || null,
    }
  );
  if (error) throw error;
  return data as TofSubmitResult;
}

export async function fetchMyTimeOffHistory(fromDate: string, toDate: string): Promise<TofHistoryRow[]> {
  const { data, error } = await supabase.rpc('tof_get_my_history', {
    p_from: fromDate,
    p_to: toDate,
  });
  if (error) throw error;
  return (data as TofHistoryRow[]) || [];
}

export async function cancelTimeOffRequest(requestId: string): Promise<void> {
  const { error } = await supabase.rpc('modify_leave_request', {
    p_request_id: requestId,
    p_modification_type: 'canceled',
    p_cancellation_reason: 'إلغاء بواسطة الموظف من نموذج الإجازات الزمنية',
  });
  if (error) throw error;
}

export async function fetchDeciderLabels(userIds: string[]): Promise<Record<string, TofDeciderLabel>> {
  const clean = [...new Set(userIds.filter(Boolean))];
  if (clean.length === 0) return {};
  const { data, error } = await supabase.rpc('tof_get_decider_labels', { p_user_ids: clean });
  if (error) return {};
  const map: Record<string, TofDeciderLabel> = {};
  for (const row of (data as TofDeciderLabel[]) || []) {
    map[row.user_id] = row;
  }
  return map;
}

export interface InquiryActionResult {
  success: boolean;
  message?: string;
  employee_id?: string;
  deadline_at?: string;
  admin_recipient_id?: string;
  biometric_ids?: string[];
  employee_name?: string;
}

export async function sendInquiry(inquiryId: string): Promise<InquiryActionResult> {
  const { data, error } = await supabase.rpc('tof_inquiry_send', { p_inquiry_id: inquiryId });
  if (error) throw error;
  return data as InquiryActionResult;
}

export async function answerInquiry(inquiryId: string, responseText: string): Promise<InquiryActionResult> {
  const { data, error } = await supabase.rpc('tof_inquiry_answer', {
    p_inquiry_id: inquiryId,
    p_response: responseText,
  });
  if (error) throw error;
  return data as InquiryActionResult;
}

export async function acknowledgeInquiry(inquiryId: string, role: 'admin' | 'biometric'): Promise<{ success: boolean; message?: string }> {
  const { data, error } = await supabase.rpc('tof_inquiry_ack', {
    p_inquiry_id: inquiryId,
    p_role: role,
  });
  if (error) throw error;
  return data as { success: boolean; message?: string };
}
