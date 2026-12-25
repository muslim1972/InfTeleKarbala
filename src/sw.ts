/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, matchPrecache, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkOnly } from 'workbox-strategies';

declare let self: ServiceWorkerGlobalScope & {
    importScripts: (...urls: string[]) => void;
};

// الإشعارات انتقلت إلى عاملها المستقل على /push/onesignal/ (D280). يبقى هذا السطر لهواتف لم تفتح النسخة الجديدة بعد
try {
    self.importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');
} catch {
    // في حال انقطاع الشبكة وقت تثبيت/تشغيل العامل، نكمل عمل التطبيق الأوفلاين
}

self.addEventListener('message', (event) => {
    if (event.data?.type === 'APP_RELEASE' && event.ports[0]) {
        event.waitUntil(matchPrecache('/index.html').then(async response => {
            const html = await response?.text();
            event.ports[0].postMessage(html?.match(/name="app-release" content="(\d+\.\d{2})"/)?.[1] ?? null);
        }));
    }
    if (event.data && event.data.type === 'SKIP_WAITING') {
        void self.skipWaiting();
    }
});

self.skipWaiting();
cleanupOutdatedCaches();

// Cache only public static weights, after checking the complete decoded length.
// Never cache a video frame, signed URL or an employee descriptor.
const modelBytes = new Map([
    ['/models/face-api/face_recognition_model.bin', 6444032],
    ['/models/face-api/face_landmark_68_model.bin', 356840],
    ['/models/face-api/tiny_face_detector_model.bin', 193321],
]);
registerRoute(
    ({ sameOrigin, url }) => sameOrigin && !url.search && modelBytes.has(url.pathname),
    new CacheFirst({
        cacheName: 'inftele-static-face-weights-v1',
        plugins: [{
            async cacheWillUpdate({ request, response }) {
                if (response.status !== 200 || response.redirected) return null;
                const bytes = (await response.clone().arrayBuffer()).byteLength;
                return bytes === modelBytes.get(new URL(request.url).pathname) ? response : null;
            },
        }],
    })
);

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
