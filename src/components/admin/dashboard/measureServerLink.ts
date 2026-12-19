import { supabase, supabaseUrl } from '../../../lib/supabase';

const BLOCK = 512 * 1024;
const UPLOAD = 256 * 1024;
const TIMEOUT = 20_000;

export type LinkResult = {
  probeMs: number;
  latency: number;
  jitter: number;
  samples: number;
  download: number;
  downloadMs: number;
  bodyRate: number | null;
  upload: number;
  uploadMs: number;
};

export class LinkError extends Error {}

function checkStatus(status: number) {
  if (status === 429) throw new LinkError('بلغت حد الفحص المسموح. انتظر قبل المحاولة مجدداً.');
  if (status === 401 || status === 403) throw new LinkError('رفض الخادم الطلب. توقف الفحص دون إعادة المحاولة.');
  if (status !== 200) throw new LinkError('تعذّرت استجابة الخادم للفحص.');
}

function rate(bytes: number, ms: number) {
  if (ms <= 0) throw new LinkError('مدة العينة أقصر من دقة المؤقت.');
  return bytes * 8 / (ms * 1000);
}

// Exactly 256 KiB of single-byte, JSON-safe characters for monitor_transfer.
function uploadBody() {
  let body = '';
  for (let i = 0; i < 16; i++) {
    const bytes = crypto.getRandomValues(new Uint8Array(12288));
    body += btoa(String.fromCharCode(...bytes));
  }
  return body;
}

async function transfer(mode: 'probe' | 'upload', gov: string, signal: AbortSignal) {
  const body = mode === 'upload' ? uploadBody() : '';
  const start = performance.now();
  const { data, error, status } = await supabase.rpc('monitor_transfer', {
    p_gov: gov, p_mode: mode, p_body: body,
  }).abortSignal(signal);
  const ms = performance.now() - start;
  checkStatus(error?.code === 'PT429' ? 429 : status);
  if (error || data !== (mode === 'upload' ? 'received' : 'ok')) {
    throw new LinkError('لم يؤكد الخادم استلام طلب الفحص.');
  }
  return ms;
}

async function sample(method: 'HEAD' | 'GET', signal: AbortSignal) {
  const url = new URL(method === 'HEAD' ? '/manifest.json' : '/speed-probe.bin', supabaseUrl);
  url.searchParams.set('sp', Date.now() + '-' + Math.random().toString(36).slice(2));
  const start = performance.now();
  const response = await fetch(url, { method, signal, cache: 'no-store', redirect: 'error' });
  checkStatus(response.status);
  if (method === 'HEAD') return { ms: performance.now() - start, bodyMs: null };
  const bytes = (await response.arrayBuffer()).byteLength;
  const ms = performance.now() - start;
  if (bytes !== BLOCK || response.headers.get('content-type')?.includes('text/html')) {
    throw new LinkError('لم يصل ملف القياس بالحجم الصحيح.');
  }
  const timing = performance.getEntriesByName(url.href, 'resource')[0] as PerformanceResourceTiming | undefined;
  // Cross-origin and privacy-restricted browsers can suppress detailed timings.
  const bodyMs = timing && timing.responseStart > 0 && timing.transferSize > 0 &&
    timing.encodedBodySize === BLOCK ? timing.responseEnd - timing.responseStart : null;
  return { ms, bodyMs };
}

export async function measureServerLink(gov: string, signal: AbortSignal, phase: (label: string) => void): Promise<LinkResult> {
  async function stage<T>(label: string, task: (s: AbortSignal) => Promise<T>) {
    signal.throwIfAborted();
    phase(label);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = window.setTimeout(cancel, TIMEOUT);
    try {
      const value = await task(controller.signal);
      controller.signal.throwIfAborted();
      return value;
    } catch (err) {
      if (controller.signal.aborted) throw new LinkError('انتهت مهلة الفحص.');
      throw err;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  // The authenticated probe enforces the server's per-user minute limit before any file requests.
  const probeMs = await stage('طلب التطبيق', s => transfer('probe', gov, s));
  const times: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { ms } = await stage('الاستجابة ' + (i + 1) + '/4', s => sample('HEAD', s));
    if (i > 0) times.push(ms); // discard warm-up
  }
  const latency = [...times].sort((a, b) => a - b)[1];
  const jitter = (Math.abs(times[1] - times[0]) + Math.abs(times[2] - times[1])) / 2;

  const downloads = [await stage('التنزيل', s => sample('GET', s))];
  if (downloads[0].ms < 1500) {
    downloads.push(await stage('تأكيد التنزيل', s => sample('GET', s)));
  }
  const downloadMs = downloads.reduce((sum, item) => sum + item.ms, 0);
  const bytes = downloads.length * BLOCK;
  const bodyMs = downloads.reduce((sum, item) => sum + (item.bodyMs ?? 0), 0);
  const bodyRate = downloads.every(item => item.bodyMs !== null && item.bodyMs >= 50)
    ? rate(bytes, bodyMs) : null;
  const uploadMs = await stage('الرفع والتأكيد', s => transfer('upload', gov, s));
  return {
    probeMs, latency, jitter, samples: downloads.length, downloadMs, bodyRate, uploadMs,
    download: rate(bytes, downloadMs), upload: rate(UPLOAD, uploadMs),
  };
}
