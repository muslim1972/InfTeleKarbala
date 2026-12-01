/**
 * usePollBuilder.ts
 * خطاف معزول لإدارة حالة وعقود بناء الاستطلاعات والأسئلة (الأسباب لكل خيار + التعليق لكل سؤال)
 * مديرية اتصالات ومعلوماتية كربلاء — إطار عمل B.R.I.C.K
 */

import { useState, useCallback } from 'react';
import { toast } from 'react-hot-toast';

export interface OptionDraft {
    text: string;
    hasReason: boolean;
    reasonRequired: boolean;
}

export interface QuestionDraft {
    text: string;
    type: 'single' | 'multiple';
    options: OptionDraft[];
    hasComment: boolean;
    commentLabel: string;
    commentRequired: boolean;
}

export type PollCreatorPhase = 'list' | 'config' | 'building' | 'review' | 'stats' | 'view';

const createEmptyOption = (): OptionDraft => ({
    text: '',
    hasReason: false,
    reasonRequired: false
});

export function usePollBuilder() {
    const [phase, setPhase] = useState<PollCreatorPhase>('list');

    // Phase 1: Config
    const [pollTitle, setPollTitle] = useState('');
    const [totalQuestions, setTotalQuestions] = useState(1);

    // Phase 2: Building
    const [currentStep, setCurrentStep] = useState(1);
    const [currentQuestionText, setCurrentQuestionText] = useState('');
    const [currentQuestionType, setCurrentQuestionType] = useState<'single' | 'multiple'>('single');
    const [currentOptionsCount, setCurrentOptionsCount] = useState(2);
    const [currentOptions, setCurrentOptions] = useState<OptionDraft[]>([
        createEmptyOption(),
        createEmptyOption()
    ]);

    // إعدادات التعليق على مستوى السؤال
    const [currentHasComment, setCurrentHasComment] = useState(false);
    const [currentCommentLabel, setCurrentCommentLabel] = useState('');
    const [currentCommentRequired, setCurrentCommentRequired] = useState(false);

    // الأسئلة المجمعة
    const [collectedQuestions, setCollectedQuestions] = useState<QuestionDraft[]>([]);
    const [isEditingFromReview, setIsEditingFromReview] = useState(false);
    const [allowGeneralComment, setAllowGeneralComment] = useState(false);

    const resetCurrentQuestion = useCallback(() => {
        setCurrentQuestionText('');
        setCurrentQuestionType('single');
        setCurrentOptionsCount(2);
        setCurrentOptions([createEmptyOption(), createEmptyOption()]);
        setCurrentHasComment(false);
        setCurrentCommentLabel('');
        setCurrentCommentRequired(false);
    }, []);

    const resetBuilder = useCallback(() => {
        setPollTitle('');
        setTotalQuestions(1);
        setCurrentStep(1);
        setCollectedQuestions([]);
        setIsEditingFromReview(false);
        setAllowGeneralComment(false);
        resetCurrentQuestion();
    }, [resetCurrentQuestion]);

    const loadQuestionIntoState = useCallback((index: number, sourceQuestions?: QuestionDraft[]) => {
        const list = sourceQuestions || collectedQuestions;
        const existing = list[index];
        if (existing) {
            setCurrentQuestionText(existing.text);
            setCurrentQuestionType(existing.type);
            setCurrentOptionsCount(existing.options.length);
            setCurrentOptions(existing.options.map(o => ({
                text: o.text,
                hasReason: Boolean(o.hasReason),
                reasonRequired: Boolean(o.reasonRequired)
            })));
            setCurrentHasComment(Boolean(existing.hasComment));
            setCurrentCommentLabel(existing.commentLabel || '');
            setCurrentCommentRequired(Boolean(existing.commentRequired));
        } else {
            resetCurrentQuestion();
        }
    }, [collectedQuestions, resetCurrentQuestion]);

    const handleOptionsCountChange = useCallback((nextCount: number) => {
        const clamped = Math.max(2, Math.min(10, nextCount));
        setCurrentOptionsCount(clamped);
        setCurrentOptions(prev => {
            const copy = [...prev];
            if (clamped > copy.length) {
                for (let i = copy.length; i < clamped; i++) {
                    copy.push(createEmptyOption());
                }
            } else {
                copy.length = clamped;
            }
            return copy;
        });
    }, []);

    const updateOptionAt = useCallback((idx: number, patch: Partial<OptionDraft>) => {
        setCurrentOptions(prev => {
            const copy = [...prev];
            const existing = copy[idx] || createEmptyOption();
            copy[idx] = { ...existing, ...patch };
            return copy;
        });
    }, []);

    const startBuilding = useCallback(() => {
        if (!pollTitle.trim()) {
            toast.error('يرجى كتابة عنوان للاستطلاع');
            return;
        }
        setPhase('building');
        setCurrentStep(1);
        loadQuestionIntoState(0);
    }, [pollTitle, loadQuestionIntoState]);

    const handleNextQuestion = useCallback(() => {
        if (!currentQuestionText.trim()) {
            toast.error('يرجى كتابة نص السؤال');
            return;
        }

        const activeOptions = currentOptions.slice(0, currentOptionsCount);
        const validOptions = activeOptions.filter(o => o.text.trim().length > 0);
        if (validOptions.length < 2) {
            toast.error('يجب كتابة خيارين على الأقل');
            return;
        }

        if (currentHasComment && !currentCommentLabel.trim()) {
            toast.error('يرجى كتابة نص اسم حقل التعليق لهذا السؤال');
            return;
        }

        const questionDraft: QuestionDraft = {
            text: currentQuestionText.trim(),
            type: currentQuestionType,
            options: validOptions.map(o => ({
                text: o.text.trim(),
                hasReason: o.hasReason,
                reasonRequired: o.hasReason ? o.reasonRequired : false
            })),
            hasComment: currentHasComment,
            commentLabel: currentHasComment ? currentCommentLabel.trim() : '',
            commentRequired: currentHasComment ? currentCommentRequired : false
        };

        const updatedQuestions = [...collectedQuestions];
        updatedQuestions[currentStep - 1] = questionDraft;
        setCollectedQuestions(updatedQuestions);

        if (currentStep < totalQuestions) {
            const nextStep = currentStep + 1;
            setCurrentStep(nextStep);
            loadQuestionIntoState(nextStep - 1, updatedQuestions);
            const formElement = document.getElementById('poll-creator-form');
            if (formElement) formElement.scrollIntoView({ behavior: 'smooth' });
        } else {
            setIsEditingFromReview(false);
            setPhase('review');
        }
    }, [
        currentQuestionText,
        currentOptions,
        currentOptionsCount,
        currentHasComment,
        currentCommentLabel,
        currentCommentRequired,
        currentQuestionType,
        collectedQuestions,
        currentStep,
        totalQuestions,
        loadQuestionIntoState
    ]);

    // حفظ التعديل والعودة الفورية إلى واجهة مراجعة ونشر الاستطلاع
    const handleSaveAndReturnToReview = useCallback(() => {
        if (!currentQuestionText.trim()) {
            toast.error('يرجى كتابة نص السؤال');
            return;
        }

        const activeOptions = currentOptions.slice(0, currentOptionsCount);
        const validOptions = activeOptions.filter(o => o.text.trim().length > 0);
        if (validOptions.length < 2) {
            toast.error('يجب كتابة خيارين على الأقل');
            return;
        }

        if (currentHasComment && !currentCommentLabel.trim()) {
            toast.error('يرجى كتابة نص اسم حقل التعليق لهذا السؤال');
            return;
        }

        const questionDraft: QuestionDraft = {
            text: currentQuestionText.trim(),
            type: currentQuestionType,
            options: validOptions.map(o => ({
                text: o.text.trim(),
                hasReason: o.hasReason,
                reasonRequired: o.hasReason ? o.reasonRequired : false
            })),
            hasComment: currentHasComment,
            commentLabel: currentHasComment ? currentCommentLabel.trim() : '',
            commentRequired: currentHasComment ? currentCommentRequired : false
        };

        const updatedQuestions = [...collectedQuestions];
        updatedQuestions[currentStep - 1] = questionDraft;
        setCollectedQuestions(updatedQuestions);
        setIsEditingFromReview(false);
        setPhase('review');
        toast.success('تم حفظ التعديل');
    }, [
        currentQuestionText,
        currentOptions,
        currentOptionsCount,
        currentHasComment,
        currentCommentLabel,
        currentCommentRequired,
        currentQuestionType,
        collectedQuestions,
        currentStep
    ]);

    const handleJumpToStep = useCallback((step: number, fromReview = false) => {
        if (fromReview) {
            setIsEditingFromReview(true);
        }
        setPhase('building');
        setTotalQuestions(prev => Math.max(collectedQuestions.length, step, prev));
        setCurrentStep(step);
        loadQuestionIntoState(step - 1);
    }, [collectedQuestions.length, loadQuestionIntoState]);

    const handleAddQuestion = useCallback(() => {
        const newTotal = collectedQuestions.length + 1;
        setTotalQuestions(newTotal);
        handleJumpToStep(newTotal, true);
    }, [collectedQuestions.length, handleJumpToStep]);

    const handleDeleteQuestion = useCallback((index: number) => {
        if (collectedQuestions.length <= 1) {
            toast.error('لا يمكن حذف السؤال الأخير');
            return;
        }
        const updated = collectedQuestions.filter((_, i) => i !== index);
        setCollectedQuestions(updated);
        setTotalQuestions(updated.length);
    }, [collectedQuestions]);

    return {
        phase,
        setPhase,
        pollTitle,
        setPollTitle,
        totalQuestions,
        setTotalQuestions,
        currentStep,
        setCurrentStep,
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
        isEditingFromReview,
        allowGeneralComment,
        setAllowGeneralComment,
        resetBuilder,
        startBuilding,
        handleNextQuestion,
        handleSaveAndReturnToReview,
        handleJumpToStep,
        handleAddQuestion,
        handleDeleteQuestion
    };
}
