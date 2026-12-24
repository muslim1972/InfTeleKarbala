import React, { useState } from 'react';
import { Smartphone, Download, ShieldAlert, Zap, Copy, Check } from 'lucide-react';
import { cn } from '../../lib/utils';
import { toast } from 'react-hot-toast';

interface AndroidPackageCardProps {
    theme: 'light' | 'dark';
    currentUser: any;
}

export const AndroidPackageCard: React.FC<AndroidPackageCardProps> = ({ theme, currentUser }) => {
    const [copied, setCopied] = useState(false);

    // التحقق الحصري من هوية المهندس مسلم عقيل أو المشرف العام
    const isAuthorized = Boolean(
        currentUser?.full_name?.includes('مسلم عقيل') ||
        currentUser?.full_name?.includes('مسلم قيل') ||
        currentUser?.username === 'test2' ||
        currentUser?.admin_role === 'general' || currentUser?.admin_role === 'director'
    );

    if (!isAuthorized) {
        return null;
    }

    const apkUrl = `${window.location.origin}/downloads/khr-itpc.apk`;

    const handleCopyLink = () => {
        navigator.clipboard.writeText(apkUrl).then(() => {
            setCopied(true);
            toast.success('تم نسخ رابط تحميل حزمة APK بنجاح');
        }).catch(() => {
            toast.error('تعذر نسخ الرابط');
        });
    };

    return (
        <div className={cn(
            "rounded-2xl border p-5 sm:p-6 transition-all duration-300 relative overflow-hidden shadow-lg",
            theme === 'light'
                ? "bg-gradient-to-br from-indigo-50/90 via-sky-50/70 to-emerald-50/60 border-indigo-200/80 shadow-indigo-100/50"
                : "bg-gradient-to-br from-indigo-950/40 via-sky-950/30 to-slate-900 border-indigo-500/20 shadow-black/40"
        )}>
            {/* الخلفية التجميلية والعلامة المائية */}
            <div className="absolute -left-10 -bottom-10 opacity-5 pointer-events-none">
                <Smartphone className="w-56 h-56 text-indigo-500" />
            </div>

            {/* الرأس والوسوم */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-5 border-b pb-4 border-indigo-200/50 dark:border-indigo-800/30">
                <div className="flex items-center gap-3">
                    <div className={cn(
                        "w-12 h-12 rounded-2xl flex items-center justify-center shadow-md",
                        theme === 'light'
                            ? "bg-gradient-to-tr from-indigo-600 to-sky-500 text-white shadow-indigo-200"
                            : "bg-gradient-to-tr from-indigo-500 to-sky-400 text-white shadow-indigo-950/60"
                    )}>
                        <Smartphone className="w-6 h-6" />
                    </div>
                    <div>
                        <div className="flex items-center gap-2 flex-wrap">
                            <h3 className={cn("text-lg font-black tracking-tight", theme === 'light' ? "text-indigo-950" : "text-white")}>
                                تطبيق أندرويد المستقل (APK Native)
                            </h3>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                                <Zap className="w-3 h-3 ml-1" />
                                إيقاظ الشاشة والرنين
                            </span>
                        </div>
                        <p className={cn("text-xs mt-0.5", theme === 'light' ? "text-indigo-900/70" : "text-indigo-300/70")}>
                            صلاحية حصرية خاصة بالمهندس مسلم عقيل لاختبار إيقاظ الهاتف والمكالمات
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-center">
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                        v1.0.0 Debug
                    </span>
                </div>
            </div>

            {/* أزرار التحميل المباشر والمشاركة */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
                <a
                    href="/downloads/khr-itpc.apk"
                    download="khr-itpc.apk"
                    className={cn(
                        "flex items-center justify-center gap-2.5 px-5 py-3.5 rounded-xl font-bold text-sm shadow-md transition-all active:scale-[0.98]",
                        "bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-600/20"
                    )}
                >
                    <Download className="w-5 h-5 animate-bounce" />
                    <span>تنزيل ملف التطبيق (APK) المباشر</span>
                </a>

                <button
                    type="button"
                    onClick={handleCopyLink}
                    className={cn(
                        "flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-semibold text-xs border transition-colors",
                        theme === 'light'
                            ? "bg-white/80 hover:bg-white text-indigo-900 border-indigo-200 shadow-sm"
                            : "bg-slate-800/60 hover:bg-slate-800 text-indigo-200 border-indigo-800/40"
                    )}
                >
                    {copied ? (
                        <>
                            <Check className="w-4 h-4 text-emerald-500" />
                            <span className="text-emerald-600 dark:text-emerald-400 font-bold">تم نسخ رابط التحميل!</span>
                        </>
                    ) : (
                        <>
                            <Copy className="w-4 h-4" />
                            <span>نسخ رابط التحميل لمشاركته مع معاون المدير (بشير)</span>
                        </>
                    )}
                </button>
            </div>

            {/* تعليمات وتوجيهات إيقاظ الهاتف (الخطوات الثلاث الحاسمة) */}
            <div className={cn(
                "rounded-xl p-4 border text-xs space-y-3",
                theme === 'light' ? "bg-white/60 border-indigo-100" : "bg-slate-900/60 border-slate-800"
            )}>
                <div className="flex items-center gap-2 font-bold text-amber-700 dark:text-amber-400">
                    <ShieldAlert className="w-4 h-4" />
                    <span>تنبيه هندسي حاسم لضمان إيقاظ الشاشة أثناء قفل الهاتف (Android Settings):</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                    <div className="p-2.5 rounded-lg bg-sky-500/5 border border-sky-500/10 space-y-1">
                        <div className="font-bold flex items-center gap-1.5 text-sky-700 dark:text-sky-300">
                            <span className="w-4 h-4 rounded-full bg-sky-500 text-white flex items-center justify-center text-[10px]">1</span>
                            <span>الظهور فوق التطبيقات</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                            من إعدادات الهاتف ← التطبيقات ← InfTeleKarbala ← الأذونات المتقدمة ← تفعيل <b>"الظهور فوق التطبيقات الأخرى"</b>.
                        </p>
                    </div>

                    <div className="p-2.5 rounded-lg bg-emerald-500/5 border border-emerald-500/10 space-y-1">
                        <div className="font-bold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                            <span className="w-4 h-4 rounded-full bg-emerald-500 text-white flex items-center justify-center text-[10px]">2</span>
                            <span>استثناء تحسين البطارية</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                            من إعدادات البطارية للتطبيق ← اختيار <b>"غير مقيّد" (Unrestricted)</b> لمنع نظام أندرويد من قتل خدمة الاستيقاظ أثناء النوم.
                        </p>
                    </div>

                    <div className="p-2.5 rounded-lg bg-purple-500/5 border border-purple-500/10 space-y-1">
                        <div className="font-bold flex items-center gap-1.5 text-purple-700 dark:text-purple-300">
                            <span className="w-4 h-4 rounded-full bg-purple-500 text-white flex items-center justify-center text-[10px]">3</span>
                            <span>التشغيل التلقائي وقفل الشاشة</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                            (لهواتف شاومي وسامسونج) تفعيل <b>Auto-start</b> والسماح بالإشعارات العائمة والإشعارات على شاشة القفل.
                        </p>
                    </div>
                </div>


            </div>
        </div>
    );
};
