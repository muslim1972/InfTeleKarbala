import React, { useState } from 'react';
import { FileText, PieChart, AlertCircle, Calendar, ChevronDown } from 'lucide-react';
import { AccordionSection } from '../ui/AccordionSection';
import TipsEditor from './TipsEditor';
import { PollCreator } from './PollCreator';
import { MediaSectionEditor } from './MediaSectionEditor';

interface MediaSupervisionPanelProps {
  className?: string;
}

export const MediaSupervisionPanel: React.FC<MediaSupervisionPanelProps> = ({ className = '' }) => {
  const [expandedSections, setExpandedSections] = useState({
    news_bar: false,
    polls: false,
    directives: false,
    conferences: false,
  });

  const toggleSection = (section: keyof typeof expandedSections) => {
    setExpandedSections(prev => ({
      ...prev,
      [section]: !prev[section]
    }));
  };

  return (
    <div className={`space-y-4 animate-in fade-in duration-300 ${className}`}>
      {/* 1. إدارة شريط الأخبار */}
      <AccordionSection
        id="news_bar"
        title="إدارة شريط الأخبار وتنويه البداية"
        icon={FileText}
        isOpen={expandedSections.news_bar}
        color="from-teal-600 to-teal-500"
        onToggle={() => toggleSection('news_bar')}
      >
        <div className="p-2 sm:p-3">
          <div className="flex justify-between items-center mb-3 text-xs text-slate-500 dark:text-slate-400">
            <p>تحديث وإدارة شريط الأخبار العاجلة الذي يظهر في أسفل شاشات التطبيق لجميع الموظفين.</p>
            <button
              type="button"
              onClick={() => toggleSection('news_bar')}
              className="text-slate-400 hover:text-slate-600 dark:hover:text-white flex items-center gap-1 transition-colors cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5 rotate-180" />
              إغلاق
            </button>
          </div>
          <TipsEditor appName="InfTeleKarbala" />
        </div>
      </AccordionSection>

      {/* 2. الاستطلاعات */}
      <AccordionSection
        id="polls"
        title="الاستطلاعات"
        icon={PieChart}
        isOpen={expandedSections.polls}
        color="from-purple-600 to-purple-500"
        onToggle={() => toggleSection('polls')}
      >
        <div className="p-2 sm:p-3">
          <PollCreator />
        </div>
      </AccordionSection>

      {/* 3. التوجيهات */}
      <AccordionSection
        id="directives"
        title="التوجيهات"
        icon={AlertCircle}
        isOpen={expandedSections.directives}
        color="from-red-600 to-red-500"
        onToggle={() => toggleSection('directives')}
      >
        <div className="p-2 sm:p-3">
          <MediaSectionEditor
            type="directive"
            title="محتوى التوجيهات الهامة"
            placeholder="اكتب التوجيه هنا... سيظهر هذا النص في نافذة منبثقة حمراء تتطلب تأكيد القراءة من الموظف."
          />
        </div>
      </AccordionSection>

      {/* 4. النشاطات */}
      <AccordionSection
        id="conferences"
        title="النشاطات"
        icon={Calendar}
        isOpen={expandedSections.conferences}
        color="from-emerald-600 to-emerald-500"
        onToggle={() => toggleSection('conferences')}
      >
        <div className="p-2 sm:p-3">
          <MediaSectionEditor
            type="conference"
            title="محتوى النشاطات والمؤتمرات"
            placeholder="اكتب تفاصيل المؤتمر أو النشاط الإعلامي هنا... سيظهر هذا النص في نافذة خضراء."
          />
        </div>
      </AccordionSection>
    </div>
  );
};
