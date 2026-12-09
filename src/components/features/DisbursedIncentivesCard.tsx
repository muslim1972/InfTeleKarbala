import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { cacheManager } from '../../cache/CacheManager';
import { useTheme } from '../../context/ThemeContext';
import { Coins, Loader2, Sparkles } from 'lucide-react';
import { cn } from '../../lib/utils';

interface PayoutRow {
    id: string;
    year: number;
    month: number;
    month_label: string;
    amount: number;
    total_points?: number | null;
}

interface DisbursedIncentivesCardProps {
    userId?: string;
    jobNumber?: string;
    employeeName?: string;
}

export const DisbursedIncentivesCard = ({ userId, jobNumber, employeeName }: DisbursedIncentivesCardProps) => {
    const { theme } = useTheme();
    const [payouts, setPayouts] = useState<PayoutRow[]>([]);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!userId && !jobNumber) {
            setPayouts([]);
            return;
        }

        let isMounted = true;
        const cacheKey = `incentives_payouts_${userId || jobNumber?.trim()}`;
        const fetchPayouts = async () => {
            setLoading(true);
            try {
                if (typeof navigator !== 'undefined' && !navigator.onLine) {
                    const cached = await cacheManager.get<PayoutRow[]>(cacheKey);
                    if (cached && isMounted) setPayouts(cached);
                    return;
                }

                let query = supabase
                    .from('official_incentive_payouts')
                    .select('id, year, month, month_label, amount, total_points')
                    .eq('year', 2026)
                    .order('month', { ascending: true });

                if (userId) {
                    query = query.eq('user_id', userId);
                } else if (jobNumber) {
                    query = query.eq('job_number', jobNumber.trim());
                }

                const { data, error } = await query;
                if (!error && data && isMounted) {
                    setPayouts(data);
                    await cacheManager.set(cacheKey, data);
                } else if (error) {
                    const cached = await cacheManager.get<PayoutRow[]>(cacheKey);
                    if (cached && isMounted) setPayouts(cached);
                }
            } catch {
                const cached = await cacheManager.get<PayoutRow[]>(cacheKey);
                if (cached && isMounted) setPayouts(cached);
            } finally {
                if (isMounted) setLoading(false);
            }
        };

        fetchPayouts();
        return () => { isMounted = false; };
    }, [userId, jobNumber]);

    if (loading) {
        return (
            <div className={cn(
                "rounded-2xl border p-4 mb-4 flex items-center justify-center gap-2 text-xs",
                theme === 'light' ? "bg-white border-emerald-200 text-emerald-700" : "bg-slate-900/60 border-emerald-500/20 text-emerald-300"
            )}>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>جاري جلب كشف الحوافز المصروفة...</span>
            </div>
        );
    }

    if (payouts.length === 0) {
        return null;
    }

    const totalAmount = payouts.reduce((sum, row) => sum + Number(row.amount || 0), 0);

    const formatNumber = (val: number) => {
        return Math.round(Number(val || 0)).toLocaleString('en-US');
    };

    return (
        <div className={cn(
            "rounded-2xl border p-3.5 sm:p-5 mb-4 relative overflow-hidden shadow-md transition-all",
            theme === 'light'
                ? "bg-gradient-to-br from-emerald-50/90 via-white to-teal-50/70 border-emerald-200/90 shadow-emerald-100/60"
                : "bg-gradient-to-br from-emerald-950/40 via-slate-900/90 to-teal-950/30 border-emerald-500/20 shadow-black/40"
        )}>
            {/* الرأس */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 mb-3 border-b border-emerald-500/15">
                <div className="flex items-center gap-2.5">
                    <div className={cn(
                        "w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-sm",
                        theme === 'light'
                            ? "bg-gradient-to-tr from-emerald-600 to-teal-500 text-white"
                            : "bg-gradient-to-tr from-emerald-500 to-teal-400 text-white"
                    )}>
                        <Coins className="w-4 h-4" />
                    </div>
                    <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                            <h3 className={cn("text-sm sm:text-base font-black", theme === 'light' ? "text-emerald-950" : "text-white")}>
                                الحوافز المعتمدة للصرف (2026)
                            </h3>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                <Sparkles className="w-2.5 h-2.5" />
                                5 أشهر
                            </span>
                        </div>
                        {employeeName && (
                            <p className={cn("text-[11px] mt-0.5", theme === 'light' ? "text-emerald-800/70" : "text-emerald-300/70")}>
                                {employeeName} {jobNumber ? `• الرقم الوظيفي: ${jobNumber}` : ''}
                            </p>
                        )}
                    </div>
                </div>

                {/* المجموع الكلي للأشهر الخمسة */}
                <div className={cn(
                    "px-3 py-1.5 rounded-xl border flex items-center justify-between sm:justify-end gap-2 self-stretch sm:self-auto",
                    theme === 'light'
                        ? "bg-emerald-600 text-white border-emerald-700 shadow-sm"
                        : "bg-emerald-500/20 text-emerald-200 border-emerald-500/30"
                )}>
                    <span className="text-[11px] font-semibold opacity-90">المجموع الكلي:</span>
                    <span className="text-sm sm:text-base font-black tracking-tight tabular-nums" dir="ltr">
                        {formatNumber(totalAmount)} <span className="text-[10px] font-bold">د.ع</span>
                    </span>
                </div>
            </div>

            {/* شبكة الأشهر الخمسة */}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 sm:gap-2.5">
                {payouts.map((item) => {
                    const isZero = Number(item.amount) <= 0;
                    const pointsNum = item.total_points != null ? Number(item.total_points) : null;
                    const pointsStr = pointsNum != null
                        ? (pointsNum % 1 === 0 ? pointsNum.toString() : pointsNum.toFixed(2))
                        : null;

                    return (
                        <div
                            key={item.id}
                            className={cn(
                                "rounded-xl p-2.5 sm:p-3 border flex flex-col justify-between transition-all gap-1.5",
                                isZero
                                    ? theme === 'light'
                                        ? "bg-slate-50/80 border-slate-200/70 text-slate-500"
                                        : "bg-slate-800/40 border-slate-700/50 text-slate-400"
                                    : theme === 'light'
                                        ? "bg-white border-emerald-200/70 shadow-sm hover:border-emerald-400"
                                        : "bg-slate-800/70 border-emerald-500/20 hover:border-emerald-500/40"
                            )}
                        >
                            {/* السطر الأول: اسم الشهر على اليمين والمبلغ فقط على اليسار بدون أيقونة التقويم */}
                            <div className="flex items-center justify-between gap-1">
                                <span className={cn(
                                    "text-xs sm:text-sm font-bold truncate",
                                    isZero
                                        ? "text-slate-400"
                                        : theme === 'light' ? "text-emerald-900" : "text-emerald-200"
                                )}>
                                    شهر {item.month_label}
                                </span>
                                <span
                                    className={cn(
                                        "text-xs sm:text-sm font-black tabular-nums tracking-tight",
                                        isZero
                                            ? "text-slate-400 dark:text-slate-500"
                                            : theme === 'light' ? "text-slate-900" : "text-white"
                                    )}
                                    dir="ltr"
                                >
                                    {formatNumber(item.amount)}
                                </span>
                            </div>

                            {/* السطر الثاني: عدد النقاط */}
                            <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-emerald-500/10 dark:border-slate-700/50">
                                <span className={cn(
                                    "font-bold",
                                    isZero
                                        ? "text-slate-400 dark:text-slate-500"
                                        : theme === 'light' ? "text-emerald-700" : "text-emerald-300"
                                )}>
                                    {pointsStr != null ? `عدد النقاط = ${pointsStr} نقطة` : 'عدد النقاط = --'}
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
