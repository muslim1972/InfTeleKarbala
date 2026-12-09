import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../../../lib/supabase';
import type { MCQQuestion, TrainingSettings, TrainingStudent, TrainingResult } from '../types';

/**
 * Hook مركزي لبيانات التدريب الصيفي
 * يتعامل مع Supabase Storage و DB
 */
export function useTrainingData() {
    const [settings, setSettings] = useState<TrainingSettings | null>(null);
    const [settingsLoading, setSettingsLoading] = useState(true);

    // ── جلب إعدادات الاختبار ──
    const fetchSettings = useCallback(async () => {
        setSettingsLoading(true);
        try {
            const { data, error } = await supabase
                .from('summer_training_settings')
                .select('*')
                .limit(1)
                .maybeSingle();
            if (error) throw error;
            setSettings(data);
        } catch (err) {
            console.error('فشل جلب إعدادات اختبار التدريب:', err);
        } finally {
            setSettingsLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchSettings();
    }, [fetchSettings]);

    // ── تحديث إعدادات الاختبار ──
    const updateSettings = useCallback(async (updates: Partial<TrainingSettings>) => {
        if (!settings) return false;
        try {
            const { error } = await supabase
                .from('summer_training_settings')
                .update({ ...updates, updated_at: new Date().toISOString() })
                .eq('id', settings.id);
            if (error) throw error;
            setSettings(prev => prev ? { ...prev, ...updates } : prev);
            return true;
        } catch (err) {
            console.error('فشل تحديث الإعدادات:', err);
            return false;
        }
    }, [settings]);

    // ── فحص وجود ملف Excel في Storage ──
    const checkFileExists = useCallback(async (folder: string, subject: string, ext: string): Promise<boolean> => {
        const fileName = `${subject}.${ext}`;
        try {
            const { data, error } = await supabase.storage.from('Lectures').list(`${folder}/training`, {
                limit: 10,
                search: fileName,
            });
            if (error) return false;
            return !!data && data.some(item => item.name === fileName);
        } catch {
            return false;
        }
    }, []);

    // ── رفع ملف إلى Storage ──
    const uploadFile = useCallback(async (
        folder: 'exams',
        subject: string,
        file: File,
        ext: string
    ): Promise<{ success: boolean; error?: string }> => {
        const path = `${folder}/training/${subject}.${ext}`;
        try {
            const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            const { data, error } = await supabase.storage
                .from('Lectures')
                .upload(path, file, {
                    cacheControl: '0',
                    upsert: true,
                    contentType,
                });
            if (error) return { success: false, error: error.message };
            if (!data) return { success: false, error: 'لم يتم استلام تأكيد من الخادم' };
            return { success: true };
        } catch (err: any) {
            return { success: false, error: err?.message || 'خطأ غير معروف' };
        }
    }, []);

    // ── حذف ملف من Storage ──
    const deleteFile = useCallback(async (
        folder: 'exams',
        subject: string,
        ext: string
    ): Promise<boolean> => {
        const path = `${folder}/training/${subject}.${ext}`;
        try {
            const { error } = await supabase.storage.from('Lectures').remove([path]);
            if (error) throw error;
            return true;
        } catch (err) {
            console.error('فشل حذف الملف:', err);
            return false;
        }
    }, []);

    // ── جلب أسئلة الاختبار عشوائياً من قاعدة البيانات ──
    const loadExamQuestions = useCallback(async (): Promise<MCQQuestion[]> => {
        try {
            // استدعاء الدالة (RPC) التي تجلب 15 سهل + 15 متوسط + 20 متقدم
            const { data, error } = await supabase.rpc('get_random_training_questions');
            if (error) throw error;
            if (!data || data.length === 0) return [];

            return data.map((row: any) => ({
                id: row.id,
                question: row.question_text,
                options: [row.option_1, row.option_2, row.option_3, row.option_4],
            }));
        } catch (err) {
            console.error('فشل تحميل الأسئلة من قاعدة البيانات:', err);
            return [];
        }
    }, []);

    // ── جلب قائمة المتدربين ──
    const fetchStudents = useCallback(async (): Promise<TrainingStudent[]> => {
        try {
            const { data, error } = await supabase
                .from('summer_training_students')
                .select('id, full_name, username, institution_name, exam_grade, supervisor_id, created_at, training_location, trainer_name, batch_name') // بدون password_hash (محجوب على مستوى العمود — BE-CORE-03)
                .order('created_at', { ascending: false });
            if (error) throw error;
            return data || [];
        } catch (err) {
            console.error('فشل جلب المتدربين:', err);
            return [];
        }
    }, []);

    // ── إنشاء متدرب جديد ──
    const createStudent = useCallback(async (student: {
        full_name: string;
        username: string;
        password: string;
        institution_name: string;
        training_location: string;
        trainer_name: string;
        supervisor_id: string;
    }): Promise<{ success: boolean; error?: string }> => {
        try {
            const { error } = await supabase.rpc('create_training_student', {
                p_full_name: student.full_name,
                p_username: student.username,
                p_password: student.password,
                p_institution_name: student.institution_name,
                p_training_location: student.training_location,
                p_trainer_name: student.trainer_name,
                p_supervisor_id: student.supervisor_id,
            });
            if (error) throw error;
            return { success: true };
        } catch (err: any) {
            console.error('فشل إنشاء متدرب:', err);
            return { success: false, error: err?.message || 'خطأ غير معروف' };
        }
    }, []);

    // ── حذف متدرب ──
    const deleteStudent = useCallback(async (studentId: string): Promise<boolean> => {
        try {
            const { error } = await supabase
                .from('summer_training_students')
                .delete()
                .eq('id', studentId);
            if (error) throw error;
            return true;
        } catch (err) {
            console.error('فشل حذف المتدرب:', err);
            return false;
        }
    }, []);

    // ── تسليم وتصحيح نتيجة الاختبار على الخادم (C25) ──
    const submitTrainingExam = useCallback(async (params: {
        student_id: string;
        attempt_number: number;
        started_at: string;
        duration_seconds: number;
        answers: { question_id: string; selected_answer: string | null }[];
    }): Promise<{
        success: boolean;
        score?: number;
        review?: { question_id: string; correct_answer: string | null; is_correct: boolean }[];
    }> => {
        try {
            const { data, error } = await supabase.rpc('submit_training_exam', {
                p_student_id: params.student_id,
                p_attempt_number: params.attempt_number,
                p_started_at: params.started_at,
                p_duration_seconds: params.duration_seconds,
                p_answers: params.answers,
            });
            if (error) throw error;
            return {
                success: true,
                score: data?.score ?? 0,
                review: Array.isArray(data?.review) ? data.review : [],
            };
        } catch (err: any) {
            console.error('فشل تصحيح وحفظ النتيجة:', err);
            return { success: false };
        }
    }, []);

    // ── حفظ نتيجة الاختبار ──
    const saveTrainingResult = useCallback(async (result: Omit<TrainingResult, 'id' | 'created_at' | 'completed_at'>): Promise<boolean> => {
        try {

            // حفظ النتيجة الجديدة
            const { error } = await supabase.from('summer_training_results').insert({
                ...result,
                completed_at: new Date().toISOString(),
            });
            if (error) throw error;

            // تحديث التقدير في جدول المتدربين (استناداً لدرجة النجاح 70/100)
            const isPassed = result.score >= 70;
            const grade = isPassed ? 'good' : 'acceptable'; // يمكن تعديلها حسب رغبتكم
            await supabase
                .from('summer_training_students')
                .update({ exam_grade: grade })
                .eq('id', result.student_id);

            return true;
        } catch (err: any) {
            console.error('فشل حفظ النتيجة:', err);
            return false;
        }
    }, []);

    // ── جلب نتائج الاختبارات (ملخص خفيف وسريع بدون تحميل تفاصيل الأسئلة الثقيلة) ──
    const fetchResults = useCallback(async (): Promise<TrainingResult[]> => {
        try {
            const { data, error } = await supabase
                .from('summer_training_results')
                .select('id, student_id, score, total_questions, attempt_number, duration_seconds, started_at, completed_at, created_at')
                .order('created_at', { ascending: false });
            if (error) throw error;
            return data || [];
        } catch (err) {
            console.error('فشل جلب النتائج:', err);
            return [];
        }
    }, []);

    // ── جلب تفاصيل محاولة محددة عند النقر فقط ──
    const fetchAttemptDetails = useCallback(async (attemptId: string) => {
        try {
            const { data, error } = await supabase
                .from('summer_training_results')
                .select('id, exam_details')
                .eq('id', attemptId)
                .maybeSingle();
            if (error) throw error;
            return data?.exam_details || null;
        } catch (err) {
            console.error('فشل جلب تفاصيل المحاولة:', err);
            return null;
        }
    }, []);

    // ── معرفة عدد محاولات الطالب ──
    const getStudentAttemptCount = useCallback(async (studentId: string): Promise<number> => {
        try {
            const { count, error } = await supabase
                .from('summer_training_results')
                .select('*', { count: 'exact', head: true })
                .eq('student_id', studentId);
            if (error) throw error;
            return count || 0;
        } catch {
            return 0;
        }
    }, []);

    // ── جلب القيم الفريدة للاقتراحات (Autocomplete) ──
    const getAutocompleteSuggestions = useCallback(async (fieldName: 'institution_name' | 'training_location' | 'trainer_name'): Promise<string[]> => {
        try {
            const { data, error } = await supabase
                .from('summer_training_students')
                .select(fieldName);
            if (error) throw error;
            const uniqueValues = new Set((data || []).map((d: any) => d[fieldName]).filter(Boolean));
            return Array.from(uniqueValues).sort();
        } catch {
            return [];
        }
    }, []);

    // ── مصادقة المتدرب ──
    const authenticateTrainee = useCallback(async (username: string, password: string): Promise<TrainingStudent | null> => {
        try {
            const { data, error } = await supabase.rpc('authenticate_training_student', {
                p_username: username,
                p_password: password, p_governorate: import.meta.env.VITE_GOVERNORATE || 'karbala',
            });
            if (error) throw error;
            if (data && data.length > 0) return data[0];
            return null;
        } catch (err) {
            console.error('فشل المصادقة:', err);
            return null;
        }
    }, []);

    return {
        settings,
        settingsLoading,
        fetchSettings,
        updateSettings,
        checkFileExists,
        uploadFile,
        deleteFile,
        loadExamQuestions,
        fetchStudents,
        createStudent,
        deleteStudent,
        submitTrainingExam,
        saveTrainingResult,
        fetchResults,
        fetchAttemptDetails,
        getStudentAttemptCount,
        getAutocompleteSuggestions,
        authenticateTrainee,
    };
}
