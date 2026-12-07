/**
 * staticDataCache.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * طبقة الكاش المحلي الموحّدة (In-Memory + localStorage TTL + In-Flight Dedup)
 * لحماية قاعدة البيانات والـ WAF في ذروة 08:00 و 14:30 (إطار B.R.I.C.K — OPS-05).
 *
 * تُستخدم للجداول شبه الثابتة (الأقسام، العطل الرسمية، إعدادات البصمة،
 * بطاقات المحافظات، شريط الإعلانات، ساعات الدوام المؤقتة، والنسخة الشهرية النشطة).
 */

const CACHE_PREFIX = 'brick_sc_v1:';

interface CacheEnvelope<T> {
  exp: number;
  data: T;
}

const memCache = new Map<string, CacheEnvelope<any>>();
const inflightMap = new Map<string, Promise<any>>();

export function readStaticCache<T>(key: string): T | null {
  const now = Date.now();
  const mem = memCache.get(key);
  if (mem && mem.exp > now) {
    return mem.data as T;
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(CACHE_PREFIX + key);
      if (raw) {
        const parsed = JSON.parse(raw) as CacheEnvelope<T>;
        if (parsed && typeof parsed.exp === 'number' && parsed.exp > now) {
          memCache.set(key, parsed);
          return parsed.data;
        }
        window.localStorage.removeItem(CACHE_PREFIX + key);
      }
    }
  } catch {
    // تجاهل أخطاء private mode أو quota بهدوء
  }
  return null;
}

export function writeStaticCache<T>(key: string, data: T, ttlMs: number): void {
  const env: CacheEnvelope<T> = { exp: Date.now() + ttlMs, data };
  memCache.set(key, env);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(env));
    }
  } catch {
    // تجاهل أخطاء quota بهدوء
  }
}

export function invalidateStaticCache(keyPrefix?: string): void {
  if (!keyPrefix) {
    memCache.clear();
  } else {
    for (const k of memCache.keys()) {
      if (k.startsWith(keyPrefix)) memCache.delete(k);
    }
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const fullPrefix = CACHE_PREFIX + (keyPrefix || '');
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(fullPrefix)) toRemove.push(k);
      }
      toRemove.forEach((k) => window.localStorage.removeItem(k));
    }
  } catch {
    // تجاهل
  }
}

/**
 * جلب قيمة من الكاش المحلي إن كانت صالحة، وإلا استدعاء fetcher مرة واحدة فقط
 * (مع منع تكرار الطلبات المتزامنة لنفس المفتاح In-Flight Deduplication).
 */
export async function getOrFetchStaticCache<T>(
  key: string,
  ttlMs: number,
  fetcher: () => Promise<T>
): Promise<T> {
  const cached = readStaticCache<T>(key);
  if (cached !== null) return cached;

  const existing = inflightMap.get(key);
  if (existing) return existing as Promise<T>;

  const task = (async () => {
    try {
      const fresh = await fetcher();
      writeStaticCache(key, fresh, ttlMs);
      return fresh;
    } finally {
      inflightMap.delete(key);
    }
  })();

  inflightMap.set(key, task);
  return task;
}
