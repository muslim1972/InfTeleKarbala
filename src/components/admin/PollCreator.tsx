import { useState, useEffect, useRef } from 'react';
import {
    PieChart, Save, ArrowLeft, CheckCircle2,
    ListChecks, HelpCircle, MousePointerClick, BarChart3, Plus, Trash2, StopCircle, Edit, Archive, RefreshCw, Search, Link, Loader2, Eye, EyeOff, Printer, ChevronDown, ChevronUp, MessageSquare
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { toast } from 'react-hot-toast';
import { cn } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { PollStats } from './PollStats';
import { PollMatrixPrintModal } from './PollMatrixPrintModal';
import { formatDate } from '../../utils/formatDate';
import { DateInput } from '../ui/DateInput';
import { useQueryClient } from '@tanstack/react-query';
import { cacheManager } from '../../cache/CacheManager';
import { CACHE_CONFIG } from '../../cache/CacheConfig';
import { usePollBuilder, type QuestionDraft } from '../../hooks/usePollBuilder';

interface PollCreatorProps {
    category?: 'media' | 'training';
}

export function PollCreator({ category = 'media' }: PollCreatorProps = {}) {
    const { user } = useAuth();
    const queryClient = useQueryClient();
    const {
        phase,
        setPhase,
        pollTitle,
        setPollTitle,
        totalQuestions,
        setTotalQuestions,
        currentStep,
        currentQuestionText,
        setCurrentQuestionText,
        currentQuestionType,
        setCurrentQuestionType,
        currentOptionsCount,
        handleOptionsCountChange,
        currentOptions,
        updateOptionAt,
        currentHasComment,
        setCurrentHasComment,
        currentCommentLabel,
        setCurrentCommentLabel,
        currentCommentRequired,
        setCurrentCommentRequired,
        collectedQuestions,
        setCollectedQuestions,
        resetBuilder,
        startBuilding,
        handleNextQuestion,
        handleJumpToStep,
        handleAddQuestion,
        handleDeleteQuestion,
        isEditingFromReview,
        handleSaveAndReturnToReview,
        allowGeneralComment,
        setAllowGeneralComment
    } = usePollBuilder();

    const [isLoading, setIsLoading] = useState(false);
    const [pollsList, setPollsList] = useState<any[]>([]);
    const [selectedPollId, setSelectedPollId] = useState<string | null>(null);
    const [printPollId, setPrintPollId] = useState<string | null>(null);

    // List View Filters
    const [showDeleted, setShowDeleted] = useState(false);
    const [dateFilter, setDateFilter] = useState({ start: '', end: '' });

    const [pollLink, setPollLink] = useState('');
    const [pollLinkTitle, setPollLinkTitle] = useState('');
    const [pollLinkActive, setPollLinkActive] = useState(true);
    const [pollLinkExists, setPollLinkExists] = useState(false);
    const [isSavingLink, setIsSavingLink] = useState(false);
    const [isLinkOpen, setIsLinkOpen] = useState(false);

    // تتبع القيم الأصلية لكشف التغييرات غير المحفوظة
    const savedLinkRef = useRef({ link: '', title: '', active: true });
    const hasLinkChanges = pollLink !== savedLinkRef.current.link
        || pollLinkTitle !== savedLinkRef.current.title
        || pollLinkActive !== savedLinkRef.current.active;

    // Storage handled by usePollBuilder

    // --- Effects ---
    useEffect(() => {
        if (phase === 'list') {
            fetchPolls();
            if (!showDeleted) {
                fetchPollLink();
            }
        }
    }, [phase, showDeleted]); // Re-fetch when filter changes

    const fetchPolls = async () => {
        setIsLoading(true);
        let query = supabase
            .from('polls')
            .select('*')
            .eq('category', category)
            .order('created_at', { ascending: false });

        if (showDeleted) {
            query = query.eq('is_deleted', true);
        } else {
            // Normal view: Show only existing (active or inactive)
            query = query.eq('is_deleted', false);
        }

        const { data, error } = await query;

        if (error) console.error(error);
        else setPollsList(data || []);
        setIsLoading(false);
    };

    const getLinkType = () => category === 'training' ? 'poll_link_training' : 'poll_link';

    const fetchPollLink = async () => {
        try {
            const { data } = await supabase
                .from('media_content')
                .select('*')
                .eq('type', getLinkType())
                .limit(1)
                .maybeSingle();
            
            if (data) {
                setPollLink(data.content || '');
                setPollLinkTitle(data.title || '');
                setPollLinkActive(data.is_active ?? true);
                setPollLinkExists(true);
                savedLinkRef.current = { link: data.content || '', title: data.title || '', active: data.is_active ?? true };
            }
        } catch (err) {
            console.error("Error fetching poll link:", err);
        }
    };

    const handleSaveLink = async () => {
        if (!user) return;
        // عزل fail-closed: لا حفظ دون محافظة محددة
        if (!user.governorate) {
            toast.error("لا يمكن الحفظ: لم يتم تحديد المحافظة");
            setIsSavingLink(false);
            return;
        }
        setIsSavingLink(true);
        try {
            const payload = {
                type: getLinkType(),
                title: pollLinkTitle.trim() || null,
                content: pollLink,
                is_active: pollLinkActive,
                updated_at: new Date().toISOString(),
                updated_by: user.id,
                governorate: user.governorate // عزل: الرابط يخص محافظة ناشره فقط
            };

            if (pollLinkExists) {
                const { error } = await supabase
                    .from('media_content')
                    .update(payload)
                    .eq('type', getLinkType());
                if (error) throw error;
            } else {
                const { error } = await supabase
                    .from('media_content')
                    .insert(payload);
                if (error) throw error;
                setPollLinkExists(true);
            }
            
            toast.success("تم حفظ التغييرات بنجاح");

            // تحديث القيم المرجعية
            savedLinkRef.current = { link: pollLink, title: pollLinkTitle.trim(), active: pollLinkActive };

            // إبطال الكاش فوراً لضمان تحديث واجهة المستخدم
            if (user?.id && user.governorate) {
                await cacheManager.delete(`${CACHE_CONFIG.MEDIA_CONTENT_KEY}_${user.id}_${user.governorate}`);
            }
            queryClient.invalidateQueries({ queryKey: ['mediaContent'] });
        } catch (err) {
            console.error("Error saving poll link:", err);
            toast.error("فشل في حفظ الرابط");
        } finally {
            setIsSavingLink(false);
        }
    };

    const handleToggleLinkActive = () => {
        setPollLinkActive(prev => !prev);
    };

    // --- Handlers ---

    const invalidatePollsCache = async () => {
        if (user?.governorate) {
            await cacheManager.delete(`${CACHE_CONFIG.POLLS_KEY}_${user.governorate}_${category}`);
        }
        await queryClient.invalidateQueries({ queryKey: ['polls'] });
    };

    // Toggle Active Status (Stop/Start)
    const handleToggleActive = async (id: string, currentStatus: boolean) => {
        try {
            const { error } = await supabase
                .from('polls')
                .update({ is_active: !currentStatus })
                .eq('id', id);

            if (error) throw error;

            toast.success(currentStatus ? "تم إيقاف الاستطلاع" : "تم إعادة تفعيل الاستطلاع");

            // Optimistic Update
            setPollsList(prev => prev.map(p =>
                p.id === id ? { ...p, is_active: !currentStatus } : p
            ));
            await invalidatePollsCache();

        } catch (err) {
            toast.error("فشل في تحديث الحالة");
            console.error(err);
        }
    };

    // Soft Delete
    const handleDelete = async (id: string) => {
        if (!confirm("هل أنت متأكد من حذف هذا الاستطلاع؟ سيتم نقله إلى سلة المحذوفات.")) return;

        try {
            // Soft delete: set is_deleted = true AND is_active = false
            const { error } = await supabase
                .from('polls')
                .update({ is_deleted: true, is_active: false })
                .eq('id', id);

            if (error) throw error;

            toast.success("تم نقل الاستطلاع إلى المحذوفات");
            // Remove from current list view
            setPollsList(prev => prev.filter(p => p.id !== id));
            await invalidatePollsCache();

        } catch (err) {
            toast.error("فشل في الحذف");
            console.error(err);
        }
    };

    // Restore from Trash
    const handleRestore = async (id: string) => {
        if (!confirm("هل تريد استعادة هذا الاستطلاع؟")) return;

        try {
            const { error } = await supabase
                .from('polls')
                .update({ is_deleted: false })
                .eq('id', id);

            if (error) throw error;

            toast.success("تم استعادة الاستطلاع");
            // Remove from deleted list
            setPollsList(prev => prev.filter(p => p.id !== id));
            await invalidatePollsCache();

        } catch (err) {
            toast.error("فشل في الاستعادة");
            console.error(err);
        }
    };

    // Publish
    const publishPoll = async () => {
        if (!user) return;
        if (!confirm("هل أنت متأكد من نشر هذا الاستطلاع الآن؟ سيظهر للموظفين فوراً.")) return;
        setIsLoading(true);

        try {
            // 1. Create Poll
            const { data: pollData, error: pollError } = await supabase
                .from('polls')
                .insert({
                    title: pollTitle,
                    description: '',
                    created_by: user.id,
                    is_active: true,
                    category: category,
                    allow_general_comment: allowGeneralComment
                })
                .select()
                .single();

            if (pollError) throw pollError;

            // 2. Create Questions & Options
            for (let i = 0; i < collectedQuestions.length; i++) {
                const q = collectedQuestions[i];

                // Insert Question with Comment config
                const { data: qData, error: qError } = await supabase
                    .from('poll_questions')
                    .insert({
                        poll_id: pollData.id,
                        question_text: q.text,
                        allow_multiple_answers: q.type === 'multiple',
                        has_comment: Boolean(q.hasComment),
                        comment_label: q.hasComment ? q.commentLabel : null,
                        comment_required: Boolean(q.hasComment && q.commentRequired),
                        order_index: i
                    })
                    .select()
                    .single();

                if (qError) throw qError;

                // Insert Options with Reason config
                const optionsToInsert = q.options.map((opt, idx) => ({
                    question_id: qData.id,
                    option_text: opt.text,
                    has_reason: Boolean(opt.hasReason),
                    reason_required: Boolean(opt.hasReason && opt.reasonRequired),
                    order_index: idx
                }));

                const { error: oError } = await supabase
                    .from('poll_options')
                    .insert(optionsToInsert);

                if (oError) throw oError;
            }

            toast.success("تم نشر الاستطلاع بنجاح");

            // إبطال كاش الاستطلاعات ليظهر فوراً في واجهة المستخدمين
            await invalidatePollsCache();

            setPhase('list');
            resetBuilder();
            fetchPolls();

        } catch (error: any) {
            console.error("Publishing error:", error);
            toast.error("حدث خطأ أثناء النشر: " + error.message);
        } finally {
            setIsLoading(false);
        }
    };

    // View Details Logic
    const handleViewDetails = async (id: string, titleStr: string) => {
        setIsLoading(true);
        setSelectedPollId(id);
        setPollTitle(titleStr);
        try {
            const { data: questions, error } = await supabase
                .from('poll_questions')
                .select(`
                    id,
                    question_text,
                    allow_multiple_answers,
                    has_comment,
                    comment_label,
                    comment_required,
                    order_index,
                    poll_options (
                        id,
                        option_text,
                        has_reason,
                        reason_required,
                        order_index
                    )
                `)
                .eq('poll_id', id)
                .order('order_index');

            if (error) throw error;

            const mapped: QuestionDraft[] = (questions || []).map((q: any) => ({
                text: q.question_text,
                type: q.allow_multiple_answers ? 'multiple' : 'single',
                hasComment: Boolean(q.has_comment),
                commentLabel: q.comment_label || '',
                commentRequired: Boolean(q.comment_required),
                options: (q.poll_options || [])
                    .sort((a: any, b: any) => a.order_index - b.order_index)
                    .map((o: any) => ({
                        text: o.option_text,
                        hasReason: Boolean(o.has_reason),
                        reasonRequired: Boolean(o.reason_required)
                    }))
            }));

            setCollectedQuestions(mapped);
            setPhase('view');

        } catch (err) {
            console.error(err);
            toast.error("فشل جلب تفاصيل الاستطلاع");
        } finally {
            setIsLoading(false);
        }
    };

    // --- Render ---

    if (phase === 'stats' && selectedPollId) {
        return <PollStats pollId={selectedPollId} onBack={() => { setPhase('list'); setPollsList([]); fetchPolls(); }} />;
    }

    const filteredList = pollsList.filter(p => {
        if (!dateFilter.start && !dateFilter.end) return true;
        const pDate = new Date(p.created_at).getTime();
        const start = dateFilter.start ? new Date(dateFilter.start).getTime() : 0;
        const end = dateFilter.end ? new Date(dateFilter.end).getTime() + 86400000 : Infinity; // End of day
        return pDate >= start && pDate <= end;
    });

    return (
        <div id="poll-creator-form" className="w-full max-w-4xl mx-auto">

            {phase === 'list' && (
                <div className="space-y-6 animate-in fade-in duration-300">
                    <div className="flex justify-between items-center bg-white/50 dark:bg-black/20 p-4 rounded-2xl border border-gray-200 dark:border-white/5 shadow-sm">
                        <h2 className="text-xl font-bold text-white flex items-center gap-2">
                            {showDeleted ? (
                                <>
                                    <Archive className="w-6 h-6 text-red-500" />
                                    أرشيف المحذوفات
                                </>
                            ) : (
                                <>
                                    <ListChecks className="w-6 h-6 text-brand-green" />
                                    سجل الاستطلاعات
                                </>
                            )}
                        </h2>

                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => { setShowDeleted(!showDeleted); setPollsList([]); }}
                                className={cn(
                                    "p-2 rounded-xl transition-all border",
                                    showDeleted
                                        ? "bg-gray-100 dark:bg-white/10 border-gray-200 dark:border-white/20 text-gray-900 dark:text-white"
                                        : "bg-gray-100 dark:bg-black/40 border-transparent text-gray-400 dark:text-white/40 hover:text-gray-900 dark:hover:text-white"
                                )}
                                title={showDeleted ? "عودة للاستطلاعات" : "عرض المحذوفات"}
                            >
                                <Archive className="w-5 h-5" />
                            </button>

                            {!showDeleted && (
                                <button
                                    onClick={() => setPhase('config')}
                                    className="bg-brand-green hover:bg-brand-green/90 text-white px-4 py-2 rounded-xl font-bold flex items-center gap-2 transition-all shadow-lg hover:shadow-brand-green/20"
                                >
                                    <Plus className="w-5 h-5" />
                                    <span className="hidden md:inline">استطلاع جديد</span>
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Important Link Section — تصميم مدمج قابل للطي لمنع التلوث البصري */}
                    {phase === 'list' && !showDeleted && (
                        <div className={cn(
                            "rounded-xl border shadow-xs transition-all overflow-hidden",
                            pollLinkActive
                                ? "bg-white/60 dark:bg-black/20 border-gray-200 dark:border-white/10"
                                : "bg-red-50/50 dark:bg-red-900/10 border-red-200/50 dark:border-red-500/20"
                        )}>
                            {/* شريط رأس الرابط المدمج */}
                            <div className="flex items-center justify-between px-3.5 py-2.5 gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                    <div className="w-7 h-7 rounded-lg bg-brand-green/10 flex items-center justify-center text-brand-green shrink-0">
                                        <Link className="w-4 h-4" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="text-xs sm:text-sm font-bold text-gray-900 dark:text-white truncate">
                                                {pollLinkTitle || 'رابط مهم للمستخدمين'}
                                            </span>
                                            {pollLinkExists && (
                                                <span className={cn(
                                                    "px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0",
                                                    pollLinkActive
                                                        ? "bg-green-500/10 text-green-600 dark:text-green-400"
                                                        : "bg-red-500/10 text-red-500"
                                                )}>
                                                    {pollLinkActive ? 'ظاهر' : 'مخفي'}
                                                </span>
                                            )}
                                        </div>
                                        {pollLink && !isLinkOpen && (
                                            <p className="text-[11px] text-gray-500 dark:text-white/40 truncate max-w-[220px] sm:max-w-md" dir="ltr">
                                                {pollLink}
                                            </p>
                                        )}
                                    </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                    {pollLinkExists && (
                                        <button
                                            type="button"
                                            onClick={handleToggleLinkActive}
                                            className={cn(
                                                "p-1.5 rounded-lg text-xs font-bold transition-all",
                                                pollLinkActive
                                                    ? "bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-200"
                                                    : "bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400 hover:bg-green-200"
                                            )}
                                            title={pollLinkActive ? 'إخفاء الرابط عن المستخدمين' : 'إظهار الرابط للمستخدمين'}
                                        >
                                            {pollLinkActive ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setIsLinkOpen(!isLinkOpen)}
                                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold bg-gray-100 dark:bg-white/10 hover:bg-gray-200 dark:hover:bg-white/15 text-gray-700 dark:text-white/90 transition-all"
                                    >
                                        <span>{isLinkOpen ? 'إغلاق' : pollLinkExists ? 'تعديل' : 'إضافة رابط'}</span>
                                        {isLinkOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                    </button>
                                </div>
                            </div>

                            {/* جسم تعديل الرابط — يظهر فقط عند الضغط */}
                            {isLinkOpen && (
                                <div className="px-3.5 pb-3.5 pt-1 space-y-2.5 border-t border-gray-100 dark:border-white/5 animate-in fade-in duration-200">
                                    {!pollLinkActive && pollLinkExists && (
                                        <div className="text-xs text-red-500 dark:text-red-400 bg-red-100/50 dark:bg-red-900/20 px-3 py-1.5 rounded-lg">
                                            ⚠️ الرابط مخفي حالياً عن المستخدمين. اضغط أيقونة العين ثم "حفظ" لإعادة تفعيله.
                                        </div>
                                    )}
                                    <input
                                        type="text"
                                        value={pollLinkTitle}
                                        onChange={e => setPollLinkTitle(e.target.value)}
                                        placeholder="اسم الرابط (مثلاً: استمارة تقييم الأداء)"
                                        className="w-full bg-white dark:bg-black/40 border border-gray-200 dark:border-white/10 rounded-xl px-3.5 py-2 text-gray-900 dark:text-white focus:outline-none focus:border-brand-green/50 text-xs sm:text-sm"
                                    />
                                    <div className="relative">
                                        <input
                                            type="text"
                                            value={pollLink}
                                            onChange={e => setPollLink(e.target.value)}
                                            placeholder="أدخل الرابط هنا (مثلاً: https://google.com)"
                                            className="w-full bg-white dark:bg-black/40 border border-gray-200 dark:border-white/10 rounded-xl px-3.5 py-2 pl-8 text-gray-900 dark:text-white focus:outline-none focus:border-brand-green/50 text-xs sm:text-sm"
                                            dir="ltr"
                                        />
                                        {pollLink && (
                                            <button
                                                type="button"
                                                onClick={() => setPollLink('')}
                                                className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-gray-300 dark:bg-white/20 hover:bg-red-500 hover:text-white text-gray-600 dark:text-white/60 flex items-center justify-center transition-all text-[10px] font-bold"
                                                title="مسح الرابط"
                                            >
                                                ✕
                                            </button>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={async () => {
                                            await handleSaveLink();
                                            setIsLinkOpen(false);
                                        }}
                                        disabled={isSavingLink}
                                        className={cn(
                                            "w-full px-4 py-2 rounded-xl font-bold text-xs sm:text-sm transition-all disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm",
                                            hasLinkChanges
                                                ? "bg-orange-500 hover:bg-orange-600 text-white shadow-orange-500/20 animate-pulse"
                                                : "bg-brand-green hover:bg-brand-green/90 text-white shadow-brand-green/10"
                                        )}
                                    >
                                        {isSavingLink ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                                        <span>{isSavingLink ? 'جاري الحفظ...' : hasLinkChanges ? 'حفظ التغييرات ⚡' : 'حفظ التغييرات'}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Filters (Archive Mode) */}
                    {showDeleted && (
                        <div className="flex items-center gap-4 bg-white/5 p-4 rounded-xl border border-white/10 animate-in slide-in-from-top-2">
                            <span className="text-sm text-white/60 font-bold flex items-center gap-2">
                                <Search className="w-4 h-4" />
                                تصفية حسب التاريخ:
                            </span>
                            <DateInput
                                value={dateFilter.start}
                                onChange={val => setDateFilter({ ...dateFilter, start: val })}
                                className="bg-black/40 border-white/10 text-white text-sm"
                            />
                            <span className="text-white/40">-</span>
                            <DateInput
                                value={dateFilter.end}
                                onChange={val => setDateFilter({ ...dateFilter, end: val })}
                                className="bg-white dark:bg-black/40 border-gray-200 dark:border-white/10 text-gray-900 dark:text-white text-sm"
                            />
                        </div>
                    )}

                    <div className="grid gap-3.5">
                        {filteredList.map((p) => (
                            <div
                                key={p.id}
                                className={cn(
                                    "rounded-xl p-4 flex flex-col justify-between group transition-all cursor-pointer relative shadow-xs",
                                    p.is_active
                                        ? "bg-gradient-to-r from-white/95 to-white dark:from-white/5 dark:to-white/10 border border-brand-green/30 shadow-[0_2px_12px_-4px_rgba(34,197,94,0.15)] hover:border-brand-green/50"
                                        : "bg-white/60 dark:bg-white/5 border border-gray-200 dark:border-white/10 hover:bg-white/80 dark:hover:bg-white/10"
                                )}
                                onClick={(e) => {
                                    // منع الانتقال إذا تم النقر على الأزرار
                                    if ((e.target as HTMLElement).closest('button')) return;
                                    handleViewDetails(p.id, p.title);
                                }}
                            >
                                {/* رأس البطاقة: العنوان والحالة وتاريخ الإنشاء */}
                                <div>
                                    <div className="flex items-start justify-between gap-3 mb-1.5">
                                        <h3 className={cn(
                                            "font-bold text-base sm:text-lg transition-colors line-clamp-2",
                                            !p.is_active && !p.is_deleted ? "text-red-500 dark:text-red-400" : "text-gray-900 dark:text-white group-hover:text-brand-green"
                                        )}>
                                            {p.title}
                                        </h3>
                                        <span className={cn(
                                            "px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0",
                                            p.is_deleted ? "bg-red-500/20 text-red-500" :
                                                p.is_active ? "bg-green-500/10 text-green-600 dark:text-green-400 border border-green-500/20" : "bg-red-500/10 text-red-500 border border-red-500/20"
                                        )}>
                                            {p.is_deleted ? "محذوف" : p.is_active ? "نشط" : "متوقف"}
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-white/40">
                                        <span>{formatDate(p.created_at)}</span>
                                        <span className="w-1 h-1 bg-gray-400 dark:bg-white/20 rounded-full" />
                                        <span className="text-[11px] group-hover:text-brand-green transition-colors">
                                            انقر لعرض وتعديل الأسئلة
                                        </span>
                                    </div>
                                </div>

                                {/* شريط الإجراءات السفلي الموحد — يحاذي زر الطباعة مع أزرار التحكم في صف متناسق */}
                                <div className="mt-3 pt-2.5 border-t border-gray-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-2">
                                    {/* زر طباعة التقرير الرسمي A4 */}
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setPrintPollId(p.id);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-purple-500/10 hover:bg-purple-500/20 text-purple-600 dark:text-purple-300 rounded-lg text-xs font-bold border border-purple-500/25 transition-all hover:scale-[1.02] active:scale-[0.98] shadow-2xs"
                                        title="طباعة تقرير نواتج الاستطلاع بصيغة A4 عرضية (Landscape)"
                                    >
                                        <Printer className="w-3.5 h-3.5" />
                                        <span>طباعة التقرير</span>
                                    </button>

                                    {/* أزرار العمليات (النتائج، الإيقاف، الحذف) */}
                                    <div className="flex items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); setSelectedPollId(p.id); setPhase('stats'); }}
                                            className="px-2.5 py-1.5 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 transition-colors flex items-center gap-1 text-xs font-bold border border-blue-500/20"
                                            title={showDeleted ? "عرض / طباعة" : "النتائج"}
                                        >
                                            <BarChart3 className="w-3.5 h-3.5" />
                                            <span className="hidden sm:inline">{showDeleted ? "عرض" : "النتائج"}</span>
                                        </button>

                                        {!showDeleted && (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleToggleActive(p.id, p.is_active); }}
                                                className={cn(
                                                    "px-2.5 py-1.5 rounded-lg transition-all text-xs font-bold flex items-center gap-1 border",
                                                    p.is_active
                                                        ? "bg-yellow-500/10 hover:bg-yellow-500/20 text-yellow-600 dark:text-yellow-400 border-yellow-500/20"
                                                        : "bg-red-500/20 text-red-500 border-red-500/30 shadow-[0_0_8px_rgba(239,68,68,0.3)] animate-pulse"
                                                )}
                                                title={p.is_active ? "إيقاف الاستطلاع" : "إعادة تفعيل"}
                                            >
                                                {p.is_active ? <StopCircle className="w-3.5 h-3.5" /> : <RefreshCw className="w-3.5 h-3.5" />}
                                                <span className="hidden sm:inline">{p.is_active ? 'إيقاف' : 'تفعيل'}</span>
                                            </button>
                                        )}

                                        {showDeleted ? (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleRestore(p.id); }}
                                                className="bg-green-500/10 hover:bg-green-500/20 text-green-500 px-2.5 py-1.5 rounded-lg transition-colors font-bold text-xs border border-green-500/20"
                                                title="استعادة"
                                            >
                                                استعادة
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                onClick={(e) => { e.stopPropagation(); handleDelete(p.id); }}
                                                className="bg-red-500/10 hover:bg-red-500/20 text-red-500 p-1.5 rounded-lg transition-colors border border-red-500/20"
                                                title="حذف"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        ))}

                        {filteredList.length === 0 && !isLoading && (
                            <div className="text-center py-16 text-white/30 border border-white/5 rounded-xl border-dashed">
                                {showDeleted
                                    ? "سجل المحذوفات فارغ"
                                    : "لا توجد استطلاعات هنا"}
                            </div>
                        )}
                    </div>
                </div>
            )}


            {phase === 'config' && (
                <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-white/10 rounded-2xl p-4 sm:p-5 max-w-xl mx-auto space-y-3.5 animate-in fade-in zoom-in-95 duration-200 shadow-sm">
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-white/10 pb-2.5">
                        <div className="flex items-center gap-2">
                            <div className="p-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400">
                                <PieChart className="w-4 h-4" />
                            </div>
                            <h3 className="text-base font-bold text-slate-800 dark:text-white">إنشاء استطلاع جديد</h3>
                        </div>
                        <button
                            type="button"
                            onClick={() => {
                                setPhase('list');
                                resetBuilder();
                            }}
                            className="text-slate-500 hover:text-slate-800 dark:text-white/50 dark:hover:text-white flex items-center gap-1 text-xs font-bold transition-colors px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5"
                        >
                            <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                            <span>عودة</span>
                        </button>
                    </div>

                    <div className="space-y-3">
                        <div>
                            <label className="text-xs font-bold text-slate-600 dark:text-white/70 block mb-1.5">عنوان الاستطلاع</label>
                            <input
                                type="text"
                                value={pollTitle}
                                onChange={e => setPollTitle(e.target.value)}
                                placeholder="مثلاً: استبيان حول جودة الخدمات الإدارية"
                                className="w-full bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
                            />
                        </div>

                        <div className="flex items-center justify-between gap-3 bg-slate-50/80 dark:bg-white/5 px-3.5 py-2 rounded-xl border border-slate-200/70 dark:border-white/10">
                            <label className="text-xs font-bold text-slate-700 dark:text-white/80">عدد الأسئلة في الاستطلاع</label>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setTotalQuestions(Math.max(1, totalQuestions - 1))}
                                    className="w-7 h-7 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-white font-bold text-sm hover:bg-slate-100 transition-colors"
                                >
                                    -
                                </button>
                                <input
                                    type="number"
                                    min="1"
                                    max="20"
                                    value={totalQuestions}
                                    onChange={e => setTotalQuestions(Math.max(1, Math.min(20, parseInt(e.target.value) || 1)))}
                                    className="w-12 bg-white dark:bg-black/40 border border-slate-200 dark:border-white/10 rounded-lg py-1 text-center text-slate-900 dark:text-white font-mono text-sm font-bold focus:outline-none"
                                />
                                <button
                                    type="button"
                                    onClick={() => setTotalQuestions(Math.min(20, totalQuestions + 1))}
                                    className="w-7 h-7 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-white font-bold text-sm hover:bg-slate-100 transition-colors"
                                >
                                    +
                                </button>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={startBuilding}
                            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl transition-all flex items-center justify-center gap-2 text-sm shadow-sm active:scale-[0.99]"
                        >
                            <span>البدء ببناء الأسئلة</span>
                            <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
                        </button>
                    </div>
                </div>
            )}

            {phase === 'building' && (
                <div className="bg-white/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-white/10 rounded-2xl p-3.5 sm:p-4 max-w-2xl mx-auto space-y-3 animate-in slide-in-from-right duration-200 shadow-sm">
                    {/* ترويسة مدمجة بدون فراغات */}
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-white/10 pb-2">
                        <span className="text-emerald-700 dark:text-emerald-400 font-bold text-sm sm:text-base">بناء الأسئلة</span>
                        <span className="bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-700/40 px-2.5 py-0.5 rounded-lg text-xs font-mono font-bold">
                            {currentStep} / {totalQuestions}
                        </span>
                    </div>

                    {/* نص السؤال */}
                    <div>
                        <label className="text-xs font-bold text-emerald-700 dark:text-emerald-400 mb-1 flex items-center gap-1.5">
                            <HelpCircle className="w-3.5 h-3.5" />
                            <span>نص السؤال رقم {currentStep}</span>
                        </label>
                        <input
                            type="text"
                            value={currentQuestionText}
                            onChange={e => setCurrentQuestionText(e.target.value)}
                            placeholder="اكتب السؤال هنا..."
                            className="w-full bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/10 rounded-xl px-3.5 py-2 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 text-sm sm:text-base font-medium"
                        />
                    </div>

                    {/* سطر عدد الخيارات في نفس السطر + نوع الاختيار */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-black/30 rounded-xl border border-slate-200/80 dark:border-white/10 px-3 py-1.5">
                            <span className="text-xs font-bold text-slate-700 dark:text-white/80 flex items-center gap-1.5 whitespace-nowrap">
                                <ListChecks className="w-3.5 h-3.5 text-slate-500" />
                                <span>عدد خيارات الإجابة</span>
                            </span>
                            <div className="flex items-center gap-1.5 bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-white/10 p-0.5">
                                <button
                                    type="button"
                                    onClick={() => handleOptionsCountChange(currentOptionsCount - 1)}
                                    className="w-6 h-6 hover:bg-slate-100 dark:hover:bg-white/10 rounded text-slate-700 dark:text-white font-bold text-sm transition-colors"
                                >
                                    -
                                </button>
                                <span className="w-6 text-center font-mono text-slate-900 dark:text-white text-sm font-bold">
                                    {currentOptionsCount}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => handleOptionsCountChange(currentOptionsCount + 1)}
                                    className="w-6 h-6 hover:bg-slate-100 dark:hover:bg-white/10 rounded text-slate-700 dark:text-white font-bold text-sm transition-colors"
                                >
                                    +
                                </button>
                            </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-black/30 rounded-xl border border-slate-200/80 dark:border-white/10 px-3 py-1.5">
                            <span className="text-xs font-bold text-slate-700 dark:text-white/80 flex items-center gap-1.5 whitespace-nowrap">
                                <MousePointerClick className="w-3.5 h-3.5 text-slate-500" />
                                <span>نوع الاختيار</span>
                            </span>
                            <div className="flex bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-white/10 p-0.5 gap-0.5">
                                <button
                                    type="button"
                                    onClick={() => setCurrentQuestionType('single')}
                                    className={cn(
                                        "px-2.5 py-1 text-[11px] font-bold rounded-md transition-all",
                                        currentQuestionType === 'single'
                                            ? "bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"
                                            : "text-slate-500 dark:text-white/40 hover:text-slate-800 dark:hover:text-white"
                                    )}
                                >
                                    خيار واحد
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCurrentQuestionType('multiple')}
                                    className={cn(
                                        "px-2.5 py-1 text-[11px] font-bold rounded-md transition-all",
                                        currentQuestionType === 'multiple'
                                            ? "bg-purple-50 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300"
                                            : "text-slate-500 dark:text-white/40 hover:text-slate-800 dark:hover:text-white"
                                    )}
                                >
                                    عدة خيارات
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* نصوص الإجابات + تفعيل السبب (اختياري / إجباري) لكل خيار */}
                    <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-white/10">
                        <label className="text-xs font-bold text-slate-500 dark:text-white/50 block">نصوص الإجابات</label>
                        {Array.from({ length: currentOptionsCount }).map((_, idx) => {
                            const opt = currentOptions[idx] || { text: '', hasReason: false, reasonRequired: false };
                            return (
                                <div key={idx} className="bg-slate-50/70 dark:bg-white/5 border border-slate-200/70 dark:border-white/10 rounded-xl p-2 space-y-1.5">
                                    <div className="flex items-center gap-2">
                                        <span className="bg-white dark:bg-white/5 border border-slate-200/80 dark:border-white/10 w-7 h-8 flex items-center justify-center rounded-lg text-slate-500 dark:text-white/40 text-xs font-mono shrink-0">
                                            {idx + 1}
                                        </span>
                                        <input
                                            type="text"
                                            value={opt.text}
                                            onChange={e => updateOptionAt(idx, { text: e.target.value })}
                                            placeholder={`الخيار ${idx + 1}`}
                                            className="flex-1 bg-white dark:bg-black/40 border border-slate-200 dark:border-white/10 rounded-lg px-3 py-1.5 text-slate-900 dark:text-white text-xs sm:text-sm focus:outline-none focus:border-emerald-500/50"
                                        />
                                        <label className="flex items-center gap-1.5 cursor-pointer select-none px-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-white/5 shrink-0">
                                            <input
                                                type="checkbox"
                                                checked={opt.hasReason}
                                                onChange={e => updateOptionAt(idx, {
                                                    hasReason: e.target.checked,
                                                    reasonRequired: e.target.checked ? opt.reasonRequired : false
                                                })}
                                                className="w-3.5 h-3.5 rounded accent-emerald-600 cursor-pointer"
                                            />
                                            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">السبب</span>
                                        </label>
                                    </div>

                                    {opt.hasReason && (
                                        <div className="flex items-center justify-between gap-2 pr-9 pt-1 border-t border-slate-200/50 dark:border-white/5">
                                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                                حالة حقل «أدخل السبب» عند اختيار هذا الجواب:
                                            </span>
                                            <div className="flex items-center bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-white/10 p-0.5 gap-0.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => updateOptionAt(idx, { reasonRequired: false })}
                                                    className={cn(
                                                        "px-2 py-0.5 text-[10px] font-bold rounded transition-colors",
                                                        !opt.reasonRequired
                                                            ? "bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300"
                                                            : "text-slate-400 hover:text-slate-700"
                                                    )}
                                                >
                                                    اختياري
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => updateOptionAt(idx, { reasonRequired: true })}
                                                    className={cn(
                                                        "px-2 py-0.5 text-[10px] font-bold rounded transition-colors",
                                                        opt.reasonRequired
                                                            ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                                                            : "text-slate-400 hover:text-slate-700"
                                                    )}
                                                >
                                                    إجباري
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {/* تفعيل حقل إضافة تعليق لهذا السؤال */}
                    <div className="pt-2 border-t border-slate-100 dark:border-white/10 space-y-2">
                        <label className="flex items-center gap-2 cursor-pointer select-none w-fit">
                            <input
                                type="checkbox"
                                checked={currentHasComment}
                                onChange={e => {
                                    setCurrentHasComment(e.target.checked);
                                    if (!e.target.checked) {
                                        setCurrentCommentRequired(false);
                                    }
                                }}
                                className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                            />
                            <MessageSquare className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">تفعيل حقل إضافة تعليق لهذا السؤال</span>
                        </label>

                        {currentHasComment && (
                            <div className="bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/40 rounded-xl p-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 animate-in fade-in duration-150">
                                <input
                                    type="text"
                                    value={currentCommentLabel}
                                    onChange={e => setCurrentCommentLabel(e.target.value)}
                                    placeholder="ادخل نص اسم حقل التعليق..."
                                    className="flex-1 bg-white dark:bg-black/40 border border-emerald-200 dark:border-white/10 rounded-lg px-3 py-1.5 text-xs sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                                />
                                <div className="flex items-center justify-end bg-white dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-white/10 p-0.5 gap-0.5 shrink-0 self-end sm:self-auto">
                                    <button
                                        type="button"
                                        onClick={() => setCurrentCommentRequired(false)}
                                        className={cn(
                                            "px-2.5 py-1 text-[11px] font-bold rounded transition-colors",
                                            !currentCommentRequired
                                                ? "bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300"
                                                : "text-slate-400 hover:text-slate-700"
                                        )}
                                    >
                                        اختياري
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setCurrentCommentRequired(true)}
                                        className={cn(
                                            "px-2.5 py-1 text-[11px] font-bold rounded transition-colors",
                                            currentCommentRequired
                                                ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                                                : "text-slate-400 hover:text-slate-700"
                                        )}
                                    >
                                        إجباري
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="pt-2 flex items-center justify-between gap-2">
                        {currentStep > 1 ? (
                            <button
                                type="button"
                                onClick={() => handleJumpToStep(currentStep - 1)}
                                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/5 dark:hover:bg-white/10 text-slate-700 dark:text-white text-xs font-bold transition-colors"
                            >
                                السؤال السابق
                            </button>
                        ) : <div />}

                        <div className="flex items-center gap-2">
                            {isEditingFromReview && (
                                <button
                                    type="button"
                                    onClick={handleSaveAndReturnToReview}
                                    className="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded-xl flex items-center gap-1.5 text-xs sm:text-sm transition-all shadow-sm active:scale-95"
                                >
                                    <Save className="w-4 h-4" />
                                    <span>حفظ التعديل</span>
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={handleNextQuestion}
                                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-5 rounded-xl flex items-center gap-1.5 text-xs sm:text-sm transition-all shadow-sm active:scale-95"
                            >
                                <span>{currentStep === totalQuestions ? 'إتمام وإنهاء' : 'السؤال التالي'}</span>
                                <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {phase === 'review' && (
                <div className="bg-white/50 dark:bg-black/20 border border-gray-200 dark:border-white/10 rounded-2xl overflow-hidden p-6 max-w-2xl mx-auto space-y-6 animate-in zoom-in duration-300 shadow-sm">
                    <div className="text-center mb-6">
                        <div className="w-16 h-16 bg-brand-green/20 rounded-full flex items-center justify-center mx-auto mb-4 border border-brand-green/40">
                            <CheckCircle2 className="w-8 h-8 text-brand-green" />
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 dark:text-white">مراجعة الاستطلاع</h3>
                        <p className="text-gray-500 dark:text-white/40 mt-1">أنت على وشك نشر الاستطلاع التالي</p>
                    </div>

                    <div className="bg-white/50 dark:bg-black/40 rounded-xl border border-gray-200 dark:border-white/10 p-4 space-y-4 max-h-[400px] overflow-y-auto custom-scrollbar">
                        <div className="flex justify-between items-center border-b border-gray-200 dark:border-white/10 pb-2 mb-2">
                            <h4 className="font-bold text-lg text-gray-900 dark:text-white">{pollTitle}</h4>
                            <span className="text-xs text-brand-green font-bold bg-brand-green/10 px-2 py-1 rounded">
                                {collectedQuestions.length} أسئلة
                            </span>
                        </div>

                        {collectedQuestions.map((q, i) => (
                            <div key={i} className="bg-gray-50 dark:bg-white/5 rounded-lg p-3 group relative hover:bg-gray-100 dark:hover:bg-white/10 transition-colors">
                                <div className="flex justify-between items-start mb-2 pl-8">
                                    <span className="text-brand-green font-bold text-sm">سؤال {i + 1}: {q.text}</span>
                                    <span className="text-[10px] bg-gray-200 dark:bg-white/10 px-2 py-0.5 rounded text-gray-500 dark:text-white/50">
                                        {q.type === 'single' ? 'خيار واحد' : 'عدة خيارات'}
                                    </span>
                                </div>
                                <ul className="list-disc list-inside text-xs text-gray-500 dark:text-white/60 space-y-1 mb-2">
                                    {q.options.map((opt, j) => (
                                        <li key={j}>
                                            <span>{opt.text}</span>
                                            {opt.hasReason && (
                                                <span className="mr-1.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 font-bold">
                                                    + السبب ({opt.reasonRequired ? 'إجباري' : 'اختياري'})
                                                </span>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                                {q.hasComment && (
                                    <div className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-1 rounded-lg border border-emerald-200/60 dark:border-emerald-800/40">
                                        حقل تعليق: «{q.commentLabel}» ({q.commentRequired ? 'إجباري' : 'اختياري'})
                                    </div>
                                )}

                                {/* Action Buttons per Question */}
                                <div className="absolute top-2 left-2 flex flex-col gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                                    <button
                                        onClick={() => handleJumpToStep(i + 1, true)}
                                        className="p-1.5 bg-blue-500/10 hover:bg-blue-500/20 text-blue-500 rounded-lg"
                                        title="تعديل السؤال"
                                    >
                                        <Edit className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        onClick={() => handleDeleteQuestion(i)}
                                        className="p-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-500 rounded-lg"
                                        title="حذف السؤال"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            </div>
                        ))}

                        {/* Add Question Button */}
                        <button
                            onClick={handleAddQuestion}
                            className="w-full py-3 border-2 border-dashed border-gray-300 dark:border-white/10 rounded-xl text-gray-400 dark:text-white/40 hover:text-brand-green hover:border-brand-green/50 dark:hover:text-white dark:hover:border-white/30 hover:bg-gray-50 dark:hover:bg-white/5 transition-all flex items-center justify-center gap-2 font-bold text-sm group"
                        >
                            <Plus className="w-4 h-4 group-hover:scale-110 transition-transform" />
                            إضافة سؤال جديد
                        </button>
                    </div>

                    {/* خيار إظهار حقل التعليق العام للاستطلاع */}
                    <label className="flex items-center gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 cursor-pointer hover:border-emerald-500/40 transition-colors">
                        <input
                            type="checkbox"
                            checked={allowGeneralComment}
                            onChange={(e) => setAllowGeneralComment(e.target.checked)}
                            className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <div className="flex flex-col">
                            <span className="text-sm font-bold text-slate-800 dark:text-white">
                                إظهار حقل التعليق الخاص بكل الاستطلاع
                            </span>
                            <span className="text-xs text-slate-500 dark:text-white/50">
                                يتيح للمشارك كتابة تعليق عام في نهاية الاستطلاع عند تفعيله
                            </span>
                        </div>
                    </label>

                    <div className="flex gap-4 pt-4">
                        <button
                            type="button"
                            onClick={() => {
                                // Default Edit Behavior -> Go to config
                                setPhase('config');
                            }}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/5 dark:hover:bg-white/10 dark:text-white font-bold py-3 px-6 rounded-xl transition-colors flex items-center gap-2"
                        >
                            <Edit className="w-4 h-4" />
                            تعديل العنوان
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                if (confirm("هل تريد إلغاء النشر وحذف المسودة؟")) {
                                    setPhase('list');
                                    setCollectedQuestions([]);
                                }
                            }}
                            disabled={isLoading}
                            className="text-red-400 font-bold px-4 hover:bg-red-500/10 rounded-xl transition-colors"
                        >
                            إلغاء
                        </button>

                        <button
                            type="button"
                            onClick={publishPoll}
                            disabled={isLoading}
                            className="flex-1 bg-brand-green hover:bg-brand-green/90 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg hover:shadow-brand-green/20 disabled:opacity-50"
                        >
                            {isLoading ? 'جاري النشر...' : 'نشر الاستطلاع الآن'}
                            {!isLoading && <Save className="w-5 h-5" />}
                        </button>
                    </div>
                </div>
            )}

            {phase === 'view' && (
                <div className="bg-white/50 dark:bg-black/20 border border-gray-200 dark:border-white/10 rounded-2xl overflow-hidden p-6 max-w-2xl mx-auto space-y-6 animate-in zoom-in duration-300">
                    <button
                        onClick={() => {
                            setPhase('list');
                            setCollectedQuestions([]);
                            setSelectedPollId(null);
                        }}
                        className="text-gray-500 dark:text-white/40 hover:text-gray-900 dark:hover:text-white flex items-center gap-2 text-sm transition-colors mb-4"
                    >
                        <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
                        عودة للقائمة
                    </button>

                    <div className="text-center mb-6">
                        <div className="w-16 h-16 bg-blue-500/20 rounded-full flex items-center justify-center mx-auto mb-4 border border-blue-500/40">
                            <ListChecks className="w-8 h-8 text-blue-500" />
                        </div>
                        <h3 className="text-xl font-bold text-gray-900 dark:text-white">تفاصيل الاستطلاع</h3>
                        <p className="text-gray-500 dark:text-white/40 mt-1">عرض محتوى الاستطلاع (للقراءة فقط)</p>
                    </div>

                    <div className="bg-gray-100 dark:bg-black/40 rounded-xl border border-gray-200 dark:border-white/10 p-4 space-y-4 max-h-[500px] overflow-y-auto custom-scrollbar">
                        <h4 className="font-bold text-lg text-gray-900 dark:text-white border-b border-gray-200 dark:border-white/10 pb-2">{pollTitle}</h4>
                        {collectedQuestions.length === 0 ? (
                            <div className="text-center py-8 text-gray-400 dark:text-white/30">جارِ التحميل...</div>
                        ) : (
                            collectedQuestions.map((q, i) => (
                                <div key={i} className="bg-white dark:bg-white/5 rounded-lg p-3 shadow-sm dark:shadow-none">
                                    <div className="flex justify-between items-start mb-2">
                                        <span className="text-blue-600 dark:text-blue-400 font-bold text-sm">سؤال {i + 1}: {q.text}</span>
                                        <span className="text-[10px] bg-gray-200 dark:bg-white/10 px-2 py-0.5 rounded text-gray-600 dark:text-white/50">
                                            {q.type === 'single' ? 'خيار واحد' : 'عدة خيارات'}
                                        </span>
                                    </div>
                                    <ul className="list-disc list-inside text-xs text-gray-500 dark:text-white/60 space-y-1">
                                        {q.options.map((opt, j) => (
                                            <li key={j}>
                                                <span>{opt.text}</span>
                                                {opt.hasReason && (
                                                    <span className="mr-1.5 text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 font-bold">
                                                        + السبب ({opt.reasonRequired ? 'إجباري' : 'اختياري'})
                                                    </span>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                    {q.hasComment && (
                                        <div className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 px-2.5 py-1 rounded-lg border border-emerald-200/60 dark:border-emerald-800/40">
                                            حقل تعليق: «{q.commentLabel}» ({q.commentRequired ? 'إجباري' : 'اختياري'})
                                        </div>
                                    )}
                                </div>
                            ))
                        )}
                    </div>

                    <div className="flex justify-center pt-4">
                        <div className="text-gray-400 dark:text-white/30 text-xs">
                            * هذا الاستطلاع منشور بالفعل ولا يمكن تعديل نصوص الأسئلة للحفاظ على نزاهة البيانات
                        </div>
                    </div>
                </div>
            )}

            {/* مودال طباعة تقرير مصفوفة الاستطلاع A4 بالعرض (Landscape) */}
            {printPollId && (
                <PollMatrixPrintModal
                    pollId={printPollId}
                    onClose={() => setPrintPollId(null)}
                />
            )}

        </div>
    );
}
