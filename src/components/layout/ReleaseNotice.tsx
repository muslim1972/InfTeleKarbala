import { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, X } from 'lucide-react';

const lastShown = 'inftele.release.shown';
const reloadKey = 'inftele.release.reload';
type Notice = { kind: 'done' | 'restart' | 'retry'; version: string };
export function releaseNumber(version: string) {
  if (!/^(0|[1-9]\d*)\.\d{2}$/.test(version)) return -1;
  const n = Number(version.replace('.', ''));
  return Number.isSafeInteger(n) ? n : -1;
}

// A matching active worker must actually have the new HTML before offering a reload.
async function installed(reg: ServiceWorkerRegistration, version: string) {
  if (reg.active?.state !== 'activated') return false;
  const channel = new MessageChannel();
  try {
    return await new Promise<boolean>(resolve => {
      const timer = window.setTimeout(() => resolve(false), 900);
      channel.port1.onmessage = e => { clearTimeout(timer); resolve(e.data === version); };
      reg.active?.postMessage({ type: 'APP_RELEASE' }, [channel.port2]);
    });
  } finally { channel.port1.close(); }
}

export function ReleaseNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => {
    if (/^\/(kiosk|band)(\/|$)/.test(location.pathname)) return;
    let touched = false, busy = false, lastCheck = 0, disposed = false;
    let dismiss = 0;
    const markBusy = () => { touched = true; };
    const controller = new AbortController();
    const start = performance.now();
    const check = async (force = false) => {
      if (busy || disposed || !navigator.onLine || document.hidden ||
          (!force && Date.now() - lastCheck < 90_000)) return;
      busy = true;
      lastCheck = Date.now();
      const request = new AbortController();
      const stop = () => request.abort();
      controller.signal.addEventListener('abort', stop);
      const timeout = window.setTimeout(stop, 8000);
      try {
        const response = await fetch('/version.json?t=' + Date.now(), {
          cache: 'no-store', credentials: 'omit', signal: request.signal,
        });
        if (!response.ok || disposed) return;
        const { version, sequence } = await response.json();
        if (disposed || typeof version !== 'string' || releaseNumber(version) !== sequence ||
            sequence < 1 || sequence < releaseNumber(__APP_VERSION__)) return;
        if (version === __APP_VERSION__) {
          setNotice(null);
          try {
            sessionStorage.removeItem(reloadKey);
            if (localStorage.getItem(lastShown) === version) return;
            localStorage.setItem(lastShown, version);
          } catch { /* restricted storage */ }
          // لا يظهر فوق السبلاش ولا قبله: السبلاش ينتظر استعادة الجلسة. الحد 20 ثانية كي لا يتعطل فحص التحديث
          const splashAhead = () => !!document.querySelector('[data-splash]') ||
            (/^\/(login)?$/.test(location.pathname) && sessionStorage.getItem('splashShown') !== 'true');
          for (let i = 0; i < 50 && !disposed && splashAhead(); i++) await new Promise(resolve => window.setTimeout(resolve, 400));
          if (disposed) return;
          setNotice({ kind: 'done', version });
          dismiss = window.setTimeout(() => setNotice(null), 5000);
          return;
        }
        clearTimeout(dismiss);
        const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : undefined;
        if (disposed) return;
        if (reg) {
          try { await reg.update(); } catch { /* check whether the new worker was already installed */ }
          for (let i = 0; i < 18 && !disposed; i++) {
            if (await installed(reg, version)) {
              if (disposed) return;
              // Never interrupt an active session, a punch or unsaved work.
              if (!touched && !document.hidden && performance.now() - start < 12000 &&
                  !document.querySelector('video,form,input,textarea,[contenteditable=true]')) {
                try {
                  if (sessionStorage.getItem(reloadKey) !== version) {
                    sessionStorage.setItem(reloadKey, version);
                    location.reload();
                    return;
                  }
                } catch { /* no loop guard available, use manual restart */ }
              }
              setNotice({ kind: 'restart', version });
              return;
            }
            await new Promise(resolve => window.setTimeout(resolve, 600));
          }
        }
        if (!disposed) setNotice({ kind: 'retry', version });
      } catch { /* Offline startup must still work. Retry on reconnect or resume. */ }
      finally {
        clearTimeout(timeout);
        controller.signal.removeEventListener('abort', stop);
        busy = false;
      }
    };
    const resume = () => { if (!document.hidden) void check(); };
    const online = () => void check(true);
    const first = window.setTimeout(resume, 500 + Math.random() * 1500);
    const poll = window.setInterval(resume, 15 * 60_000 + Math.random() * 60_000);
    window.addEventListener('pointerdown', markBusy, true);
    window.addEventListener('keydown', markBusy, true);
    window.addEventListener('online', online);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(dismiss);
      clearTimeout(first);
      clearInterval(poll);
      window.removeEventListener('pointerdown', markBusy, true);
      window.removeEventListener('keydown', markBusy, true);
      window.removeEventListener('online', online);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);
  if (!notice) return null;
  const done = notice.kind === 'done';
  return <aside data-release={notice.kind} dir="rtl" role="status" aria-live="polite"
    className="fixed inset-x-3 mx-auto max-w-md rounded-2xl bg-white shadow-xl text-slate-900 flex gap-3 items-start p-4 text-sm leading-6"
    style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)', zIndex: 2147483645,
      animation: 'releaseDown .3s ease-out' }}>
    <style>{'@keyframes releaseDown{from{opacity:0;transform:translateY(-115%)}}'}</style>
    {done ? <CheckCircle2 className="shrink-0 text-emerald-600"/> : <RefreshCw className="shrink-0 text-blue-600"/>}
    <div className="grow">
      <strong>{done ? `تم تنزيل التحديث ${notice.version} بنجاح` :
        notice.kind === 'restart' ? `يرجى إعادة تشغيل التطبيق لضمان إكمال التحديث إلى النسخة ${notice.version} الجديدة` :
        `لم يكتمل التحديث إلى النسخة ${notice.version} بعد`}</strong>
      {!done && <p>بعد حفظ عملك، أغلق التطبيق بالكامل وافتحه مع اتصال جيد بالإنترنت. إذا تعذّرت البصمة، صوّر رسالة الخطأ ورمزها وتوجّه إلى الطرفية لإثبات حضورك.</p>}
      {notice.kind === 'restart' && <button type="button" className="mt-2 rounded-lg bg-blue-700 px-4 py-2 font-bold text-white"
        onClick={() => location.reload()}>إعادة التشغيل الآن</button>}
    </div>
    <button type="button" aria-label="إغلاق الإشعار" className="shrink-0 p-1" onClick={() => setNotice(null)}><X size={19}/></button>
  </aside>;
}
