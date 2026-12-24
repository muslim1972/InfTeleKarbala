import React, { useState } from 'react';
import { Send, CheckCircle, AlertTriangle, Loader2, Clock } from 'lucide-react';
import { useInquiries } from '../hooks/useInquiries';

export interface InquiryNotificationItem {
  id: string;
  type: string;
  title?: string;
  content?: string;
  metadata?: Record<string, any> | null;
}

interface Props {
  notification: InquiryNotificationItem;
  onActionComplete: (notificationId: string) => void;
}

export const InquiryCard: React.FC<Props> = ({ notification, onActionComplete }) => {
  const meta = notification.metadata || {};
  const inquiryId = meta.inquiry_id as string | undefined;
  const [responseText, setResponseText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const { busyId, handleSend, handleAnswer, handleAck } = useInquiries(() => {
    onActionComplete(notification.id);
  });

  if (!inquiryId) return null;
  const isBusy = busyId === inquiryId;

  if (notification.type === 'tof_inquiry_draft') {
    return (
      <div className="mt-2 pt-2 border-t border-amber-200 dark:border-amber-800/50 space-y-2">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => handleSend(inquiryId)}
          className="w-full py-2 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60 transition"
        >
          {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          <span>إرسال الاستيضاح للمنتسب</span>
        </button>
      </div>
    );
  }

  if (notification.type === 'tof_inquiry_request') {
    const remaining = 256 - responseText.length;
    const deadlineIso = meta.deadline_at as string | undefined;
    const deadlineMs = deadlineIso ? Date.parse(deadlineIso) : NaN;
    const hoursLeft = Number.isFinite(deadlineMs) ? (deadlineMs - Date.now()) / 3600000 : null;
    const deadlineText = Number.isFinite(deadlineMs)
      ? new Intl.DateTimeFormat('ar-IQ', {
          timeZone: 'Asia/Baghdad',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(deadlineMs))
      : null;

    return (
      <div className="mt-2 pt-2 border-t border-rose-200 dark:border-rose-800/50 space-y-2">
        {deadlineText && (
          <div
            className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-bold ${
              hoursLeft !== null && hoursLeft <= 4
                ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
                : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
            }`}
          >
            <span className="inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              آخر موعد للرد: <span className="dir-ltr">{deadlineText}</span>
            </span>
            {hoursLeft !== null && hoursLeft > 0 && hoursLeft <= 4 && (
              <span>متبقي أقل من {Math.ceil(hoursLeft)} س</span>
            )}
          </div>
        )}
        <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-200">
          اذكر السبب (إلزامي — بحد أقصى 256 حرفاً):
        </label>
        <textarea
          rows={3}
          maxLength={256}
          value={responseText}
          onChange={e => {
            setResponseText(e.target.value);
            if (localError) setLocalError(null);
          }}
          placeholder="اكتب توضيحك هنا..."
          className="w-full rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 dark:text-slate-400">
          <span>متبقي {remaining} حرف</span>
          <span>{responseText.length} / 256</span>
        </div>
        {localError && (
          <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">{localError}</p>
        )}
        <button
          type="button"
          disabled={isBusy}
          onClick={() => {
            if (!responseText.trim()) {
              setLocalError('يرجى كتابة السبب، لا يمكن إرسال رد فارغ');
              return;
            }
            handleAnswer(inquiryId, responseText);
          }}
          className="w-full py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60 transition"
        >
          {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          <span>إرسال الإجابة</span>
        </button>
      </div>
    );
  }

  if (notification.type === 'tof_inquiry_response_admin') {
    return (
      <div className="mt-2 pt-2 border-t border-emerald-200 dark:border-emerald-800/50">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => handleAck(inquiryId, 'admin')}
          className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60 transition"
        >
          {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
          <span>اطلعت ويحفظ</span>
        </button>
      </div>
    );
  }

  if (notification.type === 'tof_inquiry_response_biometric') {
    return (
      <div className="mt-2 pt-2 border-t border-sky-200 dark:border-sky-800/50">
        <button
          type="button"
          disabled={isBusy}
          onClick={() => handleAck(inquiryId, 'biometric')}
          className="w-full py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60 transition"
        >
          {isBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
          <span>تم تأشيره ويحفظ</span>
        </button>
      </div>
    );
  }

  if (notification.type === 'tof_inquiry_escalated') {
    return (
      <div className="mt-2 pt-2 border-t border-rose-200 dark:border-rose-800/50 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rose-600 dark:text-rose-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          تصعيد تلقائي بعد انتهاء 24 ساعة
        </span>
        <button
          type="button"
          onClick={() => onActionComplete(notification.id)}
          className="py-1.5 px-3 rounded-lg bg-slate-700 hover:bg-slate-800 text-white text-[11px] font-bold transition"
        >
          اطلعت
        </button>
      </div>
    );
  }

  return null;
};
