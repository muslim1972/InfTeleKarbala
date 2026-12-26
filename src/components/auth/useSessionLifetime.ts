import { useEffect } from 'react';
import type { AppUser } from '../../context/AuthContext';
import { supabase } from '../../lib/supabase';
import { clearOfflineProfileSnapshot, saveOfflineProfileSnapshot } from '../../utils/offlineReadCache';
import { installTrustedSession, refreshTrustedMfaCookie, viewId } from '../../utils/mfaTrustedSession';

export function useSessionLifetime(user: AppUser | null, end: () => void, recheck: () => Promise<boolean>) {
  useEffect(() => {
    if (!user) return;
    let cookieManaged = false;
    let stopped = false, busy = false, until = 0;
    let trusted: boolean | null = null;
    let hiddenAt = document.hidden ? Date.now() : 0;
    // D286: the phone file chooser hides the page. It is not the user leaving.
    let pickerAt = 0, graceUntil = 0, graceTimer = 0;
    let nextRefresh = Date.now() + 35 * 60000;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user.id !== user.id) return;
      // Only an already installed server cookie can bridge the first in-flight pulse.
      cookieManaged = session.refresh_token === 'httponly-cookie-managed';
    });
    function expire() {
      if (stopped) return;
      stopped = true;
      void clearOfflineProfileSnapshot();
      // D250: end() -> logout() revokes once via signOut (keepalive in sessionFetch).
      end();
    }
    function picker(event: Event) {
      const input = event.target;
      if (input instanceof HTMLInputElement && input.type === 'file') pickerAt = event.type === 'click' ? Date.now() : 0;
    }
    function hide(event?: Event) {
      hiddenAt = Date.now();
      if (document.querySelector('[data-totp-enrolling]')) return;
      // D196: the server's trust window applies equally to browser and installed views.
      if (trusted === false || (trusted === null && !cookieManaged) ||
          (trusted === true && hiddenAt >= until)) {
        if (event?.type !== 'pagehide' && trusted !== true && pickerAt && hiddenAt - pickerAt < 60000) {
          pickerAt = 0;
          graceUntil = hiddenAt + 180000;
          graceTimer = window.setTimeout(() => { if (document.hidden) expire(); }, 180000);
          return;
        }
        expire();
      }
    }
    async function sync() {
      if (busy || stopped || document.hidden || !navigator.onLine) return;
      busy = true;
      try {
        if ((trusted || cookieManaged) && Date.now() >= nextRefresh) {
          const refreshed = await refreshTrustedMfaCookie();
          if (stopped) return;
          if (!refreshed?.access_token) return expire();
          if (refreshed.user?.id !== user!.id) return expire();
          await installTrustedSession(refreshed.access_token);
          if (stopped) return;
          nextRefresh = Date.now() + 35 * 60000;
        }
        const sentAt = Date.now();
        const {data,error} = await supabase.rpc('app_session_window', {p_view:viewId})
          .abortSignal(AbortSignal.timeout(12000));
        if (stopped) return;
        if (error) {
          if (error.code === '42501' && ['Password check required','Supervisor enrollment required'].includes(error.message)) {
            await recheck();
          } else if (['42501','PGRST301','PGRST303'].includes(error.code)) expire();
          return;
        }
        if (!data || typeof data.trusted !== 'boolean' || (data.trusted && (!Number.isInteger(data.seconds) || data.seconds < 0 || data.seconds > 172800))) return expire();
        const wasTrusted = trusted;
        trusted = data.trusted;
        if (!trusted) {
          if (wasTrusted || cookieManaged || (hiddenAt && !graceUntil)) return expire();
          return;
        }
        const deadline = sentAt + data.seconds * 1000;
        until = wasTrusted ? Math.min(until, deadline) : deadline;
        if (hiddenAt && Date.now() >= until) return expire();
        if (!wasTrusted) {
          if (data.seconds > 0) void saveOfflineProfileSnapshot(user!,until);
        }
      } catch { /* retry transient failures on the next foreground pulse */ } finally { busy = false; }
    }
    function show() {
      if (graceUntil) {
        if (document.hidden) return;
        const late = Date.now() >= graceUntil;
        window.clearTimeout(graceTimer);
        graceUntil = 0;
        if (late) return expire();
      }
      if (hiddenAt && trusted && Date.now() >= until) return expire();
      hiddenAt = 0;
      void sync();
    }
    function visibility() { if (document.hidden) hide(); else show(); }
    void sync();
    const timer = window.setInterval(sync, 55000 + Math.random()*10000);
    document.addEventListener('visibilitychange',visibility);
    for (const type of ['click','change','cancel']) document.addEventListener(type,picker,true);
    window.addEventListener('pagehide',hide);
    window.addEventListener('pageshow',show);
    window.addEventListener('focus',show);
    window.addEventListener('online',show);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(graceTimer);
      subscription.unsubscribe();
      document.removeEventListener('visibilitychange',visibility);
      for (const type of ['click','change','cancel']) document.removeEventListener(type,picker,true);
      window.removeEventListener('pagehide',hide);
      window.removeEventListener('pageshow',show);
      window.removeEventListener('focus',show);
      window.removeEventListener('online',show);
    };
  },[user?.id]);
}
