import { useSessionLifetime } from '../components/auth/useSessionLifetime';
import {
  classifyAuthError,
  formatDiagnosticError,
  refineNetworkClassification,
  runWithTransientRetry,
} from '../utils/networkErrorClassifier';
import { lazy, Suspense } from 'react';
import { enrollmentDeadline, isSupervisor } from '../components/auth/supervision';
import { PasswordGate } from "../components/auth/PasswordGate";

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";
import { toast } from 'react-hot-toast';
import { initOneSignal, logoutOneSignal } from "../services/notifications";
import { geolocationManager } from "../utils/GeolocationManager";
import { setGisStorageOwner } from "../features/fiber-simulator/gis/gis-maps.store";
import { resetFiberSimSession } from "../features/fiber-simulator/session-reset";
import { getOfflineProfileSnapshot, clearOfflineProfileSnapshot } from "../utils/offlineReadCache";
import { cacheManager } from "../cache/CacheManager";
import { validateStrongPassword } from "../utils/passwordPolicy";
import { installTrustedSession, issueTrustedMfaCookie, refreshTrustedMfaCookie, revokeTrustedMfaCookie } from "../utils/mfaTrustedSession";

const SupervisorMfaNotice = lazy(() => import('../components/auth/SupervisorMfaNotice')
  .then(m => ({ default: m.SupervisorMfaNotice })));

// Safari versions with AbortController but no AbortSignal.timeout. Also covers
// the session lifetime and trusted MFA helpers before the provider mounts.
if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function' &&
    typeof AbortController !== 'undefined') {
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true, writable: true,
    value(ms: number) {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms);
      return controller.signal;
    },
  });
}

export interface AppUser {
  id: string;
  username: string;
  full_name: string;
  job_number?: string;
  role: string;
  admin_role?: string; // developer, media, etc.
  governorate?: string;
  avatar_url?: string | null;
  department_id?: string | null;
  can_view_requests?: boolean;
  specialization?: string;
  graduation_year?: string;
  appointment_date?: string;
  work_nature?: string;
  dept_text?: string;
  section_text?: string;
  unit_text?: string;
  has_capacities_access?: boolean;
  has_attendance_access?: boolean;
  has_kiosk_access?: boolean;
  can_access_promotion?: boolean;
  is_promotion_lecturer?: boolean;
  is_training_supervisor?: boolean;
  email?: string | null;
  face_descriptor?: number[] | null;
  mother_name?: string;
  gender?: string;
  birth_date?: string;
  general_specialization?: string;
  position_title?: string;
  phone_number?: string;
  reinstatement_date?: string;
  leave_date?: string;
  reinstatement_type?: string;
  is_retired?: boolean;
  retirement_date?: string;
  retirement_note?: string;
  administrative_status?: import('../utils/employeeStatusHelpers').AdministrativeStatusType | null;
  admin_status_entity?: string | null;
  admin_status_order_number?: string | null;
  admin_status_order_date?: string | null;
  admin_status_detachment_date?: string | null;
  work_schedule_id?: string | null;
}

interface AuthContextType {
  user: AppUser | null;
  loading: boolean;
  isOfflineMode: boolean;
  offlineCachedAt: number | null;
  enterOfflineReadMode: () => Promise<boolean>;
  login: (username: string, password: string, onStatus?: (status: string) => void) => Promise<{ success: boolean; error?: string; mfaRequired?: boolean; factorId?: string }>;
  completeMfaLogin: (factorId: string, code: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<AppUser>) => Promise<{ success: boolean; error?: string }>;
  changePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  uploadAvatar: (file: File) => Promise<{ success: boolean; url?: string; error?: string }>;
  forgotPassword: (username: string, confirm?: boolean, governorate?: string) => Promise<{ success: boolean; message?: string; error?: string }>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isOfflineMode: false,
  offlineCachedAt: null,
  enterOfflineReadMode: async () => false,
  login: async () => ({ success: false }),
  completeMfaLogin: async () => ({ success: false }),
  logout: async () => { },
  updateProfile: async () => ({ success: false }),
  changePassword: async () => ({ success: false }),
  uploadAvatar: async () => ({ success: false }),
  forgotPassword: async () => ({ success: false }),
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  // Never restore a profile from sessionStorage before the server gate.
  const [user, setUser] = useState<AppUser | null>(null);
  const [loading, setLoading] = useState(true);
  // إطار السبلاش الأول في index.html يبقى حتى تُرسم الشاشة الأولى في اللحظة نفسها
  useLayoutEffect(() => { if (!loading) delete document.documentElement.dataset.boot; }, [loading]);

  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const cachedOnly = useRef(false);
  const [cachedUntil, setCachedUntil] = useState(0);
  useEffect(() => {
    if (!cachedUntil || !user || !cachedOnly.current) return;
    const expire = () => {
      if (cachedOnly.current && Date.now() >= cachedUntil) setUser(null);
    };
    const timer = window.setTimeout(expire, Math.max(0, cachedUntil - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [cachedUntil, user?.id]);
  const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<'warn' | 'enroll' | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [mustChangeWeakPassword, setMustChangeWeakPassword] = useState<boolean>(false);

  async function checkPassword(current?: string) {
    const { data, error, status } = await supabase.rpc('password_gate', current === undefined ? {} : { p_current: current })
      .abortSignal(AbortSignal.timeout(12000));
    // Never grant access or revoke a valid cookie just because the gateway timed out.
    if (error && (!status || status === 429 || status >= 500)) {
      setUser(null);
      return false;
    }
    if (!error && data === 'restart') {
      await finishEnrollment();
      return false;
    }
    if (!error && (data === 'ok' || data === 'warn')) {
      if (current !== undefined) setNotice(data === 'warn' ? 'warn' : null);
      setMustChangeWeakPassword(false);
      return true;
    }
    sessionStorage.removeItem('cached_app_user');
    setUser(null);
    await clearOfflineProfileSnapshot().catch(() => {});
    if (!error && data === 'enroll') {
      setMustChangeWeakPassword(false);
      setNotice('enroll');
      return false;
    }
    if (!error && data === 'change') {
      setMustChangeWeakPassword(true);
      return false;
    }
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    return false;
  }

  // Helper to log visit
  const logVisit = async (userData: AppUser) => {
    if (sessionStorage.getItem('session_logged')) return;
    try {
      const isStandalone = typeof window !== 'undefined' && (
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true ||
        document.referrer.includes('android-app://')
      );

      await supabase.from('login_logs').insert({
        user_id: userData.id,
        full_name: userData.full_name,
        role: userData.role,
        user_agent: navigator.userAgent,
        is_pwa: !!isStandalone
      });
      sessionStorage.setItem('session_logged', 'true');
    } catch (e) {
      console.error("Failed to log visit", e);
    }
  };

  // Check current session on mount
  useEffect(() => {
    let isMounted = true;

    const initAuth = async () => {
      try {
        sessionStorage.removeItem('visitor_user');
        sessionStorage.removeItem('cached_app_user');
        localStorage.removeItem('cached_app_user');
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const snap = await getOfflineProfileSnapshot();
          if (snap && isMounted) {
            cachedOnly.current = true; setCachedUntil(snap.trustedUntil); setUser(snap.user);
            setGisStorageOwner(snap.user.id);
            setIsOfflineMode(true);
            setOfflineCachedAt(snap.cachedAt);
            setLoading(false);
            return;
          }
        }

        // 2. Check Supabase Session مع مهلة زمنية سريعة (2.5 ثانية كحد أقصى) لتفادي تعليق الـ Refresh Token
        const sessionPromise = supabase.auth.getSession();
        const timeoutPromise = new Promise<{ data: { session: null }; error: any }>((resolve) =>
          setTimeout(() => resolve({ data: { session: null }, error: { message: 'auth_timeout' } }), 2500)
        );

        const { data, error: sessionError } = await Promise.race([sessionPromise, timeoutPromise]);

        if (sessionError) {
          const errStr = String((sessionError as any)?.message || sessionError || '');
          if (errStr.includes('Invalid Refresh Token') || errStr.includes('Refresh Token Not Found')) {
            console.warn("⚠️ Invalid auth token detected. Cleaning local storage...");
            try {
              for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && (key.startsWith('sb-') || key.includes('supabase'))) {
                  localStorage.removeItem(key);
                }
              }
              supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            } catch (e) {}
          }
        }

        let session = data?.session;
        if (!session?.user && (typeof navigator === 'undefined' || navigator.onLine)) {
          const trusted = await refreshTrustedMfaCookie().catch(async () => {
            if (!isMounted || !navigator.onLine) return null;
            await new Promise(resolve => window.setTimeout(resolve, 900));
            if (!isMounted || !navigator.onLine) return null;
            return refreshTrustedMfaCookie();
          });
          if (!isMounted) return;
          if (trusted?.access_token) {
            session = await installTrustedSession(trusted.access_token);
          }
        }
        if (session?.user) {
          // Enforce AAL2 if user has enrolled MFA TOTP factor
          try {
            const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
            if (aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2') {
              await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
              sessionStorage.removeItem("cached_app_user");
              if (isMounted) {
                setUser(null);
                setLoading(false);
              }
              return;
            }
          } catch {}

          if (!await checkPassword()) return;
          // Fetch full profile via secure RPC بمهلة محدودة لشبكات الهاتف
          const profilePromise = supabase.rpc('get_own_profile').abortSignal(AbortSignal.timeout(10000)).single();
          const profileTimeout = new Promise<{ data: any; error: any }>((resolve) =>
            setTimeout(() => resolve({ data: null, error: 'profile_timeout' }), 10500)
          );
          const { data: profile, error: profileErr }: any = await Promise.race([profilePromise, profileTimeout]);
          if (profileErr) console.warn('get_own_profile:', profileErr === 'profile_timeout' ? 'تجاوز مهلة الاستعادة' : profileErr.message);

          if (profile && isMounted) {
            const appUser: AppUser = {
              id: profile.id,
              username: profile.username,
              full_name: profile.full_name,
              job_number: profile.job_number,
              role: profile.role || 'user',
              admin_role: profile.admin_role, governorate: profile.governorate,
              avatar_url: profile.avatar || profile.avatar_url,
              department_id: profile.department_id,
              can_view_requests: profile.can_view_requests,
              specialization: profile.specialization,
              graduation_year: profile.graduation_year,
              appointment_date: profile.appointment_date,
              work_nature: profile.work_nature,
              dept_text: profile.dept_text,
              section_text: profile.section_text,
              unit_text: profile.unit_text,
              has_capacities_access: profile.has_capacities_access,
              has_attendance_access: profile.has_attendance_access,
              has_kiosk_access: profile.has_kiosk_access,
              can_access_promotion: profile.can_access_promotion,
              is_promotion_lecturer: profile.is_promotion_lecturer,
              is_training_supervisor: profile.is_training_supervisor,
              face_descriptor: profile.face_descriptor,
              mother_name: profile.mother_name,
              gender: profile.gender,
              birth_date: profile.birth_date,
              general_specialization: profile.general_specialization,
              position_title: profile.position_title,
              phone_number: profile.phone_number,
              reinstatement_date: profile.reinstatement_date,
              leave_date: profile.leave_date,
              reinstatement_type: profile.reinstatement_type,
              is_retired: profile.is_retired,
              retirement_date: profile.retirement_date,
              retirement_note: profile.retirement_note,
              administrative_status: profile.administrative_status ?? null,
              admin_status_entity: profile.admin_status_entity ?? null,
              admin_status_order_number: profile.admin_status_order_number ?? null,
              admin_status_order_date: profile.admin_status_order_date ?? null,
              admin_status_detachment_date: profile.admin_status_detachment_date ?? null,
              work_schedule_id: profile.work_schedule_id
            };
            cachedOnly.current = false; setCachedUntil(0); setUser(appUser);
            setIsOfflineMode(false);
            setOfflineCachedAt(Date.now());

            /* استرجاع مالك خرائط GIS المحلية بعد أي إعادة تحميل للصفحة */
            setGisStorageOwner(appUser.id);
            resetFiberSimSession();


            // تشغيل الإشعارات وسجل الدخول في الخلفية دون حجب التطبيق
            setTimeout(() => {
              initOneSignal(appUser.id).catch(() => {});
              logVisit(appUser).catch(() => {});
            }, 1000);
          } else if (isMounted) {
            const snap = await getOfflineProfileSnapshot();
            if (snap && snap.user.id === session.user.id) {
              cachedOnly.current = true; setCachedUntil(snap.trustedUntil); setUser(snap.user);
              setIsOfflineMode(true);
              setOfflineCachedAt(snap.cachedAt);
            }
          }
        } else if (!session) {
          const isNetErr = (sessionError as any)?.message === 'auth_timeout' || (typeof navigator !== 'undefined' && !navigator.onLine);
          if (isNetErr) {
            const snap = await getOfflineProfileSnapshot();
            if (snap && isMounted) {
              cachedOnly.current = true; setCachedUntil(snap.trustedUntil); setUser(snap.user);
              setIsOfflineMode(true);
              setOfflineCachedAt(snap.cachedAt);
              return;
            }
          }
          if ((sessionError as any)?.message !== 'auth_timeout') {
            sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");
            if (isMounted) {
              setUser(null);
            }
          }
        }
      } catch (err) {
        console.error("Auth initialization failed:", err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    initAuth();

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      if (!session) {
        if (_event === 'INITIAL_SESSION' && cachedOnly.current) return;
        cachedOnly.current = false;
        setNotice(null);
        setMustChangeWeakPassword(false);
        sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");
        setGisStorageOwner(null);
        resetFiberSimSession();
        if (isMounted) setUser(null);
      }
    });

    // The foreground pulse validates the session before reusing a restored access token.
    const handleOnline = () => {
      if (!isMounted) return;
      // An offline snapshot is never an online identity. Restart through the cookie gate.
      if (cachedOnly.current) return window.location.reload();
      setIsOfflineMode(false);
    };
    const handleOffline = () => {
      if (isMounted) setIsOfflineMode(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      isMounted = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      subscription.unsubscribe();
    };
  }, []);

  const login = async (username: string, password: string, onStatus?: (status: string) => void) => {
    let stage = 'SESSION';
    try {
      const trimmedUsername = username.trim();
      const trimmedPassword = password.trim();
      await clearOfflineProfileSnapshot();
      await revokeTrustedMfaCookie();
      await supabase.auth.startAutoRefresh();

      // تصفية فورية لأي جلسة سابقة أو قفل معلق لضمان بدء عملية المصادقة بحالة نظيفة 100%
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch (e) {}

      // مهلة كافية لشبكات الهاتف والمودم (12 ثانية) لمنع الإنذارات الخاطئة
      const timeoutPromise = (ms: number, msg: string) =>
        new Promise<{ data: any; error: any }>((_, reject) =>
          window.setTimeout(() => reject(new Error(msg)), ms)
        );

      // 1. Resolve Username -> Profile (via secure RPC) مع تعافي صامت وتصنيف دقيق
      stage = 'LOOKUP';
      const profileStep = await runWithTransientRetry(
        () =>
          Promise.race([
            supabase.rpc('get_login_profile', {
              p_username: trimmedUsername,
              p_password: trimmedPassword
            }).maybeSingle(),
            timeoutPromise(12000, 'timeout: استغرق التحقق من الحساب وقتاً أطول من المعتاد.')
          ]) as Promise<{ data: any; error: any }>,
        (res, thrown) => {
          if (thrown) return classifyAuthError(thrown, 'profile');
          if (res?.error) return classifyAuthError(res.error, 'profile');
          return null;
        },
        onStatus
      );

      if (profileStep.error) {
        const refined = await refineNetworkClassification(profileStep.error);
        return { success: false, error: formatDiagnosticError(refined) };
      }

      const profile = profileStep.result?.data;

      if (!profile) {
        return { success: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة [AUTH-CRED]' };
      }

      // 2. Use the email returned by the RPC (the generated email for login)
      const loginEmail = profile.email;

      // 3. Authenticate with Supabase Auth مع تعافي صامت وتصنيف دقيق
      stage = 'SIGNIN';
      const authStep = await runWithTransientRetry(
        () =>
          Promise.race([
            supabase.auth.signInWithPassword({
              email: loginEmail,
              password: trimmedPassword
            }),
            timeoutPromise(12000, 'timeout: استغرقت جلسة المصادقة وقتاً طويلاً.')
          ]) as Promise<{ data: any; error: any }>,
        (res, thrown) => {
          if (thrown) return classifyAuthError(thrown, 'auth');
          if (res?.error) return classifyAuthError(res.error, 'auth');
          if (!res?.data?.user) return classifyAuthError(new Error('تعذر استكمال المصادقة'), 'auth');
          return null;
        },
        onStatus
      );

      if (authStep.error || !authStep.result?.data?.user) {
        const baseErr = authStep.error || classifyAuthError(new Error('تعذر إتمام تسجيل الدخول'), 'auth');
        const refined = await refineNetworkClassification(baseErr);
        return { success: false, error: formatDiagnosticError(refined) };
      }

      // Clear rate limit on success (non-blocking)
      Promise.resolve(
        supabase.rpc('update_rate_limit', {
          p_identifier: trimmedUsername,
          p_endpoint: 'login',
          p_success: true
        })
      ).catch(console.warn);

      stage = 'MFA';
      const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalError || !aal?.nextLevel || !aal.currentLevel) {
        await supabase.auth.signOut({ scope: 'local' });
        return { success: false, error: 'تعذر التأكد من حالة المصادقة الثنائية. أعد المحاولة.' };
      }
      if (aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const factor = factors?.totp?.find(f => f.status === 'verified');
        if (factor) return { success: false, mfaRequired: true, factorId: factor.id };
        await supabase.auth.signOut({ scope: 'local' });
        return { success: false, error: 'تعذر تحميل وسيلة التحقق المسجّلة.' };
      }

      stage = 'POLICY';
      if (!await checkPassword(trimmedPassword)) return { success: false, error: 'تعذر اعتماد الدخول. أعد المحاولة.' };
      // 4. Fetch Full Profile Details via secure RPC (bypasses RLS safely) مع مهلة 12 ثانية
      stage = 'PROFILE';
      let fullProfileResult: { data: any; error: any };
      try {
        fullProfileResult = await Promise.race([
          supabase.rpc('get_own_profile').single(),
          timeoutPromise(12000, 'استغرق جلب بيانات الملف الشخصي وقتاً طويلاً.')
        ]) as { data: any; error: any };
      } catch (fetchToErr: any) {
        return { success: false, error: fetchToErr.message || 'تعذر تحميل بيانات المستخدم' };
      }

      const { data: fullProfile, error: fetchErr } = fullProfileResult;

      if (fetchErr || !fullProfile) {
        console.error("Exact fetch error:", fetchErr);
        const errorDetails = fetchErr ? (fetchErr.message || fetchErr.details || JSON.stringify(fetchErr)) : 'Profile not found';
        return { success: false, error: 'تعذر جلب بيانات الملف الشخصي: ' + errorDetails };
      }

      const appUser: AppUser = {
        id: fullProfile.id,
        username: fullProfile.username,
        full_name: fullProfile.full_name,
        job_number: fullProfile.job_number,
        role: fullProfile.role || 'user',
        admin_role: fullProfile.admin_role, governorate: fullProfile.governorate,
        avatar_url: fullProfile.avatar || fullProfile.avatar_url,
        department_id: fullProfile.department_id,
        can_view_requests: fullProfile.can_view_requests,
        specialization: fullProfile.specialization,
        graduation_year: fullProfile.graduation_year,
        appointment_date: fullProfile.appointment_date,
        work_nature: fullProfile.work_nature,
        dept_text: fullProfile.dept_text,
        section_text: fullProfile.section_text,
        unit_text: fullProfile.unit_text,
        has_capacities_access: fullProfile.has_capacities_access,
        has_attendance_access: fullProfile.has_attendance_access,
        has_kiosk_access: fullProfile.has_kiosk_access,
        can_access_promotion: fullProfile.can_access_promotion,
        is_promotion_lecturer: fullProfile.is_promotion_lecturer,
        is_training_supervisor: fullProfile.is_training_supervisor,
        email: fullProfile.email,
        face_descriptor: fullProfile.face_descriptor,
        mother_name: fullProfile.mother_name,
        gender: fullProfile.gender,
        birth_date: fullProfile.birth_date,
        general_specialization: fullProfile.general_specialization,
        position_title: fullProfile.position_title,
        phone_number: fullProfile.phone_number,
        reinstatement_date: fullProfile.reinstatement_date,
        leave_date: fullProfile.leave_date,
        reinstatement_type: fullProfile.reinstatement_type,
        is_retired: fullProfile.is_retired,
        retirement_date: fullProfile.retirement_date,
        retirement_note: fullProfile.retirement_note,
        administrative_status: fullProfile.administrative_status ?? null,
        admin_status_entity: fullProfile.admin_status_entity ?? null,
        admin_status_order_number: fullProfile.admin_status_order_number ?? null,
        admin_status_order_date: fullProfile.admin_status_order_date ?? null,
        admin_status_detachment_date: fullProfile.admin_status_detachment_date ?? null,
        work_schedule_id: fullProfile.work_schedule_id
      };

      cachedOnly.current = false; setCachedUntil(0); setUser(appUser);

      /* عزل خرائط GIS المحلية فوراً عند تسجيل الدخول — دون الاعتماد على
         logVisit الذي قد يعود مبكراً إذا كانت الجلسة مسجلة مسبقاً */
      setGisStorageOwner(appUser.id);
      /* مسح حالة المحاكي المتبقية في الذاكرة من الحساب السابق (الرسم
         والخريطة المفتوحة وتاريخ التراجع) — دون إعادة تحميل الصفحة */
      resetFiberSimSession();
      initOneSignal(appUser.id).catch(() => {});
      logVisit(appUser).catch(() => {});
      return { success: true };

    } catch {
      return { success: false, error: `تعذّر إكمال تسجيل الدخول. أعد فتح التطبيق وحاول مجدداً، وأبلغ الدعم بالرمز إذا تكرر الخطأ [AUTH-${stage}]` };
    }
  };



  const completeMfaLogin = async (factorId: string, code: string, password: string) => {
    try {
      const { error: verErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code: code.trim(),
      });
      if (verErr) {
        return { success: false, error: 'رمز التحقق غير صحيح أو منتهي الصلاحية' };
      }

      if (!await checkPassword(password)) return { success: false, error: 'تعذر اعتماد الدخول. أعد المحاولة.' };
      const { data: sessData } = await supabase.auth.getSession();
      if (!sessData?.session?.access_token || !sessData.session.refresh_token) {
        return { success: false, error: 'تعذر استكمال جلسة التحقق الثنائي.' };
      }
      {
        const issued = await issueTrustedMfaCookie(
          sessData.session.access_token,
          sessData.session.refresh_token
        );
        if (issued?.user?.id && issued.user.id !== sessData.session.user.id) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
          return { success: false, error: 'تعذر تأمين جلسة التحقق الثنائي. أعد تسجيل الدخول.' };
        }
        if (issued?.access_token) {
          await installTrustedSession(issued.access_token);
        } else {
          // D286: كان هذا الفشل صامتاً، فيظن المشرف أن جلسته محفوظة 48 ساعة ثم يخرج عند إعادة فتح التطبيق.
          toast.error('دخلت، لكن تعذّر حفظ الجلسة على هذا الجهاز. ستحتاج إلى الدخول ثانية إذا أُغلق التطبيق.', { duration: 9000 });
        }
      }

      const { data: fullProfile, error: fetchErr }: { data: any; error: any } = await supabase.rpc('get_own_profile').single();
      if (fetchErr || !fullProfile) {
        return { success: false, error: 'تعذر تحميل بيانات المستخدم بعد التحقق' };
      }

      const appUser: AppUser = {
        id: fullProfile.id,
        username: fullProfile.username,
        full_name: fullProfile.full_name,
        job_number: fullProfile.job_number,
        role: fullProfile.role || 'user',
        admin_role: fullProfile.admin_role,
        governorate: fullProfile.governorate,
        avatar_url: fullProfile.avatar || fullProfile.avatar_url,
        department_id: fullProfile.department_id,
        can_view_requests: fullProfile.can_view_requests,
        specialization: fullProfile.specialization,
        graduation_year: fullProfile.graduation_year,
        appointment_date: fullProfile.appointment_date,
        work_nature: fullProfile.work_nature,
        dept_text: fullProfile.dept_text,
        section_text: fullProfile.section_text,
        unit_text: fullProfile.unit_text,
        has_capacities_access: fullProfile.has_capacities_access,
        has_attendance_access: fullProfile.has_attendance_access,
        has_kiosk_access: fullProfile.has_kiosk_access,
        can_access_promotion: fullProfile.can_access_promotion,
        is_promotion_lecturer: fullProfile.is_promotion_lecturer,
        is_training_supervisor: fullProfile.is_training_supervisor,
        email: fullProfile.email,
        face_descriptor: fullProfile.face_descriptor,
        mother_name: fullProfile.mother_name,
        gender: fullProfile.gender,
        birth_date: fullProfile.birth_date,
        general_specialization: fullProfile.general_specialization,
        position_title: fullProfile.position_title,
        phone_number: fullProfile.phone_number,
        reinstatement_date: fullProfile.reinstatement_date,
        leave_date: fullProfile.leave_date,
        reinstatement_type: fullProfile.reinstatement_type,
        is_retired: fullProfile.is_retired,
        retirement_date: fullProfile.retirement_date,
        retirement_note: fullProfile.retirement_note,
        administrative_status: fullProfile.administrative_status ?? null,
        admin_status_entity: fullProfile.admin_status_entity ?? null,
        admin_status_order_number: fullProfile.admin_status_order_number ?? null,
        admin_status_order_date: fullProfile.admin_status_order_date ?? null,
        admin_status_detachment_date: fullProfile.admin_status_detachment_date ?? null,
        work_schedule_id: fullProfile.work_schedule_id,
      };

      cachedOnly.current = false; setCachedUntil(0); setUser(appUser);
      setGisStorageOwner(appUser.id);
      resetFiberSimSession();
      initOneSignal(appUser.id).catch(() => {});
      logVisit(appUser).catch(() => {});
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'فشل التحقق الثنائي' };
    }
  };

  const logout = async () => {
    try {
      // 1. قطع جميع اشتراكات القنوات اللحظية (Realtime WebSockets) لمنع أي استهلاك بالخلفية
      try {
        supabase.removeAllChannels();
      } catch (chErr) {
        console.warn("Remove channels warning:", chErr);
      }

      // 2. إبطال كوكي الثقة فوراً بـ keepalive قبل أي await لضمان التنفيذ حتى عند pagehide (D250)
      void revokeTrustedMfaCookie();

      // 3. إلغاء الجلسة مرة واحدة عبر signOut (يمر بـ keepalive عبر sessionFetch في supabase.ts — D250)
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch (localErr) {
        console.warn("Local signOut warning:", localErr);
      }

    } catch (error) {
      console.warn("Supabase signout warning:", error);
    } finally {
      geolocationManager.clearAllWatches(); // تنظيف جميع طلبات الموقع عند الخروج
      const pushDetached = logoutOneSignal(); // بحد أقصى 3.5 ثانية، ينتظره تحديث الصفحة أدناه
      /* خرائط GIS المحلية تعود لوضع مجهول فوراً — لا تظهر لغير مالكها
         (استدعاء مباشر لا يعتمد على وصول حدث onAuthStateChange) */
      setGisStorageOwner(null);
      /* حالة المحاكي في الذاكرة تُمسح فوراً — لا يحملها الحساب التالي */
      resetFiberSimSession();
      void clearOfflineProfileSnapshot();
      void cacheManager.clear();
      setIsOfflineMode(false);
      setOfflineCachedAt(null);
      setMustChangeWeakPassword(false);
      const userGov = user?.governorate;
      setUser(null);

      // تنظيف الجلسة والتخزين المحلي مع الحفاظ على حالة الشاشة الافتتاحية واختيار الويب والمحافظة الحالية
      const splashShown = sessionStorage.getItem('splashShown');
      const hasChosenWeb = sessionStorage.getItem('hasChosenWeb');
      const selectedGovernorate = sessionStorage.getItem('selectedGovernorate') || userGov || localStorage.getItem('last_active_governorate') || 'karbala';
      try {
        sessionStorage.clear();
      } catch (e) {}
      if (splashShown) sessionStorage.setItem('splashShown', splashShown);
      if (hasChosenWeb) sessionStorage.setItem('hasChosenWeb', hasChosenWeb);
      if (selectedGovernorate) {
        sessionStorage.setItem('selectedGovernorate', selectedGovernorate);
        localStorage.setItem('last_active_governorate', selectedGovernorate);
      }

      try {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (
            key.startsWith('sb-') || 
            key.includes('supabase') || 
            key === 'adminViewMode' || 
            key === 'cached_app_user' || 
            key === 'app_user' ||
            key.startsWith('2fa_')
          )) {
            keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => localStorage.removeItem(k));
      } catch (e) {}
      
      // استبدال النافذة وإعادة التحميل لضمان بيئة نظيفة 100%
      void pushDetached.finally(() => setTimeout(() => {
        window.location.replace('/');
      }, 100));
    }
  };

  async function finishEnrollment() {
    setFinishing(true);
    try {
      // Revoke the enrolment session, including the refresh token, after the verified AAL2 transition.
      const { error, data } = await supabase.rpc('finish_supervisor_enrollment');
      if (error || data !== true) await supabase.auth.signOut({ scope: 'local' });
    } finally {
      await Promise.race([revokeTrustedMfaCookie().catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))]);
      await logout();
    }
  }

  useEffect(() => {
    if (!user || !isSupervisor(user) || finishing) return;
    const delay = enrollmentDeadline - Date.now();
    if (delay <= 0) {
      if (isOfflineMode) setUser(null);
      return;
    }
    const timer = window.setTimeout(() => {
      if (!navigator.onLine) {
        void clearOfflineProfileSnapshot();
        setUser(null);
        return;
      }
      void checkPassword();
    }, Math.min(delay + 1000, 2147483647));
    return () => clearTimeout(timer);
  }, [user?.id, user?.role, user?.admin_role, user?.is_training_supervisor, user?.has_kiosk_access, isOfflineMode, finishing]);

  useSessionLifetime(cachedUntil ? null : user, () => {
    setUser(null);
    void logout();
  }, () => checkPassword());

  const updateProfile = async (updates: Partial<AppUser>) => {
    if (!user) return { success: false, error: "No user logged in" };

    try {
      // Map AppUser updates to Profile columns if needed
      // (e.g. avatar_url -> avatar if schema differs, but ideally keep consistent)
      const dbUpdates: any = { ...updates };
      delete dbUpdates.full_name; // الاسم الكامل لا يعدّله صاحب الحساب (D276)
      if (updates.avatar_url !== undefined) {
        dbUpdates.avatar = updates.avatar_url; // Assuming column is 'avatar' or 'avatar_url'? Phase 6 added 'avatar'
        // Let's check schema.. Phase 6 SQL added 'avatar'. 
        // But Phase 1 profiles might verify column names. 
        // Let's assume 'avatar' column exists from Phase 6.
        delete dbUpdates.avatar_url;
      }

      const { error } = await supabase
        .from('profiles')
        .update(dbUpdates)
        .eq('id', user.id);

      if (error) throw error;

      const newUser = { ...user, ...updates };
      setUser(newUser);

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to update profile' };
    }
  };

  const changePassword = async (newPassword: string) => {
    if (!user && !mustChangeWeakPassword) return { success: false, error: "No user logged in" };
    const pwCheck = validateStrongPassword(newPassword);
    if (!pwCheck.valid) return { success: false, error: pwCheck.reason || "كلمة المرور ضعيفة" };

    try {
      const { data, error } = await supabase.rpc('secure_change_password', {
        p_new_password: newPassword.trim()
      });
      if (error || data !== true) throw error || new Error('تعذر حفظ كلمة المرور');
      if (mustChangeWeakPassword) sessionStorage.setItem("password_changed_notice","1");
      await clearOfflineProfileSnapshot().catch(() => {});
      void revokeTrustedMfaCookie().catch(() => {});

      // 3. إنهاء الجلسة المحلية فوراً بعد تغيير كلمة المرور لإلزام الموظف بالدخول بكلمة المرور الجديدة
      sessionStorage.removeItem("cached_app_user");
      localStorage.removeItem("cached_app_user");
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      setMustChangeWeakPassword(false);
      setUser(null);

      return { success: true };
    } catch (err: any) {
      let errorMessage = err.message || 'فشل تحديث كلمة المرور';
      if (errorMessage.includes('different from the old password')) {
        errorMessage = 'كلمة المرور الجديدة يجب أن تكون مختلفة عن القديمة';
      }
      return { success: false, error: errorMessage };
    }
  };

  const uploadAvatar = async (file: File) => {
    if (!user) return { success: false, error: "No user logged in" };

    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `${user.id}-${Math.random()}.${fileExt}`;
      const filePath = `${fileName}`;

      const { error: uploadError } = await supabase.storage
        .from('avatar-images')
        .upload(filePath, file);

      if (uploadError) throw uploadError;

      const { data } = supabase.storage
        .from('avatar-images')
        .getPublicUrl(filePath);

      if (!data) throw new Error("Failed to get public URL");

      await updateProfile({ avatar_url: data.publicUrl });
      return { success: true, url: data.publicUrl };
    } catch (err: any) {
      console.error("Avatar upload error:", err);
      return { success: false, error: err.message || 'Failed to upload avatar' };
    }
  };

  const forgotPassword = async (username: string, confirm: boolean = true, governorate?: string) => {
    try {
      const { data, error } = await supabase.rpc('request_local_recovery', {
        p_governorate: governorate ?? null,
        p_username: username,
        p_confirm: confirm
      });

      if (error || !data?.success) throw new Error();
      return { success:true, message:data.message };
    } catch {
      return { success:false, message:'تعذّر إرسال طلب الاسترداد. تحقق من الاتصال ثم أعد المحاولة.' };
    }
  };

  const enterOfflineReadMode = async (): Promise<boolean> => {
    const snap = await getOfflineProfileSnapshot();
    if (!snap) return false;
    cachedOnly.current = true; setCachedUntil(snap.trustedUntil); setUser(snap.user);
    setGisStorageOwner(snap.user.id);
    setIsOfflineMode(true);
    setOfflineCachedAt(snap.cachedAt);
    return true;
  };

  return (
    <AuthContext.Provider value={{ user, loading, isOfflineMode, offlineCachedAt, enterOfflineReadMode, login, completeMfaLogin, logout, updateProfile, changePassword, uploadAvatar, forgotPassword }}>
      {finishing ? <p dir="rtl" role="status">تم التفعيل. جارٍ إنهاء الجلسة للعودة إلى تسجيل الدخول…</p> : !loading && (mustChangeWeakPassword ? <PasswordGate change={changePassword} logout={logout} />
        : notice === 'enroll' || (user && notice === 'warn')
          ? <Suspense fallback={<p dir="rtl">جارٍ تحميل إعدادات الأمان…</p>}>
              <SupervisorMfaNotice finish={finishEnrollment} proceed={notice === 'warn' ? () => setNotice(null) : undefined} logout={logout}/>
            </Suspense>
          : children)}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

