/**
 * Hook لكاش بيانات الإجازات
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { cacheManager } from '../cache/CacheManager';
import { getOptimalSettings } from '../cache/CacheConfig';

interface LeavesData {
    leavesList: any[];
    lifetimeUsage: { regular: number; sick: number };
}

/**
 * جلب بيانات الإجازات مع الكاش
 */
async function fetchLeavesData(userId: string, year: number): Promise<LeavesData> {
    const cacheKey = `leaves_${userId}_${year}`;

    // محاولة جلب من الكاش أولاً أو عند عدم الاتصال
    const cached = await cacheManager.get<LeavesData>(cacheKey);
    if (cached && (typeof navigator === 'undefined' || !navigator.onLine)) {
        return cached;
    }

    try {
        // جلب الإجازات وإجمالي الاستخدام بالتوازي
        const [leavesResult, lifetimeResult] = await Promise.all([
            supabase
                .from('leaves_details')
                .select('*')
                .eq('user_id', userId)
                .eq('year', year)
                .order('start_date', { ascending: false }),

            supabase.rpc('get_lifetime_leaves_usage', { target_user_id: userId })
        ]);

        if (leavesResult.error || lifetimeResult.error) {
            if (cached) return cached;
        }

        const data: LeavesData = {
            leavesList: leavesResult.data || [],
            lifetimeUsage: {
                regular: lifetimeResult.data?.total_regular_days || 0,
                sick: lifetimeResult.data?.total_sick_days || 0
            }
        };

        // لا نستبدل الكاش ببيانات فارغة ناتجة عن خطأ شبكة
        if (!leavesResult.error && !lifetimeResult.error) {
            await cacheManager.set(cacheKey, data);
        }

        return data;
    } catch {
        if (cached) return cached;
        return { leavesList: [], lifetimeUsage: { regular: 0, sick: 0 } };
    }
}

/**
 * Hook لاستخدام بيانات الإجازات مع الكاش
 */
export function useLeavesData(userId: string | undefined, year: number) {
    const settings = getOptimalSettings();
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ['leavesData', userId, year],
        queryFn: () => fetchLeavesData(userId!, year),
        enabled: !!userId,
        staleTime: settings.staleTime,
        gcTime: settings.gcTime,
        refetchOnWindowFocus: false,
        retry: 2,
    });

    // دالة لإعادة التحميل
    const invalidateCache = async () => {
        if (userId) {
            await cacheManager.delete(`leaves_${userId}_${year}`);
            queryClient.invalidateQueries({ queryKey: ['leavesData', userId, year] });
        }
    };

    return {
        ...query,
        invalidateCache,
    };
}
