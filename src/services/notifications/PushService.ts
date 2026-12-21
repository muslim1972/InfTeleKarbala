import { supabase } from '../../lib/supabase';

export interface PushNotificationOptions {
  subjectId?: string;
  title?: string;
  url?: string;
  data?: Record<string, any>;
  isBuzz?: boolean;
  type?: 'call' | 'chat' | 'buzz' | 'default';
}

/**
 * إرسال إشعار فوري آمن عبر دالة الخادم send-notification
 * يحفظ مفتاح OneSignal REST API في بيئة الخادم فقط بدون تسريبه للمتصفح
 */
export const sendPushNotification = async (
  recipientId: string,
  message: string,
  options?: PushNotificationOptions
): Promise<boolean> => {
  if (!recipientId || !message) {
    console.warn('sendPushNotification: Missing recipientId or message');
    return false;
  }

  try {
    let internalPath = options?.url;
    let absoluteUrl: string | undefined;

    if (internalPath && internalPath.startsWith('http')) {
      absoluteUrl = internalPath;
      try {
        const urlObj = new URL(internalPath);
        internalPath = urlObj.pathname + urlObj.search + urlObj.hash;
      } catch { /* اتركها كما هي إذا فشل التحليل */ }
    } else if (internalPath && typeof window !== 'undefined') {
      absoluteUrl = `${window.location.origin}${internalPath.startsWith('/') ? '' : '/'}${internalPath}`;
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return false;
    }

    const { data, error } = await supabase.functions.invoke('send-notification', {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
      body: {
        recipientId,
        subjectId: options?.subjectId,
        title: options?.title,
        message,
        url: absoluteUrl,
        data: {
          ...(options?.data || {}),
          path: internalPath,
        },
        isBuzz: Boolean(options?.isBuzz),
        type: options?.type || 'default',
      },
    });

    if (error) {
      console.warn('Push Edge Function error:', error);
      return false;
    }

    if (data?.delivered === false) return false;
    const hasErrors = Boolean(
      data?.error ||
      (Array.isArray(data?.errors) && data.errors.length > 0) ||
      (data?.errors && typeof data.errors === 'object' && Object.keys(data.errors).length > 0)
    );

    if (!data?.id || hasErrors) {
      console.warn('OneSignal delivery warning:', data?.error || data?.errors || data);
      if (!data?.id) return false;
    }

    return true;
  } catch (error) {
    console.warn('Failed to send push notification:', error);
    return false;
  }
};
