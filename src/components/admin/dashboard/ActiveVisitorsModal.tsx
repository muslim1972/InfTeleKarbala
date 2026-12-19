import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowRight,
  Calendar, 
  Users, 
  Printer,
  FileSpreadsheet, 
  Loader2, 
  AlertCircle,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { baghdadDateStr } from '../../../lib/attendanceHelpers';
import { cn } from '../../../lib/utils';
import { getSmartTripleName, formatWorkplaceHierarchy } from '../../../utils/profileUtils';

interface VisitorRecord {
  user_id: string;
  full_name: string;
  dept_text?: string | null;
  section_text?: string | null;
  unit_text?: string | null;
  workplace: string;
  last_login_at: string;
  visit_count: number;
  is_pwa?: boolean;
  phone_type?: 'iphone' | 'android' | null;
}

function phoneLabel(visitor: VisitorRecord) {
  if (!visitor.is_pwa) return '';
  if (visitor.phone_type === 'iphone') return 'آيفون';
  if (visitor.phone_type === 'android') return 'أندرويد';
  return 'غير محدد';
}

interface InactiveRecord {
  user_id: string;
  full_name: string;
  dept_text?: string | null;
  section_text?: string | null;
  unit_text?: string | null;
  workplace: string;
  last_seen_at?: string | null;
  visit_count: number;
  is_pwa?: boolean;
}

type TabType = 'active' | 'inactive';
type SortOption = 'date' | 'alpha' | 'workplace';

interface ActivityViewProps {
  onClose: () => void;
  theme: 'light' | 'dark';
  governorate: string;
}

const sortLabels: Record<SortOption, string> = {
  date: 'حسب التاريخ',
  alpha: 'حسب الحروف (أبجدياً)',
  workplace: 'حسب موقع العمل'
};

export const ActivityView: React.FC<ActivityViewProps> = ({
  onClose,
  theme,
  governorate
}) => {
  const [startDate, setStartDate] = useState(() => baghdadDateStr());
  const [endDate, setEndDate] = useState(startDate);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Data states
  const [visitors, setVisitors] = useState<VisitorRecord[]>([]);
  const [inactiveUsers, setInactiveUsers] = useState<InactiveRecord[]>([]);
  const [totalStaff, setTotalStaff] = useState<number>(0);
  const [totalVisitors, setTotalVisitors] = useState<number>(0);
  const [inactiveCount, setInactiveCount] = useState<number>(0);
  const [pwaCount, setPwaCount] = useState<number>(0);
  const [browserCount, setBrowserCount] = useState<number>(0);

  // Tab & Sort states
  const [activeTab, setActiveTab] = useState<TabType>('active');
  const [sortBy, setSortBy] = useState<SortOption>('date');
  const iphoneCount = visitors.filter(v => v.is_pwa && v.phone_type === 'iphone').length;

  const androidCount = visitors.filter(v => v.is_pwa && v.phone_type === 'android').length;
  const summary = [
    ['تطبيق PWA', pwaCount], ['متصفح', browserCount],
    ['آيفون', iphoneCount], ['أندرويد', androidCount],
    ['جهاز غير محدد', pwaCount - iphoneCount - androidCount], ['إجمالي الكادر', totalStaff],
  ] as const;

  useEffect(() => {
    let cancelled = false;
    setVisitors([]);
    setInactiveUsers([]);
    setTotalVisitors(0);
    setInactiveCount(0);
    if (!startDate || !endDate || startDate > endDate) {
      setError('اختر فترة صحيحة تبدأ في تاريخ لا يتجاوز تاريخ النهاية.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    async function fetchVisitors() {
      try {
        const { data, error } = await supabase.rpc('get_active_visitors_by_range', {
          p_start_date: startDate,
          p_end_date: endDate,
          p_governorate: governorate || 'karbala'
        });
        if (cancelled) return;
        if (error) throw error;
        setVisitors(data.visitors);
        setInactiveUsers(data.inactive_users);
        setTotalStaff(data.total_staff);
        setTotalVisitors(data.total_visitors);
        setInactiveCount(data.inactive_count);
        setPwaCount(data.pwa_count);
        setBrowserCount(data.browser_count);
      } catch {
        if (!cancelled) setError('تعذر جلب سجل النشاط. حاول مجدداً.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void fetchVisitors();
    return () => { cancelled = true; };
  }, [startDate, endDate, governorate]);

  const govNameAr = governorate === 'babil' ? 'بابل' : governorate === 'najaf' ? 'النجف الأشرف' : 'كربلاء المقدسة';

  const formatDateAr = (isoStr: string) => {
    try {
      const d = new Date(isoStr);
      const dateStr = d.toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'numeric', day: 'numeric' });
      const timeStr = d.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' });
      return `${dateStr} (${timeStr})`;
    } catch {
      return isoStr;
    }
  };

  // Sorted list based on activeTab and sortBy
  const sortedList = useMemo(() => {
    if (activeTab === 'active') {
      const list = [...visitors];
      if (sortBy === 'alpha') {
        return list.sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
      }
      if (sortBy === 'workplace') {
        return list.sort((a, b) => 
          (a.workplace || '').localeCompare(b.workplace || '', 'ar') ||
          a.full_name.localeCompare(b.full_name, 'ar')
        );
      }
      // 'date' -> latest login first
      return list.sort((a, b) => 
        new Date(b.last_login_at).getTime() - new Date(a.last_login_at).getTime()
      );
    } else {
      const list = [...inactiveUsers];
      if (sortBy === 'alpha') {
        return list.sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
      }
      if (sortBy === 'workplace') {
        return list.sort((a, b) => 
          (a.workplace || '').localeCompare(b.workplace || '', 'ar') ||
          a.full_name.localeCompare(b.full_name, 'ar')
        );
      }
      // 'date' -> most recent last seen first, null (never logged in) at bottom
      return list.sort((a, b) => {
        const timeA = a.last_seen_at ? new Date(a.last_seen_at).getTime() : 0;
        const timeB = b.last_seen_at ? new Date(b.last_seen_at).getTime() : 0;
        if (timeB !== timeA) return timeB - timeA;
        return a.full_name.localeCompare(b.full_name, 'ar');
      });
    }
  }, [activeTab, visitors, inactiveUsers, sortBy]);

  const handlePrint = () => {
    const isAct = activeTab === 'active';
    const reportTitle = isAct 
      ? 'سجل المتصفحين والولوج الفعلي للتطبيق' 
      : 'سجل الموظفين غير المتفاعلين مع التطبيق';

    const rowsHtml = sortedList.map((item, idx) => {
      if (isAct) {
        const v = item as VisitorRecord;
        const d = new Date(v.last_login_at);
        const dateStr = d.toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'numeric', day: 'numeric' });
        const timeStr = d.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' });
        const channelBadge = v.is_pwa 
          ? `<span style="background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px; display: inline-block; white-space: nowrap;">📱 تطبيق PWA</span>`
          : `<span style="background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px; display: inline-block; white-space: nowrap;">🌐 متصفح ويب</span>`;

        const tripleName = getSmartTripleName(v.full_name);
        const displayWorkplace = v.workplace || formatWorkplaceHierarchy(v.dept_text, v.section_text, v.unit_text, govNameAr);

        return `
          <tr style="border-bottom: 1px solid #e2e8f0; font-size: 12px;">
            <td style="padding: 7px 4px; text-align: center; color: #64748b; font-weight: bold; font-size: 11.5px;">${idx + 1}</td>
            <td style="padding: 7px 6px; font-weight: 700; color: #1e293b; white-space: nowrap;">${tripleName}</td>
            <td style="padding: 7px 6px; color: #1e293b; font-weight: 600; white-space: nowrap;">${displayWorkplace}</td>
            <td style="padding: 5px 4px; text-align: center; color: #0f172a; white-space: nowrap;">
              <div style="font-weight: 700; font-family: monospace; font-size: 11.5px;">${dateStr}</div>
              <div style="font-size: 10px; color: #64748b; margin-top: 1px;">${timeStr}</div>
            </td>
            <td style="padding: 6px 4px; text-align: center; white-space: nowrap;">
              ${channelBadge}
            </td>
            <td class="center">${phoneLabel(v)}</td>
          </tr>
        `;
      } else {
        const u = item as InactiveRecord;
        let lastActivityHtml = '';
        if (u.last_seen_at) {
          const d = new Date(u.last_seen_at);
          const dateStr = d.toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'numeric', day: 'numeric' });
          const timeStr = d.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' });
          lastActivityHtml = `
            <div style="font-weight: 700; font-family: monospace; font-size: 11.5px; color: #334155;">${dateStr}</div>
            <div style="font-size: 10px; color: #64748b; margin-top: 1px;">${timeStr}</div>
          `;
        } else {
          lastActivityHtml = `<span style="background: #fee2e2; color: #b91c1c; border: 1px solid #fecaca; padding: 2px 7px; border-radius: 4px; font-weight: 700; font-size: 10.5px; display: inline-block; white-space: nowrap;">لم يسجل أي دخول قط</span>`;
        }

        const tripleName = getSmartTripleName(u.full_name);
        const displayWorkplace = u.workplace || formatWorkplaceHierarchy(u.dept_text, u.section_text, u.unit_text, govNameAr);

        return `
          <tr style="border-bottom: 1px solid #e2e8f0; font-size: 12px;">
            <td style="padding: 7px 4px; text-align: center; color: #64748b; font-weight: bold; font-size: 11.5px;">${idx + 1}</td>
            <td style="padding: 7px 6px; font-weight: 700; color: #1e293b; white-space: nowrap;">${tripleName}</td>
            <td style="padding: 7px 6px; color: #1e293b; font-weight: 600; white-space: nowrap;">${displayWorkplace}</td>
            <td style="padding: 6px 4px; text-align: center; white-space: nowrap;">
              ${lastActivityHtml}
            </td>
          </tr>
        `;
      }
    }).join('');

    const statsPillsHtml = isAct
      ? `
        <span class="badge">المجموع: ${totalVisitors} موظفاً</span>
        <span class="badge">آيفون: ${iphoneCount}</span>
        <span class="badge-pwa">📱 PWA: ${pwaCount}</span>
        <span class="badge-browser">🌐 متصفح: ${browserCount}</span>
      `
      : `
        <span class="badge" style="background: #fef3c7; color: #92400e;">غير المتفاعلين: ${inactiveCount} موظفاً</span>
        <span class="badge" style="background: #e0f2fe; color: #0369a1;">كادر المديرية: ${totalStaff}</span>
      `;

    // Notice: Balanced column widths ensuring zero overflow on A4 portrait
    const tableHeadersHtml = isAct
      ? `
        <tr>
          <th style="width: 32px;" class="center">ت</th>
          <th style="width: 140px;">اسم الموظف</th>
          <th>مكان العمل</th>
          <th style="width: 90px;" class="center">آخر تصفح</th>
          <th style="width: 95px;" class="center">وسيلة الدخول</th>
          <th class="center">نوع الهاتف</th>
        </tr>
      `
      : `
        <tr>
          <th style="width: 32px;" class="center">ت</th>
          <th style="width: 140px;">اسم الموظف</th>
          <th>مكان العمل</th>
          <th style="width: 115px;" class="center">آخر نشاط</th>
        </tr>
      `;

    const htmlContent = `
      <!DOCTYPE html>
      <html dir="rtl" lang="ar">
      <head>
        <meta charset="utf-8" />
        <title>${reportTitle} - ${startDate} إلى ${endDate}</title>
        <style>
          @page {
            size: A4 portrait;
            margin: 10mm 10mm;
          }
          * {
            box-sizing: border-box;
          }
          body {
            font-family: 'Segoe UI', Tahoma, Arial, sans-serif;
            background: #fff;
            color: #0f172a;
            margin: 0;
            padding: 0;
            direction: rtl;
            width: 100%;
          }
          .header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 2px solid ${isAct ? '#0284c7' : '#d97706'};
            padding-bottom: 8px;
            margin-bottom: 12px;
          }
          .header-text {
            text-align: right;
          }
          .header-text h2 {
            margin: 0 0 3px 0;
            font-size: 15px;
            color: #0f172a;
          }
          .header-text h3 {
            margin: 0;
            font-size: 12.5px;
            color: ${isAct ? '#0284c7' : '#d97706'};
          }
          .doc-info {
            text-align: left;
            font-size: 10.5px;
            color: #64748b;
          }
          .title-box {
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 8px;
            padding: 8px 12px;
            margin-bottom: 12px;
            display: flex;
            justify-content: space-between;
            align-items: center;
          }
          .title-box h1 {
            margin: 0;
            font-size: 13.5px;
            color: #1e293b;
          }
          .stats-pills {
            display: flex;
            gap: 6px;
            align-items: center;
          }
          .badge {
            background: #e0f2fe;
            color: #0369a1;
            padding: 3px 8px;
            border-radius: 6px;
            font-weight: 700;
            font-size: 11px;
          }
          .badge-pwa {
            background: #dcfce7;
            color: #15803d;
            padding: 3px 8px;
            border-radius: 6px;
            font-weight: 700;
            font-size: 10.5px;
          }
          .badge-browser {
            background: #f1f5f9;
            color: #475569;
            padding: 3px 8px;
            border-radius: 6px;
            font-weight: 700;
            font-size: 10.5px;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            margin-bottom: 15px;
          }
          th {
            background: #0f172a;
            color: #fff;
            padding: 7px 5px;
            font-size: 11.5px;
            font-weight: 700;
            text-align: right;
            white-space: nowrap;
          }
          th.center {
            text-align: center;
          }
          td {
            border-bottom: 1px solid #e2e8f0;
          }
          .footer {
            margin-top: 15px;
            border-top: 1px dashed #cbd5e1;
            padding-top: 6px;
            font-size: 10px;
            color: #94a3b8;
            display: flex;
            justify-content: space-between;
          }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="header-text">
            <h2>جمهورية العراق - وزارة الاتصالات</h2>
            <h3>الشركة العامة للاتصالات والمعلوماتية - مديرية اتصالات ${govNameAr}</h3>
          </div>
          <div class="doc-info">
            <div>نظام الإدارة الموحد</div>
            <div>تاريخ الاستخراج: ${new Date().toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad' })}</div>
            <div style="margin-top: 2px;">الترتيب: ${sortLabels[sortBy]}</div>
          </div>
        </div>

        <div class="title-box">
          <div>
            <h1>${reportTitle}</h1>
            <div style="font-size: 12px; color: #64748b; margin-top: 2px;">
              الفترة المحددة: من <strong>${startDate}</strong> إلى <strong>${endDate}</strong>
            </div>
          </div>
          <div class="stats-pills">
            ${statsPillsHtml}
          </div>
        </div>

        <table>
          <thead>
            ${tableHeadersHtml}
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div class="footer">
          <div>تم التوليد آلياً عبر لوحة الإشراف المركزية</div>
          <div>صفحة 1 من 1</div>
        </div>

      </body>
      </html>
    `;

    const printIframe = document.createElement('iframe');
    printIframe.style.position = 'fixed';
    printIframe.style.right = '0';
    printIframe.style.bottom = '0';
    printIframe.style.width = '0';
    printIframe.style.height = '0';
    printIframe.style.border = '0';
    document.body.appendChild(printIframe);

    const iframeDoc = printIframe.contentWindow?.document;
    if (!iframeDoc) return;

    iframeDoc.open();
    iframeDoc.write(htmlContent);
    iframeDoc.close();

    printIframe.contentWindow?.addEventListener('afterprint', () => {
      printIframe.remove();
    });

    printIframe.contentWindow?.focus();
    printIframe.contentWindow?.print();
  };

  const handleExportExcel = () => {
    const isAct = activeTab === 'active';
    const filename = isAct 
      ? `سجل_المتصفحين_${startDate}_إلى_${endDate}.csv`
      : `سجل_الموظفين_غير_المتفاعلين_${startDate}_إلى_${endDate}.csv`;

    // UTF-8 BOM (﻿) ensures Excel and WPS open Arabic text flawlessly without encoding glitches
    let csvContent = '\uFEFF';
    
    if (isAct) {
      csvContent += 'ت,اسم الموظف,مكان العمل,تاريخ آخر تصفح,وقت آخر تصفح,وسيلة الدخول,نوع الهاتف\n';
      sortedList.forEach((item, idx) => {
        const v = item as VisitorRecord;
        const tripleName = getSmartTripleName(v.full_name);
        const displayWorkplace = v.workplace || formatWorkplaceHierarchy(v.dept_text, v.section_text, v.unit_text, govNameAr);
        const d = new Date(v.last_login_at);
        const dateStr = d.toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'numeric', day: 'numeric' });
        const timeStr = d.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' });
        const channel = v.is_pwa ? 'تطبيق PWA' : 'متصفح ويب';
        csvContent += `${idx + 1},"${tripleName.replace(/"/g, '""')}","${displayWorkplace.replace(/"/g, '""')}","${dateStr}","${timeStr}","${channel}","${phoneLabel(v)}"\n`;
      });
    } else {
      csvContent += 'ت,اسم الموظف,مكان العمل,حالة التفاعل,آخر نشاط مسجل للنظام\n';
      sortedList.forEach((item, idx) => {
        const u = item as InactiveRecord;
        const tripleName = getSmartTripleName(u.full_name);
        const displayWorkplace = u.workplace || formatWorkplaceHierarchy(u.dept_text, u.section_text, u.unit_text, govNameAr);
        let lastActivity = 'لم يسجل أي دخول قط';
        if (u.last_seen_at) {
          const d = new Date(u.last_seen_at);
          lastActivity = `${d.toLocaleDateString('ar-IQ', { timeZone: 'Asia/Baghdad', year: 'numeric', month: 'numeric', day: 'numeric' })} ${d.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' })}`;
        }
        csvContent += `${idx + 1},"${tripleName.replace(/"/g, '""')}","${displayWorkplace.replace(/"/g, '""')}","غير متفاعل","${lastActivity.replace(/"/g, '""')}"\n`;
      });
    }

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <section dir="rtl" className={cn(
      "mx-auto w-full max-w-7xl rounded-2xl border mb-6",
      theme === 'light' ? "bg-white border-gray-200 text-gray-900" : "bg-gray-900 border-white/10 text-white"
    )}>
          {/* Header - Compact to eliminate wasted vertical space */}
          <div className={cn(
            "flex items-center justify-between px-5 py-3 border-b",
            theme === 'light' ? "border-gray-100 bg-gray-50/50" : "border-white/5 bg-white/[0.02]"
          )}>
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-green-500/10 border border-green-500/20 flex items-center justify-center text-green-500">
                <Users className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-bold text-sm sm:text-base leading-tight">نشاط اليوم</h3>
                <p className="text-[11px] text-gray-400 mt-0.5">
                  مديرية اتصالات {govNameAr}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className={cn(
                "px-3 h-9 text-xs font-bold gap-2 rounded-lg flex items-center justify-center transition-colors",
                theme === 'light' 
                  ? "hover:bg-gray-200 text-gray-500" 
                  : "hover:bg-white/10 text-gray-400"
              )}
            >
              <ArrowRight className="w-4 h-4" /> العودة إلى الإحصاءات
            </button>
          </div>

          {/* Body - Streamlined layout */}
          <div className="p-2 sm:p-4 space-y-3">
            {/* Filter Section (Date Range) */}
            <div className={cn(
              "p-3 rounded-xl border space-y-1.5",
              theme === 'light' ? "bg-gray-50 border-gray-200/80" : "bg-white/[0.03] border-white/5"
            )}>
              <div className="flex items-center justify-between text-xs font-semibold text-gray-500 dark:text-gray-400">
                <span className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-green-500" />
                  فترة النشاط
                </span>
                {startDate && startDate === endDate && (
                  <span className="text-[10px] text-green-600 dark:text-green-400 bg-green-500/10 px-2 py-0.5 rounded-full font-normal">
                    عرض يوم واحد ({startDate})
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                <div>
                  <label className="block text-[10px] text-gray-500 dark:text-gray-400 mb-0.5">من تاريخ</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={e => setStartDate(e.target.value)}
                    className={cn(
                      "w-full px-2.5 py-1.5 rounded-lg text-xs border font-mono transition-all outline-none",
                      theme === 'light'
                        ? "bg-white border-gray-300 focus:border-green-500 focus:ring-1 focus:ring-green-500"
                        : "bg-gray-800 border-gray-700 text-white focus:border-green-500 focus:ring-1 focus:ring-green-500"
                    )}
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-gray-500 dark:text-gray-400 mb-0.5">إلى تاريخ</label>
                  <input
                    type="date"
                    value={endDate}
                    onChange={e => setEndDate(e.target.value)}
                    className={cn(
                      "w-full px-2.5 py-1.5 rounded-lg text-xs border font-mono transition-all outline-none",
                      theme === 'light'
                        ? "bg-white border-gray-300 focus:border-green-500 focus:ring-1 focus:ring-green-500"
                        : "bg-gray-800 border-gray-700 text-white focus:border-green-500 focus:ring-1 focus:ring-green-500"
                    )}
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 rounded-xl border border-slate-400/25 overflow-hidden text-xs sm:text-sm [&>*:nth-child(odd)]:border-l [&>*]:border-slate-400/20">
              {(['inactive', 'active'] as const).map(tab => (
                <button key={tab} type="button" aria-pressed={activeTab === tab}
                  onClick={() => setActiveTab(tab)}
                  className={cn('flex items-center justify-between gap-1 px-2 sm:px-4 py-3 font-bold',
                    activeTab === tab
                      ? tab === 'active' ? 'bg-green-700 text-white' : 'bg-amber-700 text-white'
                      : 'bg-slate-400/10 hover:bg-slate-400/20')}>
                  {tab === 'active' ? 'المتفاعلون' : 'غير المتفاعلين'}
                  <bdi className="tabular-nums">{loading || error ? '—' : tab === 'active' ? totalVisitors : inactiveCount}</bdi>
                </button>
              ))}
              {summary.map(([label, count]) => (
                <div key={label} className="flex items-center justify-between gap-1 border-t px-2 sm:px-4 py-2.5">
                  <span>{label}</span>
                  <bdi className="font-bold tabular-nums">{loading || error ? '—' : count}</bdi>
                </div>
              ))}
            </div>
            {activeTab === 'inactive' && !loading && !error && (
              <p className="text-xs">من غير المتفاعلين، سبق أن سجّل الدخول: {inactiveUsers.filter(u => u.last_seen_at).length}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 justify-between">
              <label className="flex items-center gap-2 text-xs font-bold">
                الفرز
                <select value={sortBy} onChange={e => setSortBy(e.target.value as SortOption)}
                  className={cn('rounded-lg border border-slate-400/30 py-1.5 px-2 text-xs',
                    theme === 'light' ? 'bg-white' : 'bg-gray-900')}>
                  {Object.entries(sortLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                </select>
              </label>
              {sortedList.length > 0 && !loading && !error && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleExportExcel}
                    className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20 border border-emerald-500/30 transition-all shadow-sm"
                    title="تصدير جدول البيانات إلى Excel مباشرة"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    تصدير Excel
                  </button>
                  <button
                    onClick={handlePrint}
                    className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-bold bg-green-500/10 text-green-600 dark:text-green-400 hover:bg-green-500/20 border border-green-500/30 transition-all shadow-sm"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    طباعة القائمة PDF
                  </button>
                </div>
              )}
            </div>

            {/* Error Message */}
            {error && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-500 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {!error && (loading ? (
              <div role="status" className="flex justify-center gap-2 py-10 text-sm">
                <Loader2 className="h-5 w-5 animate-spin text-green-500" /> جارٍ جلب البيانات...
              </div>
            ) : sortedList.length === 0 ? (
              <p className="py-10 text-center text-sm">لا توجد سجلات لهذه الفترة.</p>
            ) : (
              <>
                {activeTab === 'active' && (
                  <p className="text-xs opacity-75">نوع الجهاز حسب آخر دخول للمتفاعل خلال الفترة. تبقى خانة الهاتف فارغة للمتصفح.</p>
                )}
                <div className="max-h-[65dvh] overflow-auto rounded-xl border border-gray-400/20">
                  <table className="w-full min-w-[680px] text-right text-sm">
                    <thead className={cn("sticky top-0 text-xs", theme === 'light' ? 'bg-slate-100' : 'bg-slate-800')}>
                      <tr>
                        {['ت', 'اسم الموظف', ...(activeTab === 'active' ? ['وسيلة الدخول', 'نوع الهاتف'] : []), 'مكان العمل', 'آخر نشاط'].map(label => (
                          <th key={label} scope="col" className="whitespace-nowrap px-3 py-3">{label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {sortedList.map((item, index) => {
                        const visitor = 'last_login_at' in item ? item : null;
                        const timestamp = 'last_login_at' in item ? item.last_login_at : item.last_seen_at;
                        return (
                          <tr key={item.user_id} className="border-t border-gray-400/15 even:bg-gray-400/5 hover:bg-green-500/5 [&>td]:p-3">
                            <td className="tabular-nums opacity-65">{index + 1}</td>
                            <th scope="row" className="whitespace-nowrap p-3 font-bold">{getSmartTripleName(item.full_name)}</th>
                            {visitor && (
                              <>
                                <td><span className={cn("rounded-md px-2 py-1 text-xs font-bold", visitor.is_pwa ? "bg-green-500/10 text-green-600 dark:text-green-400" : "bg-gray-400/15")}>{visitor.is_pwa ? 'PWA' : 'متصفح'}</span></td>
                                <td className="whitespace-nowrap">{phoneLabel(visitor)}</td>
                              </>
                            )}
                            <td className="min-w-48 text-xs leading-6">{item.workplace || formatWorkplaceHierarchy(item.dept_text, item.section_text, item.unit_text, govNameAr)}</td>
                            <td className="whitespace-nowrap text-xs">{timestamp ? formatDateAr(timestamp) : 'لم يسجل دخولاً'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ))}
          </div>
    </section>
  );
};
