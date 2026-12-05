import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useGovernorate } from '../context/GovernorateContext';

/**
 * خطاف بحث الموظفين العالمي
 * يستخدم نمط "يبدأ بـ" (ilike.query%) لدقة أعلى
 * مع debouncing تلقائي وترتيب أبجدي
 */

export interface EmployeeSearchResult {
    id: string;
    full_name: string;
    job_number: string;
    department_id?: string;
    avatar_url?: string;
    role?: string;
    username?: string;
    financial_records?: any;
    administrative_status?: string | null;
    admin_status_entity?: string | null;
    admin_status_order_number?: string | null;
    admin_status_order_date?: string | null;
    admin_status_detachment_date?: string | null;
    [key: string]: any;
}

export interface UseEmployeeSearchOptions {
    /** الحقول المطلوب جلبها من قاعدة البيانات */
    selectFields?: string;
    /** هل يشمل السجلات المالية */
    includeFinancialRecords?: boolean;
    /** هل يشمل الدور */
    includeRole?: boolean;
    /** هل يبحث في اسم المستخدم */
    searchUsername?: boolean;
    /** أقصى عدد نتائج */
    limit?: number;
    /** مدة التأخير بالمللي ثانية */
    debounceMs?: number;
    /** استثناء معرف مستخدم من النتائج */
    excludeUserId?: string;
    /** هل يفعل البحث */
    enabled?: boolean;
    /** استخدام النافذة العامة (available_profiles) بدلاً من الجدول الأصلي - للمحادثات */
    usePublicView?: boolean;
    /** تحديد المحافظة لتصفية نتائج البحث */
    governorate?: string;
}

export function useEmployeeSearch(options: UseEmployeeSearchOptions = {}) {
    const { activeGovernorate } = useGovernorate();
    
    const {
        selectFields,
        includeFinancialRecords = false,
        includeRole = false,
        searchUsername = false,
        limit = 20,
        debounceMs = 300,
        excludeUserId,
        enabled = true,
        usePublicView = true,
        governorate = activeGovernorate // استخدم المحافظة النشطة إذا لم يتم تحديدها
    } = options;

    const [query, setQuery] = useState('');
    const [results, setResults] = useState<EmployeeSearchResult[]>([]);
    const [isSearching, setIsSearching] = useState(false);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        const trimmed = query.trim();

        if (!trimmed || trimmed.length < 2 || !enabled) {
            setResults([]);
            setIsSearching(false);
            return;
        }

        setIsSearching(true);

        const timer = setTimeout(async () => {
            // إلغاء الاستعلام السابق
            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;

            try {
                // بناء الحقول المطلوبة
                let select = selectFields || 'id, full_name, job_number, department_id';
                if (!selectFields) {
                    if (includeRole) select += ', role';
                    if (searchUsername) select += ', username';
                    if (includeFinancialRecords) select += ', financial_records(*)';
                }

                // بناء شرط البحث: "يحتوي على" للاسم والرقم الوظيفي
                let orClause = `job_number.ilike.%${trimmed}%,full_name.ilike.%${trimmed}%`;
                if (searchUsername) orClause += `,username.ilike.%${trimmed}%`;

                let queryBuilder;
                if (usePublicView) {
                    const rpcArgs: any = {
                        search_term: trimmed,
                        limit_count: limit
                    };
                    if (governorate && governorate !== 'all') {
                        rpcArgs.p_governorate = governorate;
                    }
                    queryBuilder = supabase.rpc('search_available_profiles', rpcArgs).abortSignal(controller.signal);
                } else {
                    let q = supabase
                        .from('profiles')
                        .select(select)
                        .or(orClause);
                    if (governorate && governorate !== 'all') {
                        q = q.eq('governorate', governorate);
                    }
                    queryBuilder = q
                        .order('full_name')
                        .limit(limit * 2) // Fetch more to allow local sorting
                        .abortSignal(controller.signal);
                }

                const { data, error } = await queryBuilder;

                // تجاهل لو تم إلغاؤه
                if (controller.signal.aborted) return;
                if (error) throw error;

                let filtered: any[] = data || [];
                if (excludeUserId) {
                    filtered = filtered.filter((u: any) => u.id !== excludeUserId);
                }

                // ترتيب النتائج: الأسماء التي تبدأ بكلمة البحث أولاً
                const lowerTrimmed = trimmed.toLowerCase();
                filtered.sort((a, b) => {
                    const aFull = a.full_name?.toLowerCase() || '';
                    const bFull = b.full_name?.toLowerCase() || '';
                    const aStarts = aFull.startsWith(lowerTrimmed);
                    const bStarts = bFull.startsWith(lowerTrimmed);
                    
                    if (aStarts && !bStarts) return -1;
                    if (!aStarts && bStarts) return 1;
                    return aFull.localeCompare(bFull);
                });

                // Apply limit after sorting
                if (filtered.length > limit) {
                    filtered = filtered.slice(0, limit);
                }

                setResults(filtered as EmployeeSearchResult[]);
            } catch (err: any) {
                if (err?.name !== 'AbortError') {
                    console.error('Employee search error:', err);
                    setResults([]);
                }
            } finally {
                setIsSearching(false);
            }
        }, debounceMs);

        return () => {
            clearTimeout(timer);
        };
    }, [query, enabled, selectFields, includeFinancialRecords, includeRole, searchUsername, limit, debounceMs, excludeUserId, governorate]);

    const clearSearch = () => {
        setQuery('');
        setResults([]);
        setIsSearching(false);
    };

    return {
        query,
        setQuery,
        results,
        isSearching,
        clearSearch
    };
}
