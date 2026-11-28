/**
 * OneSignalConfig.ts
 * إعدادات موفر الإشعارات OneSignal للبث المباشر الفوري من جانب العميل (Client-Side Direct Relay)
 * تُقرأ المفاتيح من متغيرات البيئة (.env) حصراً لمنع تسريبها في الكود المصدري أو مستودع Git
 */

export const ONESIGNAL_APP_ID = import.meta.env.VITE_ONESIGNAL_APP_ID || "beae0757-7abe-46a8-b223-8f6c65e47fb5";
export const ONESIGNAL_REST_KEY = import.meta.env.VITE_ONESIGNAL_REST_KEY || "";
export const ONESIGNAL_CALL_CHANNEL_ID = "3baae7ba-ec2d-483a-8c60-8aaefcd2ff08";
