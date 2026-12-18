import { useEffect } from 'react';
import type { AppUser } from '../../context/AuthContext';
import { supabase, supabaseAnonKey, supabaseUrl } from '../../lib/supabase';
import { clearOfflineProfileSnapshot, saveOfflineProfileSnapshot } from '../../utils/offlineReadCache';
import { installTrustedSession, refreshTrustedMfaCookie, viewId } from '../../utils/mfaTrustedSession';

function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches === true ||
    window.matchMedia?.('(display-mode: fullscreen)').matches === true ||
    window.matchMedia?.('(display-mode: window-controls-overlay)').matches === true ||
    (window.navigator as { standalone?: boolean }).standalone === true
  );
}

export function useSessionLifetime(user: AppUser | null, end: () => void, recheck: () => Promise<boolean>) {
  useEffect(() => {
    if (!user) return;
    const isPwa = isStandalonePwa();
    let stopped = false, busy = false, token = '', until = 0;
    let trusted: boolean | null = null;
    let hiddenAt = document.hidden ? Date.now() : 0;
    let nextRefresh = Date.now() + 35 * 60000;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id === user.id) token = session.access_token;
    });
    function expire() {
      if (stopped) return;
      stopped = true;
      void clearOfflineProfileSnapshot();
      if (token) void fetch(supabaseUrl + '/auth/v1/logout?scope=local', {
        method:'POST', keepalive:true,
        headers:{ apikey:supabaseAnonKey, Authorization:'Bearer ' + token },
      }).catch(() => {});
      end();
    }
    function hide() {
      hiddenAt = Date.now();
      if (document.querySelector('[data-totp-enrolling]')) return;
      // في المتصفح العادي (عبر الرابط): تُقطع الجلسة فوراً عند المغادرة
      if (!isPwa) return expire();
      // في تطبيق PWA: لا نطرد قبل اكتمال أول فحص sync()؛ وإذا كانت الجلسة غير موثوقة أو انتهت الـ 48 ساعة نغلقها
      if (trusted === false || (trusted === true && until > 0 && hiddenAt >= until)) expire();
    }
    async function sync() {
      if (busy || stopped || document.hidden || !navigator.onLine) return;
      busy = true;
      try {
        if (trusted && Date.now() >= nextRefresh) {
          const refreshed = await refreshTrustedMfaCookie();
          if (stopped || !refreshed?.access_token) return;
          if (refreshed.user?.id !== user!.id) return expire();
          await installTrustedSession(refreshed.access_token);
          nextRefresh = Date.now() + 35 * 60000;
        }
        const {data,error} = await supabase.rpc('app_session_window', {p_view:viewId});
        if (stopped) return;
        if (error) {
          if (error.code === '42501' && ['Password check required','Supervisor enrollment required'].includes(error.message)) {
            await recheck();
          } else if (['42501','PGRST301','PGRST303'].includes(error.code)) expire();
          return;
        }
        if (!data || typeof data.trusted !== 'boolean') return expire();
        const wasTrusted = trusted;
        trusted = data.trusted;
        if (!trusted) {
          if (wasTrusted) return expire();
          return;
        }
        if (!wasTrusted) {
          until = Date.now() + data.seconds * 1000;
          if (data.seconds > 0) void saveOfflineProfileSnapshot(user!,until);
        }
      } catch { /* retry transient failures on the next foreground pulse */ } finally { busy = false; }
    }
    function show() {
      if (hiddenAt && trusted && Date.now() >= until) return expire();
      hiddenAt = 0;
      void sync();
    }
    function visibility() { if (document.hidden) hide(); else show(); }
    void sync();
    const timer = window.setInterval(sync, 55000 + Math.random()*10000);
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',show);
    window.addEventListener('focus',show);
    window.addEventListener('online',show);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      subscription.unsubscribe();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',show);
      window.removeEventListener('focus',show);
      window.removeEventListener('online',show);
    };
  },[user?.id]);
}
