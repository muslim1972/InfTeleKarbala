import React from 'react';
import { X } from 'lucide-react';
import { formatDeceasedAnnouncement } from '../../utils/employeeStatusHelpers';

interface DeceasedAlertModalProps {
  open: boolean;
  onClose?: () => void;
  employee?: {
    full_name?: string | null;
    gender?: string | null;
    admin_status_detachment_date?: string | null;
  } | null;
  /** عند عرضه داخل تبويبة مباشرة كحاجز دائم دون إغلاق */
  inline?: boolean;
}

/**
 * نافذة / بطاقة التنبيه الحزينة لحساب الموظف المتوفى عند محاولة فتح التبويبات التفاعلية
 * (الطلبات، تثبيت البصمة).
 */
export const DeceasedAlertModal: React.FC<DeceasedAlertModalProps> = ({
  open,
  onClose,
  employee,
  inline = false,
}) => {
  if (!open) return null;

  const content = (
    <div
      dir="rtl"
      className="relative w-full max-w-md mx-auto rounded-2xl border-2 px-6 py-7 text-center space-y-4 shadow-2xl bg-[#1C1C1E] text-white border-neutral-700 dark:bg-[#E8E5DC] dark:text-[#9A6700] dark:border-[#C7B07A]"
    >
      {!inline && onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="إغلاق"
          className="absolute top-3 left-3 p-1.5 rounded-full opacity-80 hover:opacity-100 transition-opacity bg-white/10 dark:bg-[#9A6700]/15"
        >
          <X className="w-4 h-4" />
        </button>
      )}

      <p
        className="text-2xl sm:text-3xl font-bold leading-relaxed"
        style={{ fontFamily: "'Amiri', 'Traditional Arabic', 'Diwani Letter', serif" }}
      >
        إنا لله وإنا إليه راجعون
      </p>

      <p className="text-sm sm:text-base font-bold leading-7">
        {formatDeceasedAnnouncement(employee)}
      </p>

      <p
        className="text-sm sm:text-base font-semibold opacity-90 pt-1"
        style={{ fontFamily: "'Amiri', 'Traditional Arabic', serif" }}
      >
        ولا حول ولا قوة إلا بالله العلي العظيم
      </p>

      {!inline && onClose && (
        <div className="pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl text-xs font-bold transition-colors bg-white/15 hover:bg-white/25 text-white dark:bg-[#9A6700] dark:hover:bg-[#7A5000] dark:text-[#FAF8F2]"
          >
            إغلاق
          </button>
        </div>
      )}
    </div>
  );

  if (inline) {
    return <div className="py-10 px-4 flex items-center justify-center">{content}</div>;
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md">
        {content}
      </div>
    </div>
  );
};
