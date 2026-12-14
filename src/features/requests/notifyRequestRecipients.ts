import { supabase } from '../../lib/supabase';
import { sendPushNotification } from '../../services/notifications';

// Push is secondary. The persisted inbox determines recipients, including substitutions.
export async function notifyRequestRecipients(requestId?: string) {
  if (!requestId) return;
  try {
    const { data, error } = await supabase.rpc('my_request_push_targets', { p_request: requestId });
    if (error || !Array.isArray(data)) throw new Error();
    await Promise.all([...new Set<string>(data)].map(id =>
      sendPushNotification(id, 'لديك إشعار طلب جديد. افتح التطبيق للاطلاع على التفاصيل.', {
        title: 'طلبات الموظفين', url: '/'
      })
    ));
  } catch {
    console.warn('تعذر إرسال التنبيه الخارجي للطلب المحفوظ.');
  }
}
