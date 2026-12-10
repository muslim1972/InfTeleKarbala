import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, ShieldAlert, QrCode, Copy, Check, KeyRound, Trash2, Loader2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { toast } from 'react-hot-toast';

interface MfaSettingsCardProps {
    isPrivilegedAdmin?: boolean;
}

/**
 * بطاقة إدارة المصادقة الثنائية (TOTP 2FA) — لا تعتمد على SMTP وتعمل عبر تطبيقات المصادقة
 */
export const MfaSettingsCard = ({ isPrivilegedAdmin = false }: MfaSettingsCardProps) => {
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

    const handleStartEnroll = async () => {
        setActionLoading(true);
        try {
            // تنظيف أي عامل غير موثق سابق قبل بدء تسجيل جديد
            const { data: existing } = await supabase.auth.mfa.listFactors();
            const unverified = existing?.totp?.filter((f) => f.status !== 'verified') || [];
            for (const f of unverified) {
                await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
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
            toast.error(err?.message || 'فشل بدء إعداد المصادقة الثنائية');
        } finally {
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

            toast.success('تم تفعيل المصادقة الثنائية (2FA) بنجاح!');
            setEnrollData(null);
            setVerifyCode('');
            await loadFactors();
        } catch (err: any) {
            toast.error(err?.message || 'الرمز غير صحيح، يرجى المحاولة مجدداً');
        } finally {
            setActionLoading(false);
        }
    };

    const handleDisableMfa = async () => {
        if (!verifiedFactorId) return;
        setActionLoading(true);
        try {
            const { error } = await supabase.auth.mfa.unenroll({
                factorId: verifiedFactorId,
            });
            if (error) throw error;
            toast.success('تم إلغاء تفعيل المصادقة الثنائية');
            setVerifiedFactorId(null);
        } catch (err: any) {
            toast.error(err?.message || 'تعذر إلغاء المصادقة الثنائية (يتطلب جلسة AAL2 حديثة)');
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
        <div className="bg-slate-900/50 border border-white/10 rounded-3xl p-6 space-y-5 relative overflow-hidden">
            <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                    <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
                        verifiedFactorId
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                    }`}>
                        {verifiedFactorId ? <ShieldCheck className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
                    </div>
                    <div>
                        <h3 className="text-lg font-bold text-white flex items-center gap-2">
                            المصادقة الثنائية (TOTP 2FA)
                            <span className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold ${
                                verifiedFactorId
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                    : 'bg-white/10 text-white/60 border border-white/10'
                            }`}>
                                {loading ? 'جاري الفحص...' : verifiedFactorId ? 'مفعّلة (AAL2)' : 'غير مفعّلة'}
                            </span>
                        </h3>
                        <p className="text-xs text-white/60 mt-1 leading-relaxed">
                            حماية إضافية عبر تطبيق Google / Microsoft Authenticator بدون الحاجة للبريد الإلكتروني.
                            {isPrivilegedAdmin && !verifiedFactorId && (
                                <span className="block text-amber-300 font-bold mt-1">
                                    موصى بها بشدة لحسابات الإدارة العليا لحماية الصلاحيات الحساسة.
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
                <div className="bg-black/30 border border-white/10 rounded-2xl p-5 space-y-4">
                    <p className="text-xs text-white/80 font-bold text-center">
                        1. امسح رمز QR بتطبيق المصادقة أو انسخ المفتاح السري يدوياً:
                    </p>
                    <div className="flex justify-center">
                        <div className="bg-white p-3 rounded-2xl shadow-lg">
                            <img src={enrollData.qrCode} alt="TOTP QR Code" className="w-40 h-40" />
                        </div>
                    </div>
                    <div className="flex items-center gap-2 bg-black/40 border border-white/10 rounded-xl px-3 py-2">
                        <code className="text-xs text-emerald-300 font-mono flex-1 truncate text-center" dir="ltr">
                            {enrollData.secret}
                        </code>
                        <button
                            type="button"
                            onClick={handleCopySecret}
                            className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                            title="نسخ المفتاح السري"
                        >
                            {copiedSecret ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                        </button>
                    </div>

                    <div className="space-y-2">
                        <label className="text-xs font-bold text-white/70 block text-center">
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
                            className="w-full bg-black/40 border border-white/15 rounded-xl py-3 px-4 text-white font-mono text-lg tracking-[0.4em] text-center focus:outline-none focus:border-emerald-500"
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
                            className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white/80 font-bold text-sm"
                        >
                            إلغاء
                        </button>
                    </div>
                </div>
            )}

            {!loading && verifiedFactorId && (
                <button
                    type="button"
                    onClick={handleDisableMfa}
                    disabled={actionLoading}
                    className="w-full bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 font-bold py-2.5 rounded-xl flex items-center justify-center gap-2 transition-all text-sm disabled:opacity-50"
                >
                    {actionLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    <span>إلغاء تفعيل المصادقة الثنائية</span>
                </button>
            )}
        </div>
    );
};
