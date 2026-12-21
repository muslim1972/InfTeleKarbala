import { revokeTrustedMfaCookie } from '../utils/mfaTrustedSession';
import { PasswordGate } from '../components/auth/PasswordGate';
import { supabase } from '../lib/supabase';
import { clearOfflineProfileSnapshot } from '../utils/offlineReadCache';
import { useState, useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { useGovernorate } from "../context/GovernorateContext";
import { Loader2, LogIn, Eye, EyeOff, CheckCircle, AlertCircle, WifiOff, ShieldCheck } from "lucide-react";
import { useTheme } from "../context/ThemeContext";
import { ThemeToggleFloating } from "../components/ui/ThemeToggleFloating";
import { TraineeLoginPage } from "../features/training/components/TraineeLoginPage";
import { GraduationCap } from "lucide-react";
import { governorateName, DEFAULT_GOVERNORATE } from "../constants/governorates";
import { getOfflineProfileSnapshot } from "../utils/offlineReadCache";

export const Login = ({ onBack }: { onBack?: () => void } = {}) => {
  const { activeGovernorate, setActiveGovernorate } = useGovernorate();
  const currentGov = activeGovernorate || DEFAULT_GOVERNORATE;
  
  const getGovernorateTitle = () => {
    if (currentGov === 'itpc_hq') return 'مقر الشركة العامة للاتصالات والمعلوماتية';
    if (currentGov === 'karbala') return 'مديرية الاتصالات ومعلوماتية كربلاء المقدسة';
    if (currentGov === 'babil') return 'مديرية اتصالات ومعلوماتية بابل';
    if (currentGov) return `مديرية اتصالات ومعلوماتية ${governorateName(currentGov)}`;
    return 'مديرية الاتصالات ومعلوماتية كربلاء المقدسة';
  };

  const [showTraineeLogin, setShowTraineeLogin] = useState(false);
  const [changed,setChanged] = useState(() => sessionStorage.getItem("password_changed_notice")==="1");
  const [username, setUsername] = useState("");
  const [recovery, setRecovery] = useState<{user:string; code:string; gov:string} | null>(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [retryStatus, setRetryStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotUsername, setForgotUsername] = useState("");
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotResult, setForgotResult] = useState<{
    success: boolean;
    message?: string;
    error?: string;
  } | null>(null);

  const { login, completeMfaLogin, forgotPassword, isOfflineMode, enterOfflineReadMode } = useAuth();
  const [mfaChallenge, setMfaChallenge] = useState<{ factorId: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const { theme } = useTheme();
  const [offlineSnapName, setOfflineSnapName] = useState<string | null>(null);
  const [networkUnavailable, setNetworkUnavailable] = useState(false);

  useEffect(() => {
    void getOfflineProfileSnapshot().then((snap) => {
      if (snap?.user?.full_name) {
        setOfflineSnapName(snap.user.full_name);
      }
    });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setRetryStatus(null);
    setError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setNetworkUnavailable(true);
      setError("جهازك غير متصل بالإنترنت حالياً. يرجى تفعيل الواي فاي أو بيانات الهاتف ثم إعادة المحاولة. [NET-OFFLINE]");
      setLoading(false);
      return;
    }

    if (mfaChallenge) {
      if (mfaCode.trim().length < 6) {
        setError("يرجى إدخال رمز التحقق المكون من 6 أرقام");
        setLoading(false);
        return;
      }
      const mfaRes = await completeMfaLogin(mfaChallenge.factorId, mfaCode, password.trim());
      if (!mfaRes.success) {
        setError(mfaRes.error || "رمز التحقق غير صحيح");
      }
      setLoading(false);
      return;
    }

    setChanged(false); sessionStorage.removeItem("password_changed_notice");
    const code = password.trim().toUpperCase();
    if (/^R@7-[A-F0-9]{24}$/.test(code)) {
      const user = username.trim();
      setPassword('');
      setShowPassword(false);
      try {
        await supabase.auth.signOut({scope:'local'}).catch(()=>{});
        const { data, error } = await supabase.rpc('redeem_staff_code', {
          p_username:user, p_governorate:currentGov, p_code:code, p_new:null,
        });
        if (error) throw error;
        if (data === true) setRecovery({user, code, gov:currentGov});
        else setError('تحقق من المحافظة واسم المستخدم وكلمة المرور المؤقتة. تنتهي صلاحيته بعد 15 دقيقة من الإصدار.');
      } catch { setError('تعذّر التحقق من الكلمة المؤقتة. تحقق من الاتصال وأعد المحاولة.'); }
      finally { setLoading(false); }
      return;
    }
    const result = await login(username, password, (statusText) => setRetryStatus(statusText));
    setRetryStatus(null);

    if (result.mfaRequired && result.factorId) {
      setMfaChallenge({ factorId: result.factorId });
      setMfaCode("");
      setError(null);
      setLoading(false);
      return;
    }

    if (!result.success) {
      const errText = String(result.error || '');
      const isNetFail = errText.includes('[NET-') || errText.includes('[WAF-') || errText.includes('[API-') || errText.includes('[HTTP-502]') || errText.includes('[HTTP-503]') || errText.includes('[HTTP-504]') || errText.includes('[HTTP-499]') || errText.includes('الاتصال') || errText.includes('الشبكة');
      if (isNetFail) {
        setNetworkUnavailable(true);
        setError(errText || "تعذر الاتصال بالخادم حالياً.");
      } else {
        setError(errText || "اسم المستخدم أو كلمة المرور غير صحيحة");
      }
    }
    setLoading(false);
  };

  const [notifWarning, setNotifWarning] = useState<string | null>(null);

  const handleForgotPassword = async (e: React.FormEvent) => {
    e?.preventDefault();
    if (!forgotUsername.trim()) return;

    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'denied') {
        setNotifWarning("تنبيه: الإشعارات محظورة في متصفحك. يرجى تفعيلها من إعدادات المتصفح لضمان وصول التنبيهات.");
      }
    }

    setForgotLoading(true);
    setForgotResult(null);

    const result = await forgotPassword(forgotUsername, true, currentGov);
    setForgotResult(result);
    setForgotLoading(false);
  };


  if (recovery) return <PasswordGate recovery logout={async () => setRecovery(null)} change={async value => {
    try {
      const {data,error} = await supabase.rpc('redeem_staff_code', {
        p_username:recovery.user, p_governorate:recovery.gov, p_code:recovery.code, p_new:value.trim(),
      });
      if (error) throw error;
      if (data !== true) return {success:false,error:'انتهت المهلة أو لم تعد الكلمة المؤقتة صالحة. اختر كلمة جديدة تختلف عن المؤقتة.'};
      await clearOfflineProfileSnapshot();
      sessionStorage.removeItem('cached_app_user');
      localStorage.removeItem('cached_app_user');
      await revokeTrustedMfaCookie().catch(()=>{});
      await supabase.auth.signOut({scope:'local'}).catch(()=>{});
      setUsername(recovery.user);
      setRecovery(null);
      setLoading(true);
      try {
        const result = await login(recovery.user, value.trim());
        if (result.mfaRequired && result.factorId) {
          setPassword(value.trim());
          setMfaChallenge({ factorId: result.factorId });
          setMfaCode('');
          setError(null);
        } else if (!result.success) {
          setPassword('');
          setError('تم تغيير كلمة المرور. ' + (result.error || 'أعد تسجيل الدخول بكلمتك الجديدة.'));
        }
      } catch {
        setPassword('');
        setError('تم تغيير كلمة المرور. تعذر إكمال الدخول تلقائياً، أعد المحاولة بكلمتك الجديدة.');
      } finally { setLoading(false); }
      return {success:true};
    } catch { return {success:false,error:'تعذر تأكيد الحفظ. تحقق من اتصالك، ثم جرّب الدخول بالكلمة الجديدة قبل طلب رمز آخر.'}; }
  }}/>;

  if (showTraineeLogin) {
    return (
      <div className={`min-h-screen w-full relative ${theme === 'light' ? 'bg-slate-50' : 'bg-gray-900'}`}>
        <button 
          onClick={() => setShowTraineeLogin(false)}
          className="fixed top-4 left-4 z-[60] px-4 py-2 bg-slate-500/10 hover:bg-slate-500/20 text-slate-700 dark:text-slate-300 rounded-xl font-bold transition-all text-sm backdrop-blur-md shadow-sm"
        >
          العودة
        </button>
        <TraineeLoginPage />
      </div>
    );
  }

  return (
    <div className={`min-h-screen w-full flex items-start justify-center relative font-tajawal transition-colors duration-500 ${
      theme === 'light' ? 'bg-slate-50' : 'bg-gray-900'
    }`}>
      <ThemeToggleFloating />
      {/* Smart Background Layer - Fixed to stay during scroll */}
      <div
        className={`fixed inset-0 z-0 bg-cover bg-center transition-all duration-1000 ease-in-out scale-105 pointer-events-none ${
          theme === 'light' ? 'opacity-20' : 'opacity-100'
        }`}
        style={{ backgroundImage: `url('/sign-in.jpg')` }}
      >
        {/* Overlay for readability */}
        <div className={`absolute inset-0 backdrop-blur-[2px] transition-colors duration-700 ${
          theme === 'light' ? 'bg-white/60' : 'bg-black/40'
        }`}></div>

        {/* Gradient overlay */}
        <div className={`absolute inset-0 transition-colors duration-700 ${
          theme === 'light' 
            ? 'bg-gradient-to-t from-white/90 via-white/40 to-white/60' 
            : 'bg-gradient-to-t from-black/80 via-black/20 to-black/30'
        }`}></div>
      </div>

      {/* Main Content Container */}
      <div className="relative z-10 w-full max-w-md p-6 flex flex-col items-center pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(7.25rem+env(safe-area-inset-bottom,0px))] md:pb-[calc(8rem+env(safe-area-inset-bottom,0px))]">

          {/* Back to Governorate Selection Button */}
          {onBack && (
            <button
              type="button"
              onClick={() => {
                  setActiveGovernorate('');
                  sessionStorage.removeItem('selectedGovernorate');
                  localStorage.removeItem('last_active_governorate');
                  onBack();
              }}
              className={`self-start mb-6 flex items-center gap-2 transition-colors text-sm font-bold px-4 py-2.5 rounded-xl backdrop-blur-md border shadow-sm hover:shadow-md animate-in fade-in slide-in-from-right-4 duration-500 ${
                  theme === 'light'
                    ? 'bg-white/80 border-gray-200 text-slate-800 hover:bg-white hover:text-brand-green'
                    : 'bg-white/10 border-white/10 text-white/90 hover:bg-white/20 hover:text-white'
              }`}
            >
              <span className="text-lg leading-none mt-[-2px]">→</span>
              <span>تحديد المحافظة</span>
            </button>
          )}

        {/* Header / Logo Section */}
        <div className="text-center mb-4 space-y-2 animate-in fade-in slide-in-from-bottom-8 duration-700">
          <h1 className={`text-lg md:text-3xl font-bold font-tajawal drop-shadow-lg tracking-wide px-4 leading-relaxed transition-colors duration-500 ${
            theme === 'light' ? 'text-slate-900' : 'text-white'
          }`}>
            {getGovernorateTitle()}
          </h1>
          <div className="h-1.5 w-16 bg-brand-green mx-auto rounded-full shadow-lg" />
          <h2 className={`text-sm font-medium drop-shadow-md tracking-wider italic transition-colors duration-500 ${
            theme === 'light' ? 'text-slate-600' : 'text-white/80'
          }`}>
            نظام الادارة الموحد
          </h2>
        </div>

        {/* Login Form */}
        <form onSubmit={handleLogin} className={`w-full space-y-4 animate-in fade-in slide-in-from-bottom-12 duration-1000 delay-100 p-6 md:p-8 rounded-3xl border backdrop-blur-md transition-all duration-500 ${
          theme === 'light' 
            ? 'bg-white/80 border-gray-200 shadow-xl shadow-gray-200/50' 
            : 'bg-white/5 border-white/10 shadow-2xl ring-1 ring-white/5'
        }`}>
          {(/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) &&
            !(navigator as Navigator & { standalone?: boolean }).standalone && !window.matchMedia('(display-mode: standalone)').matches && (
            <p className="rounded-xl bg-sky-50 p-3 text-sm leading-6 text-sky-950">
              على آيفون، افتح الموقع في Safari ثم اختر «مشاركة» و«إضافة إلى الشاشة الرئيسية». افتح التطبيق من الأيقونة لتثبيت البصمة.
            </p>
          )}
          {changed && <div role="status" className="rounded-2xl p-4 bg-emerald-50 text-emerald-950 text-sm leading-6"><strong>تم تغيير كلمة المرور بنجاح</strong><p>تم إنهاء جلستك السابقة حفاظاً على أمان حسابك.</p><p>يرجى تسجيل الدخول مجدداً باستخدام كلمة المرور الجديدة التي أنشأتها الآن.</p></div>}
          {!mfaChallenge && (
            <>
              <div className="space-y-2">
                <label className={`block text-sm font-bold text-right px-1 drop-shadow-sm transition-colors ${
                  theme === 'light' ? 'text-slate-700' : 'text-white/90'
                }`}>اسم المستخدم</label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  className={`w-full border rounded-xl px-4 py-4 transition-all text-right backdrop-blur-sm shadow-inner text-lg ${
                    theme === 'light'
                      ? 'bg-white border-gray-200 text-slate-900 placeholder:text-slate-400 focus:border-brand-green'
                      : 'bg-black/40 border-white/10 text-white placeholder:text-white/30 focus:border-brand-green focus:bg-black/60'
                  }`}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div className="space-y-2 relative">
                <label className={`block text-sm font-bold text-right px-1 drop-shadow-sm transition-colors ${
                  theme === 'light' ? 'text-slate-700' : 'text-white/90'
                }`}>كلمة المرور</label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    maxLength={64}
                    autoComplete="current-password"
                    className={`w-full border rounded-xl pr-4 pl-12 py-3 transition-all font-mono tracking-[0.2em] text-center backdrop-blur-sm shadow-inner text-lg ${
                      theme === 'light'
                        ? 'bg-white border-gray-200 text-slate-900 placeholder:text-slate-400 focus:border-brand-green'
                        : 'bg-black/40 border-white/10 text-white placeholder:text-white/30 focus:border-brand-green focus:bg-black/60'
                    }`}
                    placeholder="••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className={`absolute left-4 top-1/2 -translate-y-1/2 transition-colors p-1 z-10 ${
                      theme === 'light' ? 'text-slate-400 hover:text-slate-600' : 'text-white/50 hover:text-white'
                    }`}
                    title={showPassword ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                <div className="text-right px-1 mt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setForgotUsername(username);
                      setForgotResult(null);
                      setShowForgotModal(true);
                    }}
                    className={`text-xs font-bold transition-colors underline underline-offset-4 ${
                      theme === 'light' ? 'text-slate-500 hover:text-brand-green decoration-slate-200' : 'text-white/60 hover:text-brand-green decoration-white/20'
                    }`}
                  >
                    نسيت كلمة المرور؟
                  </button>
                </div>
              </div>
            </>
          )}

          {mfaChallenge ? (
            <div className="space-y-4 py-2 animate-in fade-in duration-300">
              <div className="flex items-center justify-center gap-2 text-emerald-500 font-bold text-sm">
                <ShieldCheck className="w-5 h-5" />
                <span>المصادقة الثنائية مطلوبة</span>
              </div>
              <p className={`text-xs text-center ${theme === 'light' ? 'text-slate-600' : 'text-white/70'}`}>
                أدخل رمز التحقق المكون من 6 أرقام من تطبيق المصادقة:
              </p>
              <p className={`text-[11px] text-center leading-relaxed ${theme === 'light' ? 'text-slate-500' : 'text-white/50'}`}>
                تظهر هذه الخطوة للحسابات المربوطة مسبقاً عبر الإعدادات فقط؛ إذا فقدت تطبيق المصادقة راجع مدير النظام لإلغاء التحقق بخطوتين.
              </p>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                dir="ltr"
                autoFocus
                className={`w-full border rounded-xl py-3.5 px-4 text-center font-mono text-xl tracking-[0.4em] focus:outline-none focus:ring-1 transition-all ${
                  theme === 'light'
                    ? 'bg-slate-50 border-slate-200 text-slate-900 focus:border-brand-green focus:ring-brand-green'
                    : 'bg-black/30 border-white/15 text-white focus:border-brand-green focus:ring-brand-green'
                }`}
              />
              <button
                type="button"
                onClick={() => {
                  setMfaChallenge(null);
                  setMfaCode("");
                  setError(null);
                }}
                className={`w-full text-xs font-bold underline underline-offset-4 ${
                  theme === 'light' ? 'text-slate-500 hover:text-slate-800' : 'text-white/60 hover:text-white'
                }`}
              >
                العودة لتسجيل الدخول
              </button>
            </div>
          ) : null}

          {error && (
            <div className={`p-3 rounded-xl border text-sm text-center font-bold backdrop-blur-md animate-in zoom-in duration-300 ${
              theme === 'light' 
                ? 'bg-red-50 border-red-200 text-red-600' 
                : 'bg-red-500/20 border-red-500/30 text-red-100'
            }`}>
              {error}
            </div>
          )}

          <div className="pt-4 space-y-3">
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-gradient-to-r from-green-600 to-brand-green hover:from-brand-green hover:to-green-400 text-white font-bold py-4 px-6 rounded-xl flex items-center justify-center gap-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_0_20px_rgba(34,197,94,0.3)] hover:shadow-[0_0_30px_rgba(34,197,94,0.5)] active:scale-[0.98] border border-white/10"
            >
              {loading ? (
                <span className="flex items-center justify-center gap-2 text-sm">
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>{retryStatus || 'جارٍ تسجيل الدخول…'}</span>
                </span>
              ) : <>
                <span>تسجيل الدخول</span>
                <LogIn className="w-5 h-5" />
              </>}
            </button>

            {/* Offline Read-Only Entry */}
            {offlineSnapName && (isOfflineMode || networkUnavailable) && (
              <button
                type="button"
                onClick={() => void enterOfflineReadMode()}
                className="w-full bg-amber-500/90 hover:bg-amber-600 text-white font-bold py-3.5 px-6 rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg active:scale-[0.98] border border-amber-300/30"
              >
                <WifiOff className="w-5 h-5 shrink-0" />
                <span className="truncate">عرض بيانات {offlineSnapName} بدون اتصال (للقراءة فقط)</span>
              </button>
            )}

            {/* Trainee Login Button */}
            <button
              type="button"
              onClick={() => setShowTraineeLogin(true)}
              className="w-full bg-emerald-600/80 hover:bg-emerald-600 text-white font-bold py-4 px-6 rounded-xl flex items-center justify-center gap-2 transition-all shadow-[0_0_20px_rgba(16,185,129,0.3)] hover:shadow-[0_0_30px_rgba(16,185,129,0.5)] active:scale-[0.98] backdrop-blur-sm border border-white/10"
            >
              <span>دخول طلبة التدريب الصيفي</span>
              <GraduationCap className="w-5 h-5" />
            </button>
          </div>
        </form>
      </div>

      {/* Forgot Password Modal */}
      {showForgotModal && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 pb-28 md:pb-32 overflow-y-auto bg-black/80 backdrop-blur-md animate-in fade-in duration-300">
          <div className="bg-slate-900 border border-white/10 rounded-[2.5rem] p-8 w-full max-w-md shadow-2xl animate-in zoom-in-95 duration-300 text-right max-h-[calc(100vh-9rem)] overflow-y-auto">
            {!forgotResult ? (
              <>
                <h3 className="text-2xl font-bold text-white mb-4 font-tajawal">نسيت كلمة المرور؟</h3>
                <p className="text-white/60 text-sm mb-4 leading-relaxed">
                  أدخل اسم المستخدم الخاص بك لإرسال طلب استعادة كلمة المرور داخل محافظتك. بعد التحقق من هويتك، أدخل كلمة المرور المؤقتة في حقل كلمة المرور خلال 15 دقيقة من إصدارها.
                </p>
                {notifWarning && (
                  <div className="mb-4 p-3 bg-amber-500/20 border border-amber-500/30 rounded-xl text-amber-200 text-xs font-bold leading-relaxed flex items-center gap-2">
                    <AlertCircle className="w-5 h-5 flex-shrink-0 text-amber-400" />
                    <span>{notifWarning}</span>
                  </div>
                )}
                <form onSubmit={(e) => handleForgotPassword(e)} className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-white/90 text-xs font-bold px-1">اسم المستخدم</label>
                    <input
                      type="text"
                      required
                      autoFocus
                      className="w-full bg-white/5 border border-white/10 rounded-2xl px-4 py-4 text-white placeholder:text-white/20 focus:outline-none focus:border-brand-green focus:bg-white/10 transition-all text-right text-lg"
                      value={forgotUsername}
                      onChange={(e) => setForgotUsername(e.target.value)}
                      placeholder="أدخل اسم المستخدم"
                    />
                  </div>
                  <div className="flex gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={forgotLoading || !forgotUsername.trim()}
                      className="flex-1 bg-brand-green hover:bg-green-600 text-white font-bold py-4 rounded-2xl transition-all disabled:opacity-50 active:scale-[0.98] shadow-lg shadow-brand-green/20"
                    >
                      {forgotLoading ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : "إرسال الطلب"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowForgotModal(false)}
                      className="px-6 bg-white/5 hover:bg-white/10 text-white font-bold py-4 rounded-2xl transition-all active:scale-[0.98] border border-white/5"
                    >
                      إلغاء
                    </button>
                  </div>
                </form>
              </>
            ) : forgotResult?.success ? (
              <div className="space-y-6">
                <div className="w-16 h-16 bg-brand-green/20 rounded-full flex items-center justify-center mx-auto ring-4 ring-brand-green/10 mb-4">
                  <CheckCircle className="text-brand-green w-8 h-8" />
                </div>
                <div className="bg-white/5 rounded-3xl p-6 border border-white/10 space-y-4">
                   <p className="text-white/90 text-lg leading-relaxed text-center font-tajawal">
                    {forgotResult.message || 'إذا كان اسم المستخدم مسجلاً، فسيتم توجيه طلبك للتحقق من هويتك.'}
                  </p>
                  <p className="text-white/60 text-sm text-center">
                    راجع مسؤولك المباشر أو بديله. استلم الكلمة المؤقتة منه مباشرة وأدخلها في حقل كلمة المرور. إذا انتهت المهلة، أرسل طلباً جديداً.
                  </p>
                </div>
                <div className="flex gap-3 mt-4">
                  <button
                    onClick={() => { setShowForgotModal(false); setForgotResult(null); }}
                    className="w-full bg-brand-green hover:bg-green-600 text-white font-bold py-4 rounded-2xl transition-all active:scale-[0.98] shadow-lg shadow-brand-green/20"
                  >
                    حسناً، فهمت
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="w-20 h-20 bg-red-500/20 rounded-full flex items-center justify-center mx-auto ring-4 ring-red-500/10">
                  <AlertCircle className="text-red-500 w-10 h-10" />
                </div>
                <div className="text-center space-y-3">
                  <h3 className="text-2xl font-bold text-white font-tajawal">عذراً، تعذر التحقق</h3>
                  <div className="bg-white/5 rounded-[2rem] p-6 border border-white/10">
                    <p className="text-red-200 text-lg font-bold">
                      {forgotResult.message || 'تعذّر إرسال الطلب'}
                    </p>
                    <p className="text-white/40 text-sm mt-3">
                      يرجى المحاولة مجدداً.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setForgotResult(null)}
                  className="w-full bg-white hover:bg-gray-100 text-slate-900 font-extrabold py-4 rounded-2xl transition-all active:scale-[0.98] shadow-xl text-lg"
                >
                  حاول مرة أخرى
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
