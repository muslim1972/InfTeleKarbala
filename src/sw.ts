/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope & {
    importScripts: (...urls: string[]) => void;
};

// الحفاظ على تكامل إشعارات الدفع OneSignal على نفس النطاق (/)
try {
    self.importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');
} catch {
    // في حال انقطاع الشبكة وقت تثبيت/تشغيل العامل، نكمل عمل التطبيق الأوفلاين
}

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        void self.skipWaiting();
    }
});

self.skipWaiting();
cleanupOutdatedCaches();

// قاعدة أمنية صارمة: منع تخزين أي طلبات API أو توكنات أو ملفات خاصة في CacheStorage
registerRoute(
    ({ url }) =>
        url.pathname.startsWith('/rest/') ||
        url.pathname.startsWith('/auth/') ||
        url.pathname.startsWith('/storage/') ||
        url.pathname.startsWith('/functions/') ||
        url.pathname.startsWith('/realtime/') ||
        url.pathname.startsWith('/kiosk') ||
        url.pathname.startsWith('/band'),
    new NetworkOnly()
);

// تخزين نواة التطبيق الساكنة فقط (HTML/JS/CSS/Fonts/Icons) دون الحزم الثقيلة أو بيانات المستخدمين
precacheAndRoute(self.__WB_MANIFEST, { ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^boot$/] });

// عند فتح أي مسار للتطبيق والإنترنت مقطوع، يُرجع الغلاف الساكن فوراً بدلاً من ERR_CONNECTION_CLOSED
const navigationHandler = createHandlerBoundToURL('/index.html');
registerRoute(
    new NavigationRoute(navigationHandler, {
        denylist: [
            /^\/kiosk/,
            /^\/band/,
            /^\/rest\//,
            /^\/auth\//,
            /^\/storage\//,
            /^\/functions\//,
            /^\/realtime\//,
        ],
    })
);
