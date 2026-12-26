import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

const SIGNED_URL_TTL_SECONDS = 3600;
const CACHE_TTL_MS = 50 * 60 * 1000;

interface CacheEntry {
    signedUrl: string;
    expiresAt: number;
}

const signedUrlCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<string>>();

interface PendingBatchItem {
    originalUrl: string;
    bucket: string;
    path: string;
    resolve: (url: string) => void;
}

let pendingQueue: PendingBatchItem[] = [];
let microtaskScheduled = false;

/**
 * يستخرج اسم الحاوية والمسار الداخلي من رابط التخزين العام أو المحمي.
 */
export function extractStorageBucketAndPath(
    url: string | null | undefined
): { bucket: string; path: string } | null {
    if (!url || typeof url !== 'string') return null;
    if (url.startsWith('blob:') || url.startsWith('data:')) return null;
    if (url.includes('/object/sign/')) return null;

    const match = url.match(/^(?:https?:\/\/[^/]+)?\/[a-z]+\/[a-z0-9]+\/object\/(?:public|authenticated)\/([^/]+)\/(.+?)(?:\?.*)?$/);
    if (!match) return null;

    const bucket = decodeURIComponent(match[1]);
    const path = decodeURIComponent(match[2]);
    if (!bucket || !path) return null;
    return { bucket, path };
}

function getCachedUrl(originalUrl: string): string | null {
    const cached = signedUrlCache.get(originalUrl);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.signedUrl;
    }
    if (cached) {
        signedUrlCache.delete(originalUrl);
    }
    return null;
}

async function flushBatchQueue() {
    microtaskScheduled = false;
    const batch = pendingQueue;
    pendingQueue = [];
    if (batch.length === 0) return;

    const byBucket = new Map<string, PendingBatchItem[]>();
    for (const item of batch) {
        const list = byBucket.get(item.bucket);
        if (list) list.push(item);
        else byBucket.set(item.bucket, [item]);
    }

    await Promise.all(
        Array.from(byBucket.entries()).map(async ([bucket, items]) => {
            const uniquePaths = Array.from(new Set(items.map((i) => i.path)));
            try {
                const { data, error } = await supabase.storage
                    .from(bucket)
                    .createSignedUrls(uniquePaths, SIGNED_URL_TTL_SECONDS);

                if (error || !data) {
                    items.forEach((i) => i.resolve(''));
                    return;
                }

                const pathToSigned = new Map<string, string>();
                for (const row of data) {
                    if (row.path && row.signedUrl) {
                        pathToSigned.set(row.path, row.signedUrl);
                    }
                }

                const expiresAt = Date.now() + CACHE_TTL_MS;
                for (const item of items) {
                    const signed = pathToSigned.get(item.path) || '';
                    if (signed) {
                        signedUrlCache.set(item.originalUrl, { signedUrl: signed, expiresAt });
                    }
                    item.resolve(signed);
                }
            } catch {
                items.forEach((i) => i.resolve(''));
            }
        })
    );
}

/**
 * يحوّل رابط Storage العام إلى رابط موقَّع مؤقت مع تجميع تلقائي للطلبات المتزامنة (Batching) وكاش في الذاكرة.
 */
export function resolveStorageUrl(url: string | null | undefined): Promise<string> {
    if (!url) return Promise.resolve('');
    const parsed = extractStorageBucketAndPath(url);
    if (!parsed) return Promise.resolve(url);

    const cached = getCachedUrl(url);
    if (cached) return Promise.resolve(cached);

    const inflight = inflightRequests.get(url);
    if (inflight) return inflight;

    const promise = new Promise<string>((resolve) => {
        pendingQueue.push({
            originalUrl: url,
            bucket: parsed.bucket,
            path: parsed.path,
            resolve: (signed) => {
                inflightRequests.delete(url);
                resolve(signed);
            },
        });

        if (!microtaskScheduled) {
            microtaskScheduled = true;
            queueMicrotask(() => {
                void flushBatchQueue();
            });
        }
    });

    inflightRequests.set(url, promise);
    return promise;
}

/**
 * يقرأ الرابط الموقّع من الكاش تزامنياً إن كان متوفراً، وإلا يعيد الرابط الأصلي إذا لم يكن رابط تخزين.
 */
export function getSyncResolvedStorageUrl(url: string | null | undefined): string {
    if (!url) return '';
    const parsed = extractStorageBucketAndPath(url);
    if (!parsed) return url;
    return getCachedUrl(url) || '';
}

/**
 * خطاف React يعيد رابطاً موقَّعاً جاهزاً للعرض في <img src> أو <audio src> أو الروابط،
 * مع منع إرسال طلبات غير مصادق عليها إلى /object/public/.
 */
export function useSignedStorageUrl(url: string | null | undefined): string {
    const [resolved, setResolved] = useState<string>(() => getSyncResolvedStorageUrl(url));

    useEffect(() => {
        if (!url) {
            setResolved('');
            return;
        }
        const syncVal = getSyncResolvedStorageUrl(url);
        if (syncVal) {
            setResolved(syncVal);
            return;
        }

        let cancelled = false;
        setResolved('');
        resolveStorageUrl(url).then((signed) => {
            if (!cancelled && signed) {
                setResolved(signed);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [url]);

    return resolved;
}
