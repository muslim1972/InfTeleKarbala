import { supabase, supabaseAnonKey, supabaseUrl } from '../lib/supabase';

// A new document cannot continue another foreground view past the absolute deadline.
export const viewId = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2,'0')).join('');

export interface TrustedMfaSessionResult {
  access_token: string;
  expires_in?: number;
  expires_at?: number;
  user?: {id:string};
  remaining_seconds?: number;
}

const MFA_SESSION_ENDPOINT = `${supabaseUrl}/functions/v1/mfa-session`;

export async function issueTrustedMfaCookie(
  accessToken: string,
  refreshToken: string
): Promise<TrustedMfaSessionResult | null> {
  try {
    const res = await fetch(MFA_SESSION_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(12000),
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'issue',
        refresh_token: refreshToken,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.access_token) return null;
    return data as TrustedMfaSessionResult;
  } catch {
    return null;
  }
}

let pending: Promise<TrustedMfaSessionResult | null> | null = null;
export function refreshTrustedMfaCookie() {
  return pending ??= rotateCookie().finally(() => { pending = null; });
}
export async function installTrustedSession(access: string) {
  // The SDK must never send a placeholder to the token endpoint after a long sleep.
  await supabase.auth.stopAutoRefresh();
  const result = await supabase.auth.setSession({ access_token: access, refresh_token:'httponly-cookie-managed' });
  if (result.error) throw result.error;
  return result.data.session;
}
async function rotateCookie(): Promise<TrustedMfaSessionResult | null> {
  // null is reserved for an explicit refusal. Network faults must never trigger logout.
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(MFA_SESSION_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'refresh', view_id: viewId }),
    });
    if (res.status === 401) {
      const {error} = await res.json();
      if (['no_cookie','invalid_cookie','session_expired_48h','refresh_rejected','invalid_refreshed_session'].includes(error)) return null;
    }
    if (!res.ok) throw new Error('Trusted session temporarily unavailable');
    const data = await res.json();
    if (!data?.access_token || !data?.user?.id) throw new Error('Incomplete session response');
    return data as TrustedMfaSessionResult;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function revokeTrustedMfaCookie(): Promise<void> {
  try {
    await fetch(MFA_SESSION_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(3500),
      keepalive: true, // D250: survive location.replace after logout
      body: JSON.stringify({ action: 'revoke' }),
    });
  } catch {
    // Best effort cleanup
  }
}
