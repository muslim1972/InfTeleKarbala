import { createClient } from '@supabase/supabase-js';

const VPS_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzg0MjUzNTAxLCJleHAiOjIwOTk2MTM1MDF9.J6epEjJZoyDL5GM_PNLoh3P2j18CCP4WeLrfAejCaew';

const isVpsEnvironment = () => {
  if (typeof window !== 'undefined' && window.location.hostname) {
    const host = window.location.hostname;
    return host === '10.56.3.3' || host.includes('egov.iq');
  }
  return false;
};

const getDynamicSupabaseUrl = () => {
  if (typeof window !== 'undefined' && window.location.hostname) {
    const host = window.location.hostname;
    // إذا كان المضيف محلياً داخل الهاتف (بيئة كاباسيتور localhost)، نوجه الطلبات إلى خادم المنصة الرسمي
    if (host === 'localhost' || host === '127.0.0.1') {
      return 'https://khr-itpc.egov.iq';
    }
    if (isVpsEnvironment()) {
      return window.location.origin;
    }
  }
  return import.meta.env?.VITE_SUPABASE_URL || 'https://khr-itpc.egov.iq';
};

const getDynamicSupabaseAnonKey = () => {
  if (isVpsEnvironment()) {
    return VPS_ANON_KEY;
  }
  return import.meta.env?.VITE_SUPABASE_ANON_KEY || VPS_ANON_KEY;
};

// مُصدَّرة لإنشاء عملاء مخصصين (مثل عميل التخزين بمفتاح التطبيق في snapshotStorage)
export const supabaseUrl = getDynamicSupabaseUrl();
export const supabaseAnonKey = getDynamicSupabaseAnonKey();

// getSession() can trigger a refresh on wake even after stopAutoRefresh().
// Never send the in-memory marker to GoTrue. Join the same cookie rotation
// as the foreground pulse, and require the same signed-in subject.
const cookieMarker = 'httponly-cookie-managed';
let cookieOwner: string | undefined;
const sessionFetch: typeof fetch = async (input, init) => {
  if (String(input) === supabaseUrl + '/auth/v1/token?grant_type=refresh_token' &&
      typeof init?.body === 'string' && init.body.includes(cookieMarker) &&
      JSON.parse(init.body).refresh_token === cookieMarker) {
    const owner = cookieOwner;
    const { refreshTrustedMfaCookie } = await import('../utils/mfaTrustedSession');
    const renewed = owner && cookieOwner === owner ? await refreshTrustedMfaCookie() : null;
    if (!renewed?.access_token || renewed.user?.id !== owner || owner !== cookieOwner) {
      return Response.json({ message: 'Trusted session unavailable' }, { status: 401 });
    }
    return Response.json({ ...renewed, token_type: 'bearer', refresh_token: cookieMarker });
  }
  // D250: session revocation must survive pagehide/location.replace; one request only.
  const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (reqUrl.startsWith(supabaseUrl + '/auth/v1/logout')) {
    return fetch(input, { ...init, keepalive: true });
  }
  return fetch(input, init);
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: sessionFetch },
  auth: {
    // D201: never persist the main client's refresh token. Kiosk uses its own client.
    persistSession: false,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    lock: async (_name: string, _acquireTimeout: number, fn: () => Promise<any>) => await fn(),
  }
});

supabase.auth.onAuthStateChange((_event, session) => {
  cookieOwner = session?.refresh_token === cookieMarker ? session.user.id : undefined;
});
