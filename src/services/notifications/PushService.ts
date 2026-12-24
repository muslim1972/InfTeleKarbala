import { supabase } from '../../lib/supabase';

/**
 * يطلب من الخادم إرسال الإشعار الفوري لما أحدثه المستخدم للتو (رسالة، مكالمة، طلب، قرار).
 * المتصفح لا يرسل مستلماً ولا نصاً: دالة push_flush تستخرجهما من القاعدة، وكل حدث يُرسل مرة واحدة (D275).
 */
async function invokePush(body: { test?: true }): Promise<boolean> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) return false;
    const { data, error } = await supabase.functions.invoke('send-notification', { body });
    if (error) throw error;
    return data?.delivered === true;
  } catch (error) {
    console.warn('تعذر الإشعار الفوري', error);
    return false;
  }
}

export const flushPush = () => invokePush({});
/** إشعار تجريبي للمستخدم نفسه */
export const sendTestPush = () => invokePush({ test: true });
