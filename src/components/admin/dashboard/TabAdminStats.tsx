import { StatsStrip } from './StatsStrip';
import { useState, useEffect } from 'react';
import { 
    Users, 
    Loader2,
    AlertCircle,
    Printer,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { cn } from '../../../lib/utils';
import { GlassCard } from '../../ui/GlassCard';
import { ActiveVisitorsModal } from './ActiveVisitorsModal';
import { useGovernorate } from '../../../context/GovernorateContext';
import { baghdadDateStr } from '../../../lib/attendanceHelpers';

interface StatsData {
    gender_dist: Record<string, number>;
    birth_year_dist: Record<string, number>;
    appointment_year_dist: Record<string, number>;
    login_activity: { date: string; count: number; unique_users?: number }[];
    today_logins?: number;
    today_unique_visitors?: number;
    retired_count?: number;
}

export const TabAdminStats = ({ theme }: { theme: 'light' | 'dark' }) => {
    const { activeGovernorate } = useGovernorate();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [stats, setStats] = useState<StatsData | null>(null);
    const [showVisitorsModal, setShowVisitorsModal] = useState(false);
    const [printingUnspecified, setPrintingUnspecified] = useState(false);

    const currentGov = (activeGovernorate && activeGovernorate !== 'all')
        ? activeGovernorate
        : (sessionStorage.getItem('selectedGovernorate') || 'karbala');
    const govNameAr = currentGov === 'babil' ? 'بابل' : currentGov === 'najaf' ? 'النجف الأشرف' : 'كربلاء المقدسة';

    const fetchStats = async () => {
        try {
            setLoading(true);
            setError(null);
            
            const { data, error: rpcError } = await supabase.rpc('get_admin_stats_v1', {
                p_governorate: currentGov
            });

            if (rpcError) throw rpcError;
            setStats(data);
        } catch (err: any) {
            console.error('Stats fetch error:', err);
            setError(err.message || 'فشل تحميل البيانات الإحصائية');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchStats();
    }, [currentGov]);

    const handlePrintUnspecified = async () => {
        try {
            setPrintingUnspecified(true);
            const { data, error: rpcErr } = await supabase.rpc('get_unspecified_gender_profiles', {
                p_governorate: currentGov
            });

            if (rpcErr) throw rpcErr;

            const profilesList: any[] = data?.profiles || [];
            const rowsHtml = profilesList.map((p, idx) => {
                let lastLoginFormatted = '';
                if (p.last_login_at) {
                    const d = new Date(p.last_login_at);
                    const dStr = d.toLocaleDateString('ar-IQ', { year: 'numeric', month: 'numeric', day: 'numeric' });
                    const tStr = d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
                    lastLoginFormatted = `
                        <div style="font-weight: 700; font-family: monospace; font-size: 12px; color: #0f172a;">${dStr}</div>
                        <div style="font-size: 11px; color: #64748b; margin-top: 2px;">${tStr}</div>
                    `;
                }

                return `
                    <tr style="border-bottom: 1px solid #e2e8f0; font-size: 13px;">
                        <td style="padding: 10px 8px; text-align: center; color: #64748b; font-weight: bold;">${idx + 1}</td>
                        <td style="padding: 10px 8px; font-weight: 700; color: #1e293b;">${p.full_name}</td>
                        <td style="padding: 10px 8px; color: #334155;">${p.workplace || 'مديرية الاتصالات'}</td>
                        <td style="padding: 10px 8px; text-align: center;">
                            ${lastLoginFormatted || '<span style="color: #94a3b8; font-size: 12px;">—</span>'}
                        </td>
                        <td style="padding: 10px 8px; text-align: center; color: #64748b; border: 1px dashed #cbd5e1; width: 140px;">
                            <span style="font-size: 11px;">[ &nbsp; ] ذكر &nbsp;&nbsp; [ &nbsp; ] أنثى</span>
                        </td>
                    </tr>
                `;
            }).join('');

            const htmlContent = `
                <!DOCTYPE html>
                <html dir="rtl" lang="ar">
                <head>
                    <meta charset="utf-8" />
                    <title>قائمة الموظفين غير محددي الجنس - مديرية اتصالات ${govNameAr}</title>
                    <style>
                        @page { size: A4 portrait; margin: 15mm; }
                        body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; background: #fff; color: #0f172a; margin: 0; padding: 10px; direction: rtl; }
                        .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0284c7; padding-bottom: 12px; margin-bottom: 16px; }
                        .header-text h2 { margin: 0 0 4px 0; font-size: 16px; color: #0f172a; }
                        .header-text h3 { margin: 0; font-size: 14px; color: #0284c7; }
                        .doc-info { text-align: left; font-size: 12px; color: #64748b; }
                        .title-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; }
                        .title-box h1 { margin: 0; font-size: 15px; color: #1e293b; }
                        .badge { background: #fee2e2; color: #991b1b; padding: 4px 10px; border-radius: 6px; font-weight: 700; font-size: 13px; }
                        table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
                        th { background: #0f172a; color: #fff; padding: 9px 8px; font-size: 13px; font-weight: 700; text-align: right; }
                        th.center { text-align: center; }
                        .footer { margin-top: 30px; border-top: 1px dashed #cbd5e1; padding-top: 10px; font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; }
                    </style>
                </head>
                <body>
                    <div class="header">
                        <div class="header-text">
                            <h2>جمهورية العراق - وزارة الاتصالات</h2>
                            <h3>الشركة العامة للاتصالات والمعلوماتية - مديرية اتصالات ${govNameAr}</h3>
                        </div>
                        <div class="doc-info">
                            <div>شعبة الموارد البشرية</div>
                            <div>تاريخ الاستخراج: ${new Date().toLocaleDateString('ar-IQ')}</div>
                        </div>
                    </div>

                    <div class="title-box">
                        <div>
                            <h1>قائمة الموظفين غير محددي الجنس (للتدقيق واستكمال الأضابير)</h1>
                            <div style="font-size: 12px; color: #64748b; margin-top: 3px;">
                                يُرجى من لجان الموارد البشرية تدقيق القيود وتثبيت الجنس حسب الأضابير الشخصية
                            </div>
                        </div>
                        <div class="badge">
                            العدد الإجمالي: ${profilesList.length} موظفاً
                        </div>
                    </div>

                    <table>
                        <thead>
                            <tr>
                                <th style="width: 45px;" class="center">ت</th>
                                <th>اسم الموظف</th>
                                <th>مكان العمل</th>
                                <th style="width: 140px;" class="center">آخر دخول للتطبيق</th>
                                <th style="width: 140px;" class="center">تدقيق الموارد البشرية</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml}
                        </tbody>
                    </table>

                    <div class="footer">
                        <div>توقيع وتدقيق مسؤول الموارد البشرية: ..............................</div>
                        <div>نظام الإدارة الموحد</div>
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
        } catch (err: any) {
            console.error('Print unspecified error:', err);
            alert('فشل استخراج قائمة غير المحدد: ' + (err.message || 'خطأ غير معروف'));
        } finally {
            setPrintingUnspecified(false);
        }
    };

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center py-20 gap-4">
                <Loader2 className="w-10 h-10 animate-spin text-blue-500" />
                <p className={cn("text-sm", theme === 'light' ? "text-gray-500" : "text-white/40")}>جاري تحليل البيانات...</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="flex flex-col items-center justify-center py-20 gap-4 text-red-500">
                <AlertCircle className="w-12 h-12" />
                <p className="font-bold">{error}</p>
                <button 
                    onClick={fetchStats}
                    className="px-4 py-2 bg-red-500/10 hover:bg-red-500/20 rounded-xl transition-all"
                >
                    إعادة المحاولة
                </button>
            </div>
        );
    }

    const totalEmployees = stats?.gender_dist ? Object.values(stats.gender_dist).reduce((a, b) => a + b, 0) : 0;
    const maleCount = stats?.gender_dist?.['male'] || 0;
    const femaleCount = stats?.gender_dist?.['female'] || 0;
    const unspecifiedCount = stats?.gender_dist?.['unspecified'] || 0;
    const todayKey = baghdadDateStr();
    const todayLogins = typeof stats?.today_logins === 'number'
        ? stats.today_logins
        : (stats?.login_activity?.find(d => d.date === todayKey)?.count || 0);

    const malePct = totalEmployees > 0 ? (maleCount / totalEmployees) * 100 : 0;
    const femalePct = totalEmployees > 0 ? (femaleCount / totalEmployees) * 100 : 0;
    const unspecifiedPct = totalEmployees > 0 ? (unspecifiedCount / totalEmployees) * 100 : 0;

    const year = String(new Date().getFullYear());
    const summary = [
        ['الموظفون بالخدمة', totalEmployees],
        ['سجل المتقاعدين', stats?.retired_count ?? 0],
        ['مواليد هذا العام', stats?.birth_year_dist?.[year] ?? 0],
        ['التعيينات الجديدة', stats?.appointment_year_dist?.[year] ?? 0],
    ] as const;

    return (
        <div className="max-w-7xl mx-auto px-2 sm:px-4 pt-1 sm:pt-2 pb-6 space-y-3 animate-in fade-in duration-500">
            <StatsStrip
                key={currentGov}
                gov={currentGov}
                theme={theme}
                todayLogins={todayLogins}
                onActivity={() => setShowVisitorsModal(true)}
            >
            <div className="grid grid-cols-1 gap-4">
                {/* Gender Distribution Card */}
                <GlassCard className="p-3.5 sm:p-4">
                    <div className="flex items-center justify-between gap-1 sm:gap-4">
                        {/* اليمين: العنوان وتحته الإحصاءات الثلاثة عمودياً */}
                        <div className="flex-1 min-w-0 space-y-2.5">
                            <div className="flex items-center gap-2">
                                <Users className="w-4 h-4 text-blue-500 opacity-80 shrink-0" />
                                <h3 className={cn("font-bold text-sm sm:text-base", theme === 'light' ? "text-gray-900" : "text-white")}>
                                    توزيع النوع الاجتماعي
                                </h3>
                            </div>

                            <div className="grid w-fit gap-1.5 text-xs font-bold">
                                <div className="flex items-center gap-2">
                                    <span className="text-blue-600 dark:text-blue-400 bg-blue-500/10 border border-blue-500/20 flex-1 text-center px-1 sm:px-2.5 py-0.5 rounded-full whitespace-nowrap">
                                        ذكور {malePct.toFixed(0)}% = {maleCount}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => window.print()}
                                        title="طباعة"
                                        className="p-1 rounded-md text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-white/10 transition-colors"
                                    >
                                        <Printer className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-pink-600 dark:text-pink-400 bg-pink-500/10 border border-pink-500/20 flex-1 text-center px-1 sm:px-2.5 py-0.5 rounded-full whitespace-nowrap">
                                        إناث {femalePct.toFixed(0)}% = {femaleCount}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => window.print()}
                                        title="طباعة"
                                        className="p-1 rounded-md text-slate-500 hover:text-pink-600 hover:bg-pink-50 dark:hover:bg-white/10 transition-colors"
                                    >
                                        <Printer className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="text-gray-600 dark:text-gray-300 bg-gray-500/10 border border-gray-500/20 flex-1 text-center px-1 sm:px-2.5 py-0.5 rounded-full whitespace-nowrap">
                                        غير محدد {unspecifiedPct.toFixed(0)}% = {unspecifiedCount}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={handlePrintUnspecified}
                                        disabled={printingUnspecified}
                                        title="طباعة قائمة الموظفين غير محددي الجنس"
                                        className="p-1 rounded-md text-slate-500 hover:text-slate-800 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors disabled:opacity-50"
                                    >
                                        {printingUnspecified ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                                        ) : (
                                            <Printer className="w-3.5 h-3.5" />
                                        )}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div className="shrink-0">
                            <DonutChart
                                data={[
                                    { label: 'ذكور', value: maleCount, color: '#3B82F6', percentage: malePct },
                                    { label: 'إناث', value: femaleCount, color: '#EC4899', percentage: femalePct },
                                    { label: 'غير محدد', value: unspecifiedCount, color: '#94A3B8', percentage: unspecifiedPct }
                                ]}
                                total={totalEmployees}
                                theme={theme}
                            />
                        </div>
                    </div>
                </GlassCard>
            </div>

            <GlassCard className="px-3.5 sm:px-4">
                <dl className={cn("divide-y text-sm font-bold", theme === 'light'
                    ? "divide-slate-200 text-slate-900" : "divide-white/10 text-white")}>
                    {summary.map(([label, count]) => (
                        <div key={label} className="flex items-center justify-between py-2">
                            <dt>{label}</dt>
                            <dd className="font-black tabular-nums">{count}</dd>
                        </div>
                    ))}
                </dl>
            </GlassCard>

            </StatsStrip>

            {/* Active Visitors Modal */}
            <ActiveVisitorsModal
                isOpen={showVisitorsModal}
                onClose={() => setShowVisitorsModal(false)}
                theme={theme}
                governorate={currentGov}
            />
        </div>
    );
};

const DonutChart = ({ data, total, theme }: any) => {
    let currentAngle = 0;
    return (
        <div className="relative size-[clamp(80px,23vw,108px)]">
            <svg viewBox="0 0 36 36" className="w-full h-full transform -rotate-90">
                {data.map((item: any, i: number) => {
                    const percentage = total > 0 ? (item.value / total) * 100 : 0;
                    const strokeDasharray = `${percentage} ${100 - percentage}`;
                    const strokeDashoffset = -currentAngle;
                    currentAngle += percentage;
                    return (
                        <circle
                            key={i}
                            cx="18" cy="18" r="15.915"
                            fill="transparent"
                            stroke={item.color}
                            strokeWidth="4.2"
                            strokeDasharray={strokeDasharray}
                            strokeDashoffset={strokeDashoffset}
                            className="transition-all duration-1000 ease-out"
                        />
                    );
                })}
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className={cn("text-base font-black", theme === 'light' ? "text-gray-900" : "text-white")}>
                    {total}
                </span>
            </div>
        </div>
    );
};
