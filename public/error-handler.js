// Runs before React. A failed optional chunk must never interrupt a running punch or form.
(() => {
  const key = 'app-module-retry-at';
  let pending = false;
  window.retryAppModule = (startupOnly = false) => {
    if (pending) return;
    pending = true;
    const retry = () => {
      if (startupOnly && window.appEntryReady) {
        pending = false;
        return;
      }
      if (!navigator.onLine) {
        window.addEventListener('online', retry, { once: true });
        return;
      }
      try {
        const last = Number(sessionStorage.getItem(key));
        if (Date.now() - last < 60000) return;
        sessionStorage.setItem(key, String(Date.now()));
      } catch {
        // Without durable loop protection only the manual action is safe.
        return;
      }
      window.location.reload();
    };
    window.setTimeout(retry, 1800);
  };

  const showFailure = () => {
    const root = document.getElementById('root');
    if (window.appEntryReady || !root || root.hasChildNodes()) return;
    const message = document.createElement('p');
    message.textContent = 'تعذر تحميل ملفات التطبيق. تحقق من الاتصال ثم أعد المحاولة.';
    const button = document.createElement('button');
    button.textContent = 'إعادة تحميل التطبيق';
    button.onclick = () => window.location.reload();
    root.append(message, button);
    window.retryAppModule(true);
  };
  window.addEventListener('error', event => {
    if (event.target?.tagName !== 'SCRIPT' || event.target.type !== 'module') return;
    const src = new URL(event.target.src, location.href);
    if (src.origin !== location.origin || !/^\/assets\/main-[\w-]+\.js$/.test(src.pathname)) return;
    window.setTimeout(showFailure, 0);
  }, true);
  // A fetch can also stall without delivering an error event.
  window.setTimeout(showFailure, 30000);
})();
