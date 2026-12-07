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
      resolve();
    }, 6000);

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

export const requestNotificationPermission = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return false;
  try {
    await initializeOneSignal();
    const OS = getOS();
    if (isInitialized && OS?.Notifications) {
      const accepted = await OS.Notifications.requestPermission();
      if (accepted || Notification.permission === 'granted') {
        try {
          await OS.User?.PushSubscription?.optIn?.();
          if (currentLoggedInUserId && OS.login) {
            await OS.login(currentLoggedInUserId);
          }
        } catch { /* ignore optIn/login error */ }
        return true;
      }
      return Boolean(accepted);
    }
    if ('Notification' in window) {
      const res = await Notification.requestPermission();
      return res === 'granted';
    }
  } catch { /* silent fail */ }
  return checkNotificationStatus() === 'granted';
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
      if (Notification.permission === 'granted') {
        try {
          await OS.User?.PushSubscription?.optIn?.();
        } catch { /* ignore optIn error */ }
      }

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
