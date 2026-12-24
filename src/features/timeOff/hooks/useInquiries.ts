import { useState, useCallback } from 'react';
import { toast } from 'react-hot-toast';
import { flushPush } from '../../../services/notifications';
import { sendInquiry, answerInquiry, acknowledgeInquiry } from '../services/timeOffService';

export function useInquiries(onDone?: () => void) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleSend = useCallback(
    async (inquiryId: string) => {
      setBusyId(inquiryId);
      try {
        const res = await sendInquiry(inquiryId);
        if (!res?.success) {
          toast.error(res?.message || 'تعذر إرسال الاستيضاح');
          return false;
        }
        toast.success('تم إرسال الاستيضاح للمنتسب (مهلة 24 ساعة)');
        void flushPush();
        onDone?.();
        return true;
      } catch (e: any) {
        toast.error(e?.message || 'تعذر إرسال الاستيضاح');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [onDone]
  );

  const handleAnswer = useCallback(
    async (inquiryId: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) {
        toast.error('يرجى كتابة السبب، لا يمكن إرسال رد فارغ');
        return false;
      }
      if (trimmed.length > 256) {
        toast.error('الحد الأقصى للإجابة هو 256 حرفاً');
        return false;
      }
      setBusyId(inquiryId);
      try {
        const res = await answerInquiry(inquiryId, trimmed);
        if (!res?.success) {
          toast.error(res?.message || 'تعذر إرسال الإجابة');
          return false;
        }
        toast.success('تم إرسال إجابتك إلى الإداري ومشرف البصمة');
        void flushPush();
        onDone?.();
        return true;
      } catch (e: any) {
        toast.error(e?.message || 'تعذر إرسال الإجابة');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [onDone]
  );

  const handleAck = useCallback(
    async (inquiryId: string, role: 'admin' | 'biometric') => {
      setBusyId(inquiryId);
      try {
        const res = await acknowledgeInquiry(inquiryId, role);
        if (!res?.success) {
          toast.error(res?.message || 'تعذر حفظ التأشير');
          return false;
        }
        toast.success(role === 'admin' ? 'تم الحفظ (اطلعت)' : 'تم التأشير والحفظ');
        onDone?.();
        return true;
      } catch (e: any) {
        toast.error(e?.message || 'تعذر حفظ التأشير');
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [onDone]
  );

  return { busyId, handleSend, handleAnswer, handleAck };
}
