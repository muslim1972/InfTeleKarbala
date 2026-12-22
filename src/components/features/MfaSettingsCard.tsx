import { useRef, useState, useEffect, useCallback } from 'react';
import { ShieldCheck, ShieldAlert, QrCode, Copy, Check, KeyRound, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { revokeTrustedMfaCookie } from '../../utils/mfaTrustedSession';
import { useTheme } from '../../context/ThemeContext';
import { toast } from 'react-hot-toast';

interface MfaSettingsCardProps {
    isPrivilegedAdmin?: boolean;
    onVerified?: () => Promise<void>;
}

/**
 * بطاقة إدارة المصادقة الثنائية (TOTP 2FA) — تدعم التفعيل والإلغاء المحمي برمز تحقق فعلي والمظهر النهاري/الليلي
 */
export const MfaSettingsCard = ({ isPrivilegedAdmin = false, onVerified }: MfaSettingsCardProps) => {
    const { theme } = useTheme();
    const isLight = theme === 'light';

    const [loading, setLoading] = useState(true);
    const [actionLoading, setActionLoading] = useState(false);
    const [verifiedFactorId, setVerifiedFactorId] = useState<string | null>(null);
    const [enrollData, setEnrollData] = useState<{
        factorId: string;
        qrCode: string;
        secret: string;
    } | null>(null);
    const [verifyCode, setVerifyCode] = useState('');
    const [copiedSecret, setCopiedSecret] = useState(false);

    // حالة تأكيد إلغاء المصادقة الثنائية مع التحقق المزدوج (Alert + 2FA Code)
    const [showDisableConfirm, setShowDisableConfirm] = useState(false);
    const [disableCode, setDisableCode] = useState('');

    const loadFactors = useCallback(async () => {
        setLoading(true);
        try {
            const { data, error } = await supabase.auth.mfa.listFactors();
            if (error) throw error;
            const verified = data?.totp?.find((f) => f.status === 'verified') || null;
            setVerifiedFactorId(verified?.id ?? null);
        } catch (err) {
            console.warn('MFA listFactors:', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadFactors();
    }, [loadFactors]);

    // D266. Keep role membership separate from the server's enrollment policy.
    // An existing verified factor always keeps its normal challenge and removal flow.
    const [enrollmentOptional, setEnrollmentOptional] = useState(false);
    useEffect(() => {
        setEnrollmentOptional(false);
        if (!isPrivilegedAdmin || onVerified || loading || verifiedFactorId) return;
        let active = true;
        void (async () => {
            try {
                const { data, error } = await supabase.rpc('my_enrollment_reason');
                if (active && !error && data === null) setEnrollmentOptional(true);
            } catch { /* Keep the conservative label if offline. */ }
        })();
        return () => { active = false; };
    }, [isPrivilegedAdmin, onVerified, loading, verifiedFactorId]);

    const starting = useRef(false);
    const handleStartEnroll = async () => {
        if (starting.current) return;
        starting.current = true;
        setActionLoading(true);
        try {
            const { data: existing, error: listError } = await supabase.auth.mfa.listFactors();
            if (listError || !existing) throw listError;
            const active = existing.all.find(f => f.factor_type === 'totp' && f.status === 'verified');
            if (active) {
                setVerifiedFactorId(active.id);
                toast.success('المصادقة الثنائية مفعّلة بالفعل');
                return;
            }
            const pending = existing.all.filter(f => f.factor_type === 'totp' &&
                f.status === 'unverified' && f.friendly_name === 'InfTeleKarbala Authenticator');
            if (pending.length && !window.confirm('لديك إعداد سابق غير مكتمل. هل تريد إلغاء الرمز السابق وإنشاء رمز جديد على جهازك؟')) return;
            for (const f of pending) {
                const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
                if (error) throw error;
            }
            const { data, error } = await supabase.auth.mfa.enroll({
                factorType: 'totp',
                friendlyName: 'InfTeleKarbala Authenticator',
            });
            if (error || !data?.totp) {
                throw error || new Error('تعذر إنشاء رمز المصادقة الثنائية');
            }
            setEnrollData({
                factorId: data.id,
                qrCode: data.totp.qr_code,
                secret: data.totp.secret,
            });
            setVerifyCode('');
        } catch (err: any) {
            toast.error(/friendly name|already exists/i.test(err?.message || '') ? 'يوجد إعداد آخر قيد التنفيذ. أغلق النوافذ الأخرى وأعد المحاولة.' : 'تعذّر بدء الإعداد. تحقّق من الاتصال وأعد المحاولة.');
        } finally {
            starting.current = false;
            setActionLoading(false);
        }
    };

    const handleVerifyEnroll = async () => {
        if (!enrollData || verifyCode.trim().length < 6) {
            toast.error('يرجى إدخال رمز مكون من 6 أرقام');
            return;
        }
        setActionLoading(true);
        try {
            const { data: chalData, error: chalErr } = await supabase.auth.mfa.challenge({
                factorId: enrollData.factorId,
            });
            if (chalErr || !chalData?.id) {
                throw chalErr || new Error('تعذر إنشاء تحدي التحقق');
            }
            const { error: verErr } = await supabase.auth.mfa.verify({
                factorId: enrollData.factorId,
                challengeId: chalData.id,
                code: verifyCode.trim(),
            });
            if (verErr) throw verErr;

            if (onVerified) { await onVerified(); return; }
            toast.success('تم تفعيل المصادقة الثنائية (2FA) بنجاح!');
            setEnrollData(null);
            setVerifyCode('');
            await loadFactors();
        } catch (err: any) {
            toast.error('تعذّر تأكيد التفعيل. تأكد من اتصالك ومن ضبط وقت الهاتف تلقائياً، ثم أدخل أحدث رمز من التطبيق.');
        } finally {
            setActionLoading(false);
        }
    };

    const handleConfirmDisableMfa = async () => {
        if (!verifiedFactorId || disableCode.trim().length < 6) {
            toast.error('يرجى إدخال رمز التحقق المكون من 6 أرقام لإتمام الإلغاء');
            return;
        }
        setActionLoading(true);
        try {
            // التحقق أولاً من رمز المصادقة الثنائية لرفع الجلسة إلى AAL2 وتأكيد هوية المالك
            const { error: verErr } = await supabase.auth.mfa.challengeAndVerify({
                factorId: verifiedFactorId,
                code: disableCode.trim(),
            });
            if (verErr) {
                throw new Error('رمز المصادقة الثنائية غير صحيح — لا يمكن إلغاء الحماية');
            }

            const { error } = await supabase.auth.mfa.unenroll({
                factorId: verifiedFactorId,
            });
            if (error) throw error;
            await revokeTrustedMfaCookie();

            toast.success('تم إلغاء المصادقة الثنائية بنجاح؛ عاد الدخول بكلمة المرور فقط');
            setVerifiedFactorId(null);
            setShowDisableConfirm(false);
            setDisableCode('');
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إلغاء المصادقة الثنائية');
        } finally {
            setActionLoading(false);
        }
    };

    const handleCopySecret = async () => {
        if (!enrollData?.secret) return;
        try {
            await navigator.clipboard.writeText(enrollData.secret);
            setCopiedSecret(true);
            toast.success('تم نسخ المفتاح السري');
            setTimeout(() => setCopiedSecret(false), 2000);
        } catch {
            toast.error('تعذر النسخ التلقائي');
        }
    };

    return (
        <div data-totp-enrolling={enrollData ? "true" : undefined} className={`rounded-3xl p-6 space-y-5 relative overflow-hidden border ${
            isLight
                ? 'bg-slate-50 border-slate-200'
                : 'bg-slate-900/50 border-white/10'
        }`}>
            <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3.5 min-w-0">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
                        verifiedFactorId
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-500'
                            : 'bg-amber-500/15 border-amber-500/30 text-amber-500'
                    }`}>
                        {verifiedFactorId ? <ShieldCheck className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
                    </div>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className={`text-base sm:text-lg font-bold ${isLight ? 'text-slate-900' : 'text-white'}`}>
                                المصادقة الثنائية (TOTP 2FA)
                            </h3>
                            <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold whitespace-nowrap shrink-0 ${
                                verifiedFactorId
                                    ? isLight
                                        ? 'bg-emerald-100 text-emerald-700 border border-emerald-300'
                                        : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                    : isLight
                                        ? 'bg-slate-200 text-slate-600 border border-slate-300'
                                        : 'bg-white/10 text-white/70 border border-white/10'
                            }`}>
                                {loading ? 'جاري الفحص...' : verifiedFactorId ? 'مفعّلة (AAL2)' : 'غير مفعّلة'}
                            </span>
                        </div>
                        <p className={`text-xs mt-1.5 leading-relaxed ${isLight ? 'text-slate-600' : 'text-white/60'}`}>
                            حماية إضافية عبر تطبيق Google / Microsoft Authenticator بدون الحاجة للبريد الإلكتروني.
                            {isPrivilegedAdmin && !enrollmentOptional && !verifiedFactorId && (
                                <span className={`block font-bold mt-1 ${isLight ? 'text-amber-700' : 'text-amber-300'}`}>
                                    مطلوبة لحماية الحسابات الإشرافية.
                                </span>
                            )}
                        </p>
                    </div>
                </div>
            </div>

            {!loading && !verifiedFactorId && !enrollData && (
                <button
                    type="button"
                    onClick={handleStartEnroll}
                    disabled={actionLoading}
                    className="w-full bg-gradient-to-r from-emerald-600 to-teal-500 hover:from-emerald-500 hover:to-teal-400 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all disabled:opacity-50 active:scale-[0.98]"
                >
                    {actionLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <QrCode className="w-5 h-5" />}
                    <span>تفعيل المصادقة الثنائية الآن</span>
                </button>
            )}

            {enrollData && (
                <div className={`border rounded-2xl p-5 space-y-4 ${
                    isLight ? 'bg-white border-slate-200' : 'bg-black/30 border-white/10'
                }`}>
                    <p className={`text-xs font-bold text-center ${isLight ? 'text-slate-700' : 'text-white/80'}`}>
                        1. افتح Google Authenticator واضغط (+). اختر «مسح رمز QR» إذا كانت هذه الشاشة على جهاز آخر، أو «إدخال مفتاح الإعداد» على الهاتف نفسه. الصق المفتاح أدناه واختر «استناداً إلى الوقت». لا تشارك الرمز أو المفتاح مع أحد.
                    </p>
                    <div className="flex justify-center">
                        <div className="bg-white p-3 rounded-2xl shadow-lg border border-slate-200">
                            <img src={enrollData.qrCode} alt="TOTP QR Code" className="w-40 h-40" />
                        </div>
                    </div>
                    <div className={`flex items-center gap-2 border rounded-xl px-3 py-2 ${
                        isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/40 border-white/10'
                    }`}>
                        <code className={`text-xs font-mono min-w-0 flex-1 break-all select-all text-center ${isLight ? 'text-emerald-700' : 'text-emerald-300'}`} dir="ltr">
                            {enrollData.secret}
                        </code>
                        <button
                            type="button"
                            onClick={handleCopySecret}
                            className={`p-1.5 rounded-lg transition-colors ${
                                isLight ? 'bg-slate-200 hover:bg-slate-300 text-slate-700' : 'bg-white/10 hover:bg-white/20 text-white'
                            }`}
                            title="نسخ المفتاح السري"
                        >
                            {copiedSecret ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
                        </button>
                    </div>

                    <div className="space-y-2">
                        <label className={`text-xs font-bold block text-center ${isLight ? 'text-slate-700' : 'text-white/70'}`}>
                            2. أدخل الرمز المكون من 6 أرقام من التطبيق للتأكيد:
                        </label>
                        <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={verifyCode}
                            onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, ''))}
                            placeholder="000000"
                            dir="ltr"
                            className={`w-full border rounded-xl py-3 px-4 font-mono text-lg tracking-[0.4em] text-center focus:outline-none focus:border-emerald-500 ${
                                isLight ? 'bg-slate-50 border-slate-300 text-slate-900' : 'bg-black/40 border-white/15 text-white'
                            }`}
                        />
                    </div>

                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={handleVerifyEnroll}
                            disabled={actionLoading || verifyCode.length < 6}
                            className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                        >
                            {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
                            <span>تأكيد وتفعيل</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setEnrollData(null)}
                            disabled={actionLoading}
                            className={`px-4 py-3 rounded-xl font-bold text-sm ${
                                isLight ? 'bg-slate-200 hover:bg-slate-300 text-slate-700' : 'bg-white/10 hover:bg-white/15 text-white/80'
                            }`}
                        >
                            إلغاء
                        </button>
                    </div>
                </div>
            )}

            {!loading && verifiedFactorId && !showDisableConfirm && (
                <button
                    type="button"
                    onClick={() => {
                        setDisableCode('');
                        setShowDisableConfirm(true);
                    }}
                    disabled={actionLoading}
                    className="w-full bg-gradient-to-r from-red-600 to-rose-500 hover:from-red-500 hover:to-rose-400 text-white font-bold py-3 rounded-xl flex items-center justify-center gap-2 transition-all text-sm shadow-lg shadow-red-500/20 disabled:opacity-50 active:scale-[0.98]"
                >
                    <Trash2 className="w-4 h-4" />
                    <span>إلغاء المصادقة الثنائية</span>
                </button>
            )}

            {!loading && verifiedFactorId && showDisableConfirm && (
                <div className={`border rounded-2xl p-4 space-y-3.5 animate-in fade-in duration-200 ${
                    isLight ? 'bg-red-50 border-red-200' : 'bg-red-950/30 border-red-500/30'
                }`}>
                    <div className="flex items-start gap-2.5">
                        <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${isLight ? 'text-red-600' : 'text-red-400'}`} />
                        <div className="text-xs leading-relaxed">
                            <p className={`font-bold ${isLight ? 'text-red-800' : 'text-red-200'}`}>
                                تنبيه أمني: أنت على وشك إلغاء المصادقة الثنائية (2FA)
                            </p>
                            <p className={`mt-1 ${isLight ? 'text-red-700' : 'text-red-300/80'}`}>
                                بعد الإلغاء، سيعود تسجيل الدخول باستخدام اسم المستخدم وكلمة المرور فقط دون رمز تطبيق المصادقة. للتأكد من هويتك، أدخل الرمز السداسي الحالي من تطبيق المصادقة:
                            </p>
                        </div>
                    </div>

                    <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={disableCode}
                        onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="000000"
                        dir="ltr"
                        className={`w-full border rounded-xl py-2.5 px-4 font-mono text-lg tracking-[0.4em] text-center focus:outline-none focus:border-red-500 ${
                            isLight ? 'bg-white border-red-300 text-slate-900' : 'bg-black/40 border-red-500/30 text-white'
                        }`}
                    />

                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={handleConfirmDisableMfa}
                            disabled={actionLoading || disableCode.length < 6}
                            className="flex-1 bg-red-600 hover:bg-red-500 text-white font-bold py-2.5 rounded-xl flex items-center justify-center gap-2 text-sm transition-all disabled:opacity-50"
                        >
                            {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                            <span>تأكيد الإلغاء والعودة لكلمة المرور</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setShowDisableConfirm(false);
                                setDisableCode('');
                            }}
                            disabled={actionLoading}
                            className={`px-4 py-2.5 rounded-xl font-bold text-sm ${
                                isLight ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100' : 'bg-white/10 hover:bg-white/15 text-white/80'
                            }`}
                        >
                            تراجع
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};
