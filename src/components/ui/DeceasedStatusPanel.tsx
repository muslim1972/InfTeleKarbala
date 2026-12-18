import React from 'react';
import { Input } from './Input';

interface DeceasedStatusPanelProps {
  fullName: string;
  gender?: string | null;
  deathDate: string;
  disabled?: boolean;
  onChangeDate: (date: string) => void;
}

/**
 * بطاقة إدخال وعرض حالة «وفاة الموظف» في إدارة الموظفين.
 * - الوضع النهاري: خلفية سوداء فحمية محايدة (#1C1C1E) وكتابة بيضاء.
 * - الوضع الليلي: خلفية بيضاء عاجية مطفأة (#E8E5DC) وكتابة صفراء ذهبية مقروءة (#9A6700).
 */
export const DeceasedStatusPanel: React.FC<DeceasedStatusPanelProps> = ({
  fullName,
  gender,
  deathDate,
  disabled,
  onChangeDate,
}) => {
  const isFemale = gender === 'female';
  const transitionPhrase = isFemale ? 'انتقلت إلى رحمة الله الموظفة' : 'انتقل إلى رحمة الله الموظف';

  return (
    <div
      dir="rtl"
      className="rounded-2xl border-2 px-5 py-6 text-center space-y-4 shadow-md animate-in fade-in slide-in-from-top-2 duration-200 bg-[#1C1C1E] text-white border-neutral-700 dark:bg-[#E8E5DC] dark:text-[#9A6700] dark:border-[#C7B07A]"
    >
      <p
        className="text-2xl sm:text-3xl font-bold tracking-wide leading-relaxed"
        style={{ fontFamily: "'Amiri', 'Traditional Arabic', 'Diwani Letter', serif" }}
      >
        إنا لله وإنا إليه راجعون
      </p>

      <div className="flex flex-wrap items-center justify-center gap-2 text-sm sm:text-base font-bold leading-8">
        <span>{transitionPhrase}</span>
        <span className="underline decoration-dotted underline-offset-4 px-1">
          {fullName || '—'}
        </span>
        <span>بتاريخ</span>
        <div className="inline-block w-44">
          <Input
            type="date"
            value={deathDate}
            onChange={(e) => onChangeDate(e.target.value)}
            disabled={disabled}
            required
            className="text-center font-mono text-sm h-9 bg-neutral-800 text-white border-neutral-600 focus:border-white dark:bg-[#F5F2EA] dark:text-[#7A5000] dark:border-[#B89B5E]"
          />
        </div>
      </div>

      <p
        className="text-base sm:text-lg font-semibold opacity-95 pt-1"
        style={{ fontFamily: "'Amiri', 'Traditional Arabic', serif" }}
      >
        ولا حول ولا قوة إلا بالله العلي العظيم
      </p>
    </div>
  );
};
