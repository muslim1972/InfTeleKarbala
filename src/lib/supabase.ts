import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// D286: المفتاح العام تضيفه البوابة على الخادم. المكتبة ترفض قيمة فارغة، فهذه علامة بلا صلاحية
export const CLIENT_MARK = 'app';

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

// مُصدَّرة لإنشاء عملاء مخصصين (مثل عميل التخزين بمفتاح التطبيق في snapshotStorage)
export const supabaseUrl = getDynamicSupabaseUrl();

export const apiFetch: typeof fetch = (input, init) => {
  if (!init?.headers) return fetch(input, init);
  const headers = new Headers(init.headers);
  headers.delete('apikey');
  headers.delete('X-Supabase-Api-Version');
  // يبقى رقم محاولة الطلب (itpc-attempt) ويُحذف اسم المكتبة وحده
  const info = headers.get('X-Client-Info')?.split(', ').filter(part => !part.startsWith('supabase-js')).join(', ');
  if (info) headers.set('X-Client-Info', info); else headers.delete('X-Client-Info');
  if (headers.get('Authorization') === 'Bearer ' + CLIENT_MARK) headers.delete('Authorization');
  return fetch(input, { ...init, headers });
};

// روابط الملفات المحفوظة في القاعدة ثابتة الصيغة: حارس البصمة وحارس المحادثة يشترطانها حرفياً.
// تُستبدل برابط موقّع قبل أي طلب، فلا يُطلب هذا المسار من الشبكة.
export const storedFilePath = ['storage', 'v1', 'object', 'public'].join('/');
export function keepStoredLinks<T extends Pick<SupabaseClient, 'storage'>>(client: T): T {
  const from = client.storage.from.bind(client.storage);
  client.storage.from = (bucket: string) => {
    const files = from(bucket);
    files.getPublicUrl = (path: string) => ({
      data: { publicUrl: encodeURI(`${supabaseUrl}/${storedFilePath}/${bucket}/${path.replace(/^\/+/, '')}`) },
    });
    return files;
  };
  return client;
}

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
    return apiFetch(input, { ...init, keepalive: true });
  }
  return apiFetch(input, init);
};

export const supabase = keepStoredLinks(createClient(supabaseUrl, CLIENT_MARK, {
  global: { fetch: sessionFetch },
  auth: {
    // D201: never persist the main client's refresh token. Kiosk uses its own client.
    persistSession: false,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    lock: async (_name: string, _acquireTimeout: number, fn: () => Promise<any>) => await fn(),
  }
}));

supabase.auth.onAuthStateChange((_event, session) => {
  cookieOwner = session?.refresh_token === cookieMarker ? session.user.id : undefined;
});
