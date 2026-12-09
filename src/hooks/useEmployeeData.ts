/**
 * Hook لكاش بيانات الموظف المالية والإدارية
 * يستخدم react-query للتحميل الذكي والكاش
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { cacheManager } from '../cache/CacheManager';
import { CACHE_CONFIG, getOptimalSettings } from '../cache/CacheConfig';

interface EmployeeFinancialData {
    financialData: any;
    adminData: any;
    yearlyData: any[];
}

/**
 * جلب البيانات المالية والإدارية للموظف مع الكاش
 */
async function fetchEmployeeData(userId: string): Promise<EmployeeFinancialData> {
    // جلب كل البيانات بالتوازي
    const [financialResult, adminResult, yearlyResult] = await Promise.all([
        supabase
            .from('financial_records')
            .select('*')
            .eq('user_id', userId)
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle(),

        supabase
            .from('administrative_summary')
            .select('*')
            .eq('user_id', userId)
            .maybeSingle(),

        supabase
            .from('yearly_records')
            .select('*')
            .eq('user_id', userId)
    ]);

    if (financialResult.error || adminResult.error || yearlyResult.error) {
        const cachedFallback = await cacheManager.get<EmployeeFinancialData>(`${CACHE_CONFIG.FINANCIAL_KEY}${userId}`);
        if (cachedFallback) {
            return cachedFallback;
        }
        if (financialResult.error) {
            console.error('Error fetching financial_records:', financialResult.error);
            throw new Error('فشل جلب البيانات المالية');
        }
        if (adminResult.error) {
            console.error('Error fetching administrative_summary:', adminResult.error);
            throw new Error('فشل جلب البيانات الإدارية');
        }
        console.error('Error fetching yearly_records:', yearlyResult.error);
        throw new Error('فشل جلب البيانات السنوية');
    }

    const data: EmployeeFinancialData = {
        financialData: financialResult.data || { user_id: userId, nominal_salary: 0 },
        adminData: adminResult.data || null,
        yearlyData: yearlyResult.data || []
    };

    await cacheManager.set(`${CACHE_CONFIG.FINANCIAL_KEY}${userId}`, data);

    return data;
}

/**
 * Hook لاستخدام بيانات الموظف مع الكاش
 */
export function useEmployeeData(userId: string | undefined) {
    const settings = getOptimalSettings();
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ['employeeData', userId],
        queryFn: () => fetchEmployeeData(userId!),
        enabled: !!userId,
        staleTime: 30 * 1000, // 30 ثانية لتفادي إغراق الخادم بالطلبات المتطابقة
        gcTime: settings.gcTime,
        refetchOnWindowFocus: false,
        retry: 2,
    });

    // دالة لإعادة التحميل من الخادم
    const invalidateCache = async () => {
        if (userId) {
            await cacheManager.delete(`${CACHE_CONFIG.FINANCIAL_KEY}${userId}`);
            queryClient.invalidateQueries({ queryKey: ['employeeData', userId] });
        }
    };

    return {
        ...query,
        invalidateCache,
    };
}
