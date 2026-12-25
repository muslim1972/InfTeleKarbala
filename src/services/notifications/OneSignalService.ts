import { supabase } from '../../lib/supabase';
import { ONESIGNAL_APP_ID } from './OneSignalConfig';

/**
 * اشتراك الإشعارات الفورية (D280).
 * الإذن وحده لا يكفي: الهاتف مشترك فعلاً إن كان لديه رمز دفع (token). `optedIn` في المكتبة لا يفحص الرمز، و`optIn()` لا ينشئه؛
 * الذي ينشئه `Notifications.requestPermission()`، ولا يظهر نافذة إن كان الإذن ممنوحاً.
 */
export type PushState = 'active' | 'incomplete' | 'default' | 'denied' | 'unsupported';
export type PushResult = { ok: boolean; subscriptionId?: string | null; reason?: string };

const CHECK_KEY = 'push_check';
// نطاق مستقل عن عامل التطبيق (sw.js)، حتى لا يستبدل أحدهما الآخر عند كل فتح
const PUSH_SCOPE = '/push/onesignal/';

let ready: Promise<boolean> | null = null;
let isInitialized = false;
let currentUserId: string | null = null;
let syncing: Promise<unknown> = Promise.resolve();

const getOS = () => (typeof window !== 'undefined' ? (window as any).OneSignal : null);
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
const within = <T,>(work: Promise<T>, ms: number, fallback: T) => Promise.race([work, wait(ms).then(() => fallback)]);

/** تهيئة واحدة لكل فتح. إن فشلت (انقطاع الإنترنت مثلاً) تُعاد عند الفتح التالي */
const start = (): Promise<boolean> => {
  if (typeof window === 'undefined') return Promise.resolve(false);
  ready ??= new Promise<boolean>((resolve) => {
    const win = window as any;
    win.OneSignalDeferred = win.OneSignalDeferred || [];
    win.OneSignalDeferred.push(async (OneSignal: any) => {
      try {
        await OneSignal.init({
          appId: ONESIGNAL_APP_ID,
          allowLocalhostAsSecureOrigin: true,
          serviceWorkerOverrideForTypical: true, // بدونه تتجاهل المكتبة المسار والنطاق التاليين
          path: '/',
          serviceWorkerPath: 'OneSignalSDKWorker.js',
          serviceWorkerParam: { scope: PUSH_SCOPE },
        });
        isInitialized = true;
      } catch (e) {
        console.warn('تعذرت تهيئة الإشعارات', e);
      }
      resolve(isInitialized);
    });
  });
  return ready;
};

export const initializeOneSignal = async (): Promise<void> => {
  await within(start(), 8000, false);
};

export const checkNotificationStatus = (): NotificationPermission =>
  typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default';

/** حالة هذا الجهاز كما هي، لا حالة الإذن وحدها */
export const getPushState = async (): Promise<PushState> => {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (Notification.permission !== 'granted') return Notification.permission;
  await initializeOneSignal();
  return getOS()?.User?.PushSubscription?.token ? 'active' : 'incomplete';
};

/** الاشتراك القديم على نطاق التطبيق لم يعد مستعملاً؛ إلغاؤه يمنع وصول الإشعار مرتين */
const dropRootSubscription = async () => {
  const reg = await navigator.serviceWorker?.getRegistration('/');
  if (reg && new URL(reg.scope).pathname === '/') await (await reg.pushManager?.getSubscription())?.unsubscribe();
};

/** رمز جديد من المتصفح: OneSignal لا تعيد تفعيل رمز عطلته هي، والمكتبة لا تعلم بتعطيله */
const renewToken = async (OS: any) => {
  const reg = await navigator.serviceWorker?.getRegistration(PUSH_SCOPE);
  if (reg && new URL(reg.scope).pathname === PUSH_SCOPE) await (await reg.pushManager?.getSubscription())?.unsubscribe();
  await OS.Notifications.requestPermission();
};

/** ما تعرفه OneSignal عن هذا الجهاز ضمن حساب المستخدم. الخادم يجيب عن صاحب الجلسة وحده */
const remoteState = async (subscriptionId: string): Promise<string> => {
  const { data, error } = await supabase.functions.invoke('send-notification', { body: { check: subscriptionId } });
  return error ? 'unknown' : String(data?.state ?? 'unknown');
};

const checkStamp = (userId: string) => `${userId}|${new Date().toISOString().slice(0, 10)}`;

const sync = async (userId: string, check: boolean): Promise<PushResult> => {
  const stale = () => currentUserId !== userId;
  const OS = getOS();
  if (!OS || !isInitialized) return { ok: false, reason: 'تعذر الوصول إلى خدمة الإشعارات. تأكد من الإنترنت ثم أعد فتح التطبيق' };
  if (stale()) return { ok: false };
  const push = OS.User.PushSubscription;

  await OS.login(userId);
  if (checkNotificationStatus() !== 'granted') return { ok: false, reason: 'لم يُمنح إذن الإشعارات على هذا الجهاز' };
  if (!push.optedIn) await push.optIn();
  if (!push.token) await OS.Notifications.requestPermission();
  if (!push.token) return { ok: false, subscriptionId: push.id, reason: 'لم يُصدر المتصفح رمز الإشعارات. تأكد من الإنترنت وخدمات Google على الجهاز' };
  await dropRootSubscription().catch(() => {});
  if (stale()) return { ok: false };

  if (check && push.id) {
    const state = await remoteState(push.id);
    if (stale()) return { ok: false };
    if (state === 'disabled') await renewToken(OS);
    else if (state === 'missing') {
      // الجهاز مسجل محلياً باسم الحساب، وOneSignal لا تربطه به
      await OS.logout();
      if (stale()) return { ok: false };
      await OS.login(userId);
    }
    if (state !== 'unknown') localStorage.setItem(CHECK_KEY, checkStamp(userId));
  }
  return push.token ? { ok: true, subscriptionId: push.id } : { ok: false, reason: 'لم يكتمل تجديد الاشتراك. أعد المحاولة' };
};

/** يعمل واحد فقط في كل مرة */
const runSync = (userId: string, check: boolean): Promise<PushResult> => {
  const run = syncing.then(() => sync(userId, check)).catch((e: any): PushResult => ({ ok: false, reason: e?.message || 'خطأ أثناء تفعيل الاشتراك' }));
  syncing = run;
  return run;
};

export const ensurePushSubscribed = async (userId?: string): Promise<PushResult> => {
  const target = userId || currentUserId;
  if (!target) return { ok: false, reason: 'سجّل الدخول أولاً' };
  currentUserId = target;
  await initializeOneSignal();
  return within(runSync(target, true), 20000, { ok: false, reason: 'خدمة الإشعارات بطيئة الآن. أعد المحاولة بعد قليل' });
};

/** الإذن الأصلي أولاً، قبل أي انتظار، لأن المتصفح يشترط أن يلي ضغطة المستخدم مباشرة */
export const requestNotificationPermission = async (userId?: string): Promise<PushResult> => {
  if (typeof window === 'undefined' || !('Notification' in window)) return { ok: false, reason: 'هذا المتصفح لا يدعم الإشعارات' };
  if (Notification.permission === 'default') await Notification.requestPermission();
  if (checkNotificationStatus() !== 'granted') return { ok: false, reason: 'لم يُمنح إذن الإشعارات' };
  return ensurePushSubscribed(userId);
};

let listenersAttached = false;

/**
 * نغمة تنبيه قصيرة جداً (0.35 ثانية) عبر WebAudio عند وصول إشعار والتطبيق مفتوح
 * لا تستخدم عنصر Audio لملف طويل حتى لا يفتح مشغل الوسائط في ستارة الهاتف
 */
const playShortChime = () => {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };

    playTone(880, now, 0.14);
    playTone(1174.66, now + 0.12, 0.2);

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 500);
  } catch { /* ignore audio block */ }
};

export const initOneSignal = async (userId: string) => {
  if (typeof window === 'undefined' || !userId) return;
  currentUserId = userId;
  if (!(await start()) || currentUserId !== userId) return;
  const OS = getOS();

  if (!listenersAttached) {
    listenersAttached = true;
    OS.Notifications.addEventListener('foregroundWillDisplay', () => playShortChime());
    OS.Notifications.addEventListener('click', (event: any) => {
      const targetPath = event?.notification?.additionalData?.path;
      if (!targetPath) return;
      if ((window as any).navigateApp) (window as any).navigateApp(targetPath);
      else window.location.href = targetPath;
    });
  }

  const result = await runSync(userId, false);
  if (!result.ok) {
    if (result.reason) console.info('الإشعارات الفورية غير مفعلة:', result.reason);
    return;
  }
  // المطابقة مع OneSignal مرة في اليوم لكل جهاز، موزعة زمنياً عند ذروة الفتح الصباحي
  if (localStorage.getItem(CHECK_KEY) === checkStamp(userId)) return;
  await wait(5000 + Math.random() * 25000);
  if (currentUserId === userId) await runSync(userId, true);
};

/** يفصل الجهاز عن الحساب. من يستدعيه ينتظره قبل إعادة تحميل الصفحة، وإلا بقيت إشعارات الحساب تصل إلى الجهاز */
export const logoutOneSignal = async () => {
  currentUserId = null;
  if (!isInitialized) return;
  try {
    await within(Promise.resolve(getOS()?.logout?.()), 3500, undefined); // يكتمل عادة في نحو ثانيتين
  } catch { /* لا يمنع الخروج */ }
};
