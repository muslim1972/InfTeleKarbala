import { supabase } from '../../../lib/supabase';

export interface DecisionState {
  can_approve: boolean;
  can_reject: boolean;
  can_return: boolean;
  /** نوع الطلب يقبل بديلاً، فيظهر الزر ولو كان معطلاً */
  show_return: boolean;
  started: boolean;
  short_notice: boolean;
  substitute_name: string | null;
  month_closed: string | null;
  next_change_ms: number | null;
}

/** ما يحق للمدير الآن، بساعة الخادم. تعذر القراءة لا يمنع القرار: الخادم يعيد الفحص عند التنفيذ. */
export async function fetchDecisionState(requestId: string): Promise<DecisionState | null> {
  const { data, error } = await supabase.rpc('lvx_decision_state', { p_request: requestId });
  return error ? null : (data as DecisionState | null);
}
