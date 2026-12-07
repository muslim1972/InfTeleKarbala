import { ONESIGNAL_APP_ID } from './OneSignalConfig';

const APP_ID = ONESIGNAL_APP_ID;

let initPromise: Promise<void> | null = null;
let isInitialized = false;
let currentLoggedInUserId: string | null = null;

const getOS = () => {
  return (typeof window !== 'undefined') ? (window as any).OneSignal : null;
};

/**
 * تهيئة OneSignal محلياً باستخدام السكريبت المرفق (v16)
 */
export const initializeOneSignal = (): Promise<void> => {
  if (typeof window === 'undefined') return Promise.resolve();
  if (isInitialized) return Promise.resolve();

  if (initPromise) return initPromise;

  initPromise = new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      if (!isInitialized) {
        initPromise = null;
      }
      resolve();
    }, 8000);

    const finish = () => {
      window.clearTimeout(timer);
      resolve();
    };

    const win = window as any;
    win.OneSignalDeferred = win.OneSignalDeferred || [];
    win.OneSignalDeferred.push(async function (OneSignal: any) {
      try {
        if (!isInitialized) {
          await OneSignal.init({
            appId: APP_ID,
            allowLocalhostAsSecureOrigin: true,
            serviceWorkerParam: { scope: '/' },
            serviceWorkerPath: 'OneSignalSDKWorker.js',
          });
          isInitialized = true;
        }
      } catch (e: any) {
        if (String(e).includes('already initialized')) {
          isInitialized = true;
        }
      }
      finish();
    });

    // Fallback if OneSignal is already loaded and not using Deferred
    if (win.OneSignal && typeof win.OneSignal.init === 'function' && !isInitialized) {
      win.OneSignal.init({
        appId: APP_ID,
        allowLocalhostAsSecureOrigin: true,
        serviceWorkerParam: { scope: '/' },
        serviceWorkerPath: 'OneSignalSDKWorker.js',
      })
        .then(() => {
          isInitialized = true;
          finish();
        })
        .catch((e: any) => {
          if (String(e).includes('already initialized')) {
            isInitialized = true;
          }
          finish();
        });
    }
  });

  return initPromise;
};

export const ensurePushSubscribed = async (userId?: string): Promise<{ ok: boolean; subscriptionId?: string | null; reason?: string }> => {
  if (typeof window === 'undefined') return { ok: false, reason: 'no-window' };
  const targetUserId = userId || currentLoggedInUserId;
  if (targetUserId) currentLoggedInUserId = targetUserId;

  await initializeOneSignal();
  const OS = getOS();
  if (!OS || !isInitialized) {
    return { ok: false, reason: 'OneSignal SDK لم يكتمل تحميله بعد — تأكد من الإنترنت أو حدّث الصفحة' };
  }

  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      await OS.User?.PushSubscription?.optIn?.();
    }
    if (targetUserId && OS.login) {
      await OS.login(targetUserId);
    }
    const subId = OS.User?.PushSubscription?.id || null;
    const optedIn = Boolean(OS.User?.PushSubscription?.optedIn);
    if (!subId || !optedIn) {
      return { ok: false, subscriptionId: subId, reason: 'لم يكتمل تسجيل اشتراك المتصفح في خدمة الإشعارات' };
    }
    return { ok: true, subscriptionId: subId };
  } catch (e: any) {
    return { ok: false, reason: e?.message || 'خطأ أثناء تفعيل الاشتراك' };
  }
};

export const requestNotificationPermission = async (userId?: string): Promise<boolean> => {
  if (typeof window === 'undefined') return false;
  if (userId) currentLoggedInUserId = userId;
  try {
    // 1. طلب الإذن الأصلي فوراً للحفاظ على إيماءة النقر (User Gesture) في Android/iOS PWA
    let nativeGranted = 'Notification' in window && Notification.permission === 'granted';
    if ('Notification' in window && Notification.permission === 'default') {
      const res = await Notification.requestPermission();
      nativeGranted = res === 'granted';
    }

    // 2. إكمال تهيئة OneSignal وتسجيل الاشتراك وربط المستخدم
    await initializeOneSignal();
    const OS = getOS();
    if (isInitialized && OS) {
      if (!nativeGranted && OS.Notifications?.requestPermission) {
        const accepted = await OS.Notifications.requestPermission();
        nativeGranted = Boolean(accepted) || ('Notification' in window && Notification.permission === 'granted');
      }
      if (nativeGranted) {
        await ensurePushSubscribed(userId);
      }
    }

    return nativeGranted || checkNotificationStatus() === 'granted';
  } catch { /* silent fail */ }
  return checkNotificationStatus() === 'granted';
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
  currentLoggedInUserId = userId;
  try {
    await initializeOneSignal();
    const OS = getOS();
    if (!OS || !isInitialized) return;

    if (OS.login) {
      await OS.login(userId);
    }

    if (OS.Notifications) {
      if ('Notification' in window && Notification.permission === 'granted') {
        try {
          await OS.User?.PushSubscription?.optIn?.();
        } catch { /* ignore optIn error */ }
      }

      if (!listenersAttached) {
        listenersAttached = true;

        OS.Notifications.addEventListener('foregroundWillDisplay', () => {
          playShortChime();
        });

        OS.Notifications.addEventListener('click', (event: any) => {
          const data = event?.notification?.additionalData;
          const targetPath = data?.path;
          if (targetPath) {
            if ((window as any).navigateApp) {
              (window as any).navigateApp(targetPath);
            } else {
              window.location.href = targetPath;
            }
          }
        });
      }
    }
  } catch { /* ignore init error */ }
};

export const checkNotificationStatus = (): NotificationPermission => {
  if (typeof window === 'undefined') return 'default';
  if ('Notification' in window) {
    return Notification.permission;
  }
  return 'default';
};

export const ensureNotificationPermission = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return false;

  const currentStatus = checkNotificationStatus();
  if (currentStatus === 'granted') return true;

  try {
    await initializeOneSignal();
    const OS = getOS();
    if (isInitialized && OS && OS.Notifications) {
      const permission = await OS.Notifications.requestPermission();
      return permission;
    }
  } catch { /* permission request error */ }

  return checkNotificationStatus() === 'granted';
};

export const logoutOneSignal = async () => {
  if (typeof window === 'undefined' || !isInitialized) return;
  try {
    const OS = getOS();
    if (OS && OS.logout) {
      await OS.logout();
    }
  } catch { /* logout ignore */ }
};
