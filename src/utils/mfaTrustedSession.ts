import { supabaseAnonKey, supabaseUrl } from '../lib/supabase';

export interface TrustedMfaSessionResult {
  access_token: string;
  expires_in?: number;
  expires_at?: number;
  user?: any;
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

export async function refreshTrustedMfaCookie(): Promise<TrustedMfaSessionResult | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3500);
    const res = await fetch(MFA_SESSION_ENDPOINT, {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'refresh' }),
    });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.access_token) return null;
    return data as TrustedMfaSessionResult;
  } catch {
    return null;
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
      body: JSON.stringify({ action: 'revoke' }),
    });
  } catch {
    // Best effort cleanup
  }
}
