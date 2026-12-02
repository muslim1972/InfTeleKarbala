/**
 * Hook لكاش الاستطلاعات
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { cacheManager } from '../cache/CacheManager';
import { CACHE_CONFIG, getOptimalSettings } from '../cache/CacheConfig';
import { useAuth } from '../context/AuthContext';

export interface PollOption {
    id: string;
    option_text: string;
    has_reason?: boolean;
    reason_required?: boolean;
}

export interface PollQuestion {
    id: string;
    question_text: string;
    allow_multiple_answers: boolean;
    has_comment?: boolean;
    comment_label?: string | null;
    comment_required?: boolean;
    options: PollOption[];
}

export interface Poll {
    id: string;
    title: string;
    description: string;
    is_active: boolean;
    allow_general_comment?: boolean;
    questions: PollQuestion[];
}

/**
 * جلب الاستطلاعات النشطة مع الكاش (معزول بالمحافظة)
 */
async function fetchPolls(category: 'media' | 'training' = 'media', governorate: string): Promise<Poll[]> {
    // عزل صارم: لا جلب بدون محافظة محددة (fail-closed)
    if (!governorate) return [];

    const cacheKey = `${CACHE_CONFIG.POLLS_KEY}_${governorate}_${category}`;

    // جلب الاستطلاعات مباشرة من الخادم لضمان عدم عرض استطلاعات محذوفة أو إعدادات قديمة
    const { data: pollsData, error: pollsError } = await supabase
        .from('polls')
        .select('*')
        .eq('is_deleted', false)
        .eq('category', category)
        .order('created_at', { ascending: false });

    if (pollsError) throw pollsError;
    if (!pollsData || pollsData.length === 0) return [];

    // جلب الأسئلة والخيارات مع إعدادات السبب والتعليق
    const pollIds = pollsData.map(p => p.id);
    const { data: questionsData, error: qError } = await supabase
        .from('poll_questions')
        .select('id, question_text, allow_multiple_answers, has_comment, comment_label, comment_required, order_index, poll_id, poll_options(id, option_text, has_reason, reason_required, order_index)')
        .in('poll_id', pollIds)
        .order('order_index');

    if (qError) throw qError;

    // تجميع البيانات
    const polls: Poll[] = pollsData.map(poll => {
        const pollQuestions = (questionsData || [])
            .filter((q: any) => q.poll_id === poll.id)
            .map((q: any) => ({
                id: q.id,
                question_text: q.question_text,
                allow_multiple_answers: q.allow_multiple_answers,
                has_comment: Boolean(q.has_comment),
                comment_label: q.comment_label || null,
                comment_required: Boolean(q.comment_required),
                options: (q.poll_options || [])
                    .sort((a: any, b: any) => a.order_index - b.order_index)
                    .map((o: any) => ({
                        id: o.id,
                        option_text: o.option_text,
                        has_reason: Boolean(o.has_reason),
                        reason_required: Boolean(o.reason_required)
                    }))
            }));

        return {
            id: poll.id,
            title: poll.title,
            description: poll.description,
            is_active: poll.is_active,
            allow_general_comment: poll.allow_general_comment ?? true,
            questions: pollQuestions
        };
    });

    // حفظ في الكاش
    await cacheManager.set(cacheKey, polls);

    return polls;
}

/**
 * Hook لاستخدام الاستطلاعات مع الكاش
 */
export function usePolls(category: 'media' | 'training' = 'media') {
    const settings = getOptimalSettings();
    const queryClient = useQueryClient();
    const { user } = useAuth();
    const governorate = user?.governorate || '';

    const query = useQuery({
        queryKey: ['polls', governorate, category],
        queryFn: () => fetchPolls(category, governorate),
        enabled: !!governorate,
        staleTime: settings.staleTime,
        gcTime: settings.gcTime,
        refetchOnWindowFocus: false,
        retry: 2,
    });

    // دالة لإعادة التحميل
    const invalidateCache = async (cat: 'media' | 'training' = category) => {
        await cacheManager.delete(`${CACHE_CONFIG.POLLS_KEY}_${governorate}_${cat}`);
        queryClient.invalidateQueries({ queryKey: ['polls', governorate, cat] });
    };

    return {
        ...query,
        invalidateCache,
    };
}

/**
 * جلب كافة إجابات الاستطلاع بدون التقيد بحد الـ 1000 صف الافتراضي في PostgREST
 */
export async function fetchAllPollResponses<T = any>(
    pollId: string,
    selectColumns: string
): Promise<T[]> {
    const PAGE_SIZE = 1000;
    const allRows: T[] = [];
    let from = 0;

    while (true) {
        const { data, error } = await supabase
            .from('poll_responses')
            .select(selectColumns)
            .eq('poll_id', pollId)
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1);

        if (error) throw error;
        const batch = (data || []) as T[];
        allRows.push(...batch);

        if (batch.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
    }

    return allRows;
}

/**
 * جلب بيانات الموظفين على دفعات آمنة لتفادي تجاوز طول رابط الاستعلام
 */
export async function fetchProfilesByIds(
    userIds: string[],
    selectColumns = 'id, full_name, job_number'
): Promise<any[]> {
    if (userIds.length === 0) return [];
    const CHUNK_SIZE = 150;
    const chunks: string[][] = [];
    for (let i = 0; i < userIds.length; i += CHUNK_SIZE) {
        chunks.push(userIds.slice(i, i + CHUNK_SIZE));
    }

    const results = await Promise.all(
        chunks.map(async (ids) => {
            const { data, error } = await supabase
                .from('profiles')
                .select(selectColumns)
                .in('id', ids);
            if (error) throw error;
            return data || [];
        })
    );

    return results.flat();
}
