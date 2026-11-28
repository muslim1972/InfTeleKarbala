export interface PushNotificationOptions {
  title?: string;
  url?: string;
  data?: Record<string, any>;
  isBuzz?: boolean;
  type?: 'call' | 'chat' | 'buzz' | 'default';
}

import { ONESIGNAL_APP_ID, ONESIGNAL_REST_KEY, ONESIGNAL_CALL_CHANNEL_ID } from './OneSignalConfig';

/**
 * إرسال إشعار فوري مباشر من هاتف الراسل/المستخدم إلى OneSignal
 * هذا المسار المباشر يضمن وصول الإشعار في أجزاء من الثانية دون الاعتماد على خادم السيرفر المعزول
 */
export const sendPushNotification = async (
  recipientId: string,
  message: string,
  options?: PushNotificationOptions
): Promise<void> => {
  if (!recipientId || !message) {
    console.warn('sendPushNotification: Missing recipientId or message');
    return;
  }

  try {
    let internalPath = options?.url;
    if (internalPath && internalPath.startsWith('http')) {
      try {
        const urlObj = new URL(internalPath);
        internalPath = urlObj.pathname + urlObj.search + urlObj.hash;
      } catch { /* اتركها كما هي إذا فشل التحليل */ }
    }

    const isBuzz = Boolean(options?.isBuzz);
    const type = options?.type || 'default';
    const androidCategory = type === 'call' ? 'call' : 'msg';

    const payload = {
      app_id: ONESIGNAL_APP_ID,
      include_aliases: { external_id: [recipientId] },
      include_external_user_ids: [recipientId],
      target_channel: "push",
      contents: { en: message, ar: message },
      headings: { 
        en: isBuzz ? "🚨 ALERT 🚨" : (options?.title || "New Notification"), 
        ar: isBuzz ? "🚨 تنبيه عاجل 🚨" : (options?.title || "تنبيه جديد") 
      },
      data: {
        ...(options?.data || {}),
        path: internalPath,
        type: type,
        isBuzz: isBuzz
      },
      android_channel_id: ONESIGNAL_CALL_CHANNEL_ID,
      android_category: androidCategory,
      content_available: true,
      priority: 10,
      android_visibility: 1,
      ttl: 3600,
      ...(isBuzz ? {
        android_sound: "buzz",
        ios_sound: "buzz.wav",
        android_vibration_pattern: [200, 100, 200, 100, 1000]
      } : {})
    };

    const response = await fetch('https://api.onesignal.com/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Key ${ONESIGNAL_REST_KEY}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000)
    });

    if (!response.ok) {
      console.warn(`Direct push returned status ${response.status}`);
    }
  } catch (error) {
    console.warn('Failed to send direct push notification:', error);
  }
};
