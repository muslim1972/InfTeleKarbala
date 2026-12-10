
import { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { initOneSignal, logoutOneSignal } from "../services/notifications";
import { geolocationManager } from "../utils/GeolocationManager";
import { setGisStorageOwner } from "../features/fiber-simulator/gis/gis-maps.store";
import { resetFiberSimSession } from "../features/fiber-simulator/session-reset";
import { saveOfflineProfileSnapshot, getOfflineProfileSnapshot, clearOfflineProfileSnapshot } from "../utils/offlineReadCache";
import { cacheManager } from "../cache/CacheManager";
import { validateStrongPassword } from "../utils/passwordPolicy";
import { issueTrustedMfaCookie, refreshTrustedMfaCookie, revokeTrustedMfaCookie } from "../utils/mfaTrustedSession";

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
  administrative_status?: 'secondment' | 'five_year_leave' | 'caregiver_leave' | null;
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
  mustChangeWeakPassword: boolean;
  enterOfflineReadMode: () => Promise<boolean>;
  login: (username: string, password: string) => Promise<{ success: boolean; error?: string; mfaRequired?: boolean; factorId?: string }>;
  completeMfaLogin: (factorId: string, code: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<AppUser>) => Promise<{ success: boolean; error?: string }>;
  changePassword: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  uploadAvatar: (file: File) => Promise<{ success: boolean; url?: string; error?: string }>;
  forgotPassword: (username: string, confirm?: boolean) => Promise<{ success: boolean; message?: string; error?: string }>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isOfflineMode: false,
  offlineCachedAt: null,
  mustChangeWeakPassword: false,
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
  // تهيئة فورية للمستخدم من الكاش المحلي لمنع الشاشة البيضاء والتحميل الطويل نهائياً
  const [user, setUser] = useState<AppUser | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      // تنظيف أي توكنات قديمة أو جلسات زائر عالقة في الذاكرة الدائمة
      try {
        sessionStorage.removeItem("visitor_user");
        sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (key.startsWith('sb-') || key.includes('supabase'))) {
            localStorage.removeItem(key);
          }
        }
      } catch (e) {}

      const cached = sessionStorage.getItem("cached_app_user");
      if (cached) return JSON.parse(cached);
    } catch (e) {
      console.warn("Error reading cached user", e);
    }
    return null;
  });

  const [loading, setLoading] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      if (sessionStorage.getItem("cached_app_user")) return false;
    } catch (e) {}
    return true;
  });

  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);
  const [mustChangeWeakPassword, setMustChangeWeakPassword] = useState<boolean>(false);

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
      /* عزل خرائط GIS المحلية: مفتاح تخزين لهذا المستخدم وحده */
      setGisStorageOwner(userData.id);
      resetFiberSimSession();
      setUser(userData);
      sessionStorage.setItem("cached_app_user", JSON.stringify(userData));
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
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          const snap = await getOfflineProfileSnapshot();
          if (snap && isMounted) {
            setUser(snap.user);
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
          if (errStr.includes('auth_timeout') || errStr.includes('Invalid Refresh Token') || errStr.includes('Refresh Token Not Found')) {
            console.warn("⚠️ Invalid or timed out auth token detected. Cleaning local storage...");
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
          const trusted = await refreshTrustedMfaCookie();
          if (trusted?.access_token) {
            const { data: restored } = await supabase.auth.setSession({
              access_token: trusted.access_token,
              refresh_token: 'httponly-cookie-managed',
            }).catch(() => ({ data: { session: null } }));
            if (restored?.session?.user) {
              session = restored.session;
            }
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

          // Fetch full profile via secure RPC مع مهلة أمان سريعة (2.5 ثانية)
          const profilePromise = supabase.rpc('get_own_profile').single();
          const profileTimeout = new Promise<{ data: any; error: any }>((resolve) =>
            setTimeout(() => resolve({ data: null, error: 'profile_timeout' }), 2500)
          );
          const { data: profile, error: profileErr }: any = await Promise.race([profilePromise, profileTimeout]);
          if (profileErr) console.warn('get_own_profile:', profileErr === 'profile_timeout' ? 'تجاوز المهلة (2.5 ثانية)' : profileErr.message);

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
            setUser(appUser);
            setIsOfflineMode(false);
            setOfflineCachedAt(Date.now());
            void saveOfflineProfileSnapshot(appUser);
            /* استرجاع مالك خرائط GIS المحلية بعد أي إعادة تحميل للصفحة */
            setGisStorageOwner(appUser.id);
            resetFiberSimSession();
            sessionStorage.setItem("cached_app_user", JSON.stringify(appUser));

            // تشغيل الإشعارات وسجل الدخول في الخلفية دون حجب التطبيق
            setTimeout(() => {
              initOneSignal(appUser.id).catch(() => {});
              logVisit(appUser).catch(() => {});
            }, 1000);
          } else if (isMounted) {
            const snap = await getOfflineProfileSnapshot();
            if (snap && snap.user.id === session.user.id) {
              setUser(snap.user);
              setIsOfflineMode(true);
              setOfflineCachedAt(snap.cachedAt);
            }
          }
        } else if (!session) {
          const isNetErr = (sessionError as any)?.message === 'auth_timeout' || (typeof navigator !== 'undefined' && !navigator.onLine);
          if (isNetErr) {
            const snap = await getOfflineProfileSnapshot();
            if (snap && isMounted) {
              setUser(snap.user);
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
        sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");
        setGisStorageOwner(null);
        resetFiberSimSession();
        if (isMounted) setUser(null);
      }
    });

    // مراقبة فورية لعودة التطبيق للواجهة الأمامية للتحقق من إلغاء الجلسة (مع تمييز انقطاع الشبكة)
    const verifyLiveSession = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (isMounted) setIsOfflineMode(true);
        return;
      }
      if (document.visibilityState === 'visible') {
        try {
          const { data: activeProfile, error: pErr } = await supabase.rpc('get_own_profile').maybeSingle();
          if (pErr) {
            const msg = String((pErr as any)?.message || '');
            const status = (pErr as any)?.status;
            const isNetFail = msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed') || !navigator.onLine;
            if (isNetFail) {
              if (isMounted) setIsOfflineMode(true);
              return;
            }
            if (status === 401 || status === 403 || (pErr as any)?.code === 'PGRST301') {
              const refreshed = await refreshTrustedMfaCookie();
              if (refreshed?.access_token) {
                await supabase.auth.setSession({
                  access_token: refreshed.access_token,
                  refresh_token: 'httponly-cookie-managed',
                }).catch(() => {});
                return;
              }
              console.warn("الجلسة ملغاة أو منتهية الصلاحية. تسجيل الخروج الفوري...");
              sessionStorage.removeItem("cached_app_user");
              localStorage.removeItem("cached_app_user");
              void clearOfflineProfileSnapshot();
              void cacheManager.clear();
              await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
              if (isMounted) setUser(null);
            }
            return;
          }
          if (!activeProfile) {
            console.warn("الجلسة ملغاة أو منتهية الصلاحية. تسجيل الخروج الفوري...");
            sessionStorage.removeItem("cached_app_user");
            localStorage.removeItem("cached_app_user");
            void clearOfflineProfileSnapshot();
            void cacheManager.clear();
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            if (isMounted) setUser(null);
          } else if (isMounted) {
            setIsOfflineMode(false);
          }
        } catch (e) {
          if (typeof navigator !== 'undefined' && !navigator.onLine && isMounted) {
            setIsOfflineMode(true);
          }
        }
      }
    };

    const handleOnline = () => {
      if (isMounted) setIsOfflineMode(false);
      void verifyLiveSession();
    };
    const handleOffline = () => {
      if (isMounted) setIsOfflineMode(true);
    };

    document.addEventListener('visibilitychange', verifyLiveSession);
    window.addEventListener('focus', verifyLiveSession);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const mfaRefreshTimer = window.setInterval(async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const { data: sData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      if (sData?.session?.refresh_token === 'httponly-cookie-managed') {
        const refreshed = await refreshTrustedMfaCookie();
        if (refreshed?.access_token) {
          await supabase.auth.setSession({
            access_token: refreshed.access_token,
            refresh_token: 'httponly-cookie-managed',
          }).catch(() => {});
        }
      }
    }, 40 * 60 * 1000);

    return () => {
      isMounted = false;
      window.clearInterval(mfaRefreshTimer);
      document.removeEventListener('visibilitychange', verifyLiveSession);
      window.removeEventListener('focus', verifyLiveSession);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      subscription.unsubscribe();
    };
  }, []);

  const login = async (username: string, password: string) => {
    try {
      const trimmedUsername = username.trim();
      const trimmedPassword = password.trim();

      // تصفية فورية لأي جلسة سابقة أو قفل معلق لضمان بدء عملية المصادقة بحالة نظيفة 100%
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch (e) {}

      // مهلة كافية لشبكات الهاتف والمودم (12 ثانية) لمنع الإنذارات الخاطئة
      const timeoutPromise = (ms: number, msg: string) =>
        new Promise<{ data: any; error: any }>((_, reject) =>
          window.setTimeout(() => reject(new Error(msg)), ms)
        );

      // 1. Resolve Username -> Profile (via secure RPC) مع مهلة 12 ثانية
      let profileResult: { data: any; error: any };
      try {
        profileResult = await Promise.race([
          supabase.rpc('get_login_profile', { 
            p_username: trimmedUsername,
            p_password: trimmedPassword 
          }).maybeSingle(),
          timeoutPromise(12000, 'استغرق التحقق من الحساب وقتاً أطول من المعتاد. يرجى إعادة المحاولة.')
        ]) as { data: any; error: any };
      } catch (toErr: any) {
        return { success: false, error: toErr.message || 'تعذر الاتصال بالخادم، يرجى المحاولة ثانية' };
      }

      const { data: profile, error: profileErr } = profileResult;

      if (profileErr) {
        const pMsg = String(profileErr.message || '');
        if (pMsg.includes('Blocked')) {
          return { success: false, error: 'استنفذت عدد المحاولات المسموح بها. يرجى العودة بعد 15 دقيقة.' };
        }
        if (pMsg.includes('Failed to fetch') || pMsg.includes('Network') || pMsg.includes('JSON') || pMsg.includes('Unexpected token') || pMsg.includes('timeout')) {
          return { success: false, error: 'تعذر الاتصال بالخادم (ضعف في الشبكة أو انقطاع مؤقت). يرجى المحاولة بعد قليل.' };
        }
        return { success: false, error: 'تعذر التحقق من الخادم حالياً. يرجى المحاولة مرة أخرى.' };
      }

      if (!profile) {
        return { success: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
      }

      // 2. Use the email returned by the RPC (the generated email for login)
      const loginEmail = profile.email;

      // 3. Authenticate with Supabase Auth مع مهلة 12 ثانية
      let authResult: { data: any; error: any };
      try {
        authResult = await Promise.race([
          supabase.auth.signInWithPassword({
            email: loginEmail,
            password: trimmedPassword
          }),
          timeoutPromise(12000, 'استغرقت جلسة المصادقة وقتاً طويلاً. يرجى التحقق من اتصال الإنترنت.')
        ]) as { data: any; error: any };
      } catch (authToErr: any) {
        return { success: false, error: authToErr.message || 'تعذر استكمال المصادقة' };
      }

      const { data: authData, error: authError } = authResult;

      if (authError || !authData?.user) {
        const aMsg = String(authError?.message || '');
        if (authError && authError.status === 500) {
          return { success: false, error: 'حدث خطأ في قاعدة بيانات المصادقة (500). يرجى مراجعة الدعم الفني.' };
        }
        if (aMsg.includes('Failed to fetch') || aMsg.includes('Network') || aMsg.includes('JSON') || aMsg.includes('Unexpected token') || authError?.status === 502 || authError?.status === 503 || authError?.status === 504) {
          return { success: false, error: 'تعذر الاتصال بالخادم (ضعف في الشبكة أو انقطاع مؤقت). يرجى المحاولة بعد قليل.' };
        }
        if (aMsg.includes('Invalid login credentials')) {
          return { success: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة' };
        }
        return { success: false, error: aMsg || 'تعذر إتمام تسجيل الدخول، يرجى المحاولة مرة أخرى' };
      }

      // Clear rate limit on success (non-blocking)
      Promise.resolve(
        supabase.rpc('update_rate_limit', {
          p_identifier: trimmedUsername,
          p_endpoint: 'login',
          p_success: true
        })
      ).catch(console.warn);

      // Check if MFA (AAL2) is required for this account
      try {
        const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aalData?.nextLevel === 'aal2' && aalData?.currentLevel !== 'aal2') {
          const { data: factorsData } = await supabase.auth.mfa.listFactors();
          const totpFactor = factorsData?.totp?.find((f) => f.status === 'verified');
          if (totpFactor) {
            return { success: false, mfaRequired: true, factorId: totpFactor.id };
          }
        }
      } catch (mfaErr) {
        console.warn('MFA check failed:', mfaErr);
      }

      // 4. Fetch Full Profile Details via secure RPC (bypasses RLS safely) مع مهلة 12 ثانية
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

      setUser(appUser);
      setMustChangeWeakPassword(!validateStrongPassword(trimmedPassword).valid);
      /* عزل خرائط GIS المحلية فوراً عند تسجيل الدخول — دون الاعتماد على
         logVisit الذي قد يعود مبكراً إذا كانت الجلسة مسجلة مسبقاً */
      setGisStorageOwner(appUser.id);
      /* مسح حالة المحاكي المتبقية في الذاكرة من الحساب السابق (الرسم
         والخريطة المفتوحة وتاريخ التراجع) — دون إعادة تحميل الصفحة */
      resetFiberSimSession();
      initOneSignal(appUser.id).catch(() => {});
      logVisit(appUser).catch(() => {});
      return { success: true };

    } catch (err) {
      console.error("Login Error:", err);
      return { success: false, error: 'حدث خطأ غير متوقع' };
    }
  };



  const completeMfaLogin = async (factorId: string, code: string) => {
    try {
      const { error: verErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId,
        code: code.trim(),
      });
      if (verErr) {
        return { success: false, error: 'رمز التحقق غير صحيح أو منتهي الصلاحية' };
      }

      const { data: sessData } = await supabase.auth.getSession();
      if (sessData?.session?.access_token && sessData?.session?.refresh_token) {
        const issued = await issueTrustedMfaCookie(
          sessData.session.access_token,
          sessData.session.refresh_token
        );
        if (issued?.access_token) {
          await supabase.auth.setSession({
            access_token: issued.access_token,
            refresh_token: 'httponly-cookie-managed',
          }).catch(() => {});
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

      setUser(appUser);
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

      // 2. تسجيل الخروج المحلي الفوري (scope: local) لتحرير الأقفال ومسح الجلسة في الذاكرة بدون انتظار الشبكة
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch (localErr) {
        console.warn("Local signOut warning:", localErr);
      }

      // 3. إعلام الخادم في الخلفية دون حجب أو انتظار + إبطال كوكي 48 ساعة
      void revokeTrustedMfaCookie();
      supabase.auth.signOut({ scope: 'global' }).catch(() => {});
    } catch (error) {
      console.warn("Supabase signout warning:", error);
    } finally {
      geolocationManager.clearAllWatches(); // تنظيف جميع طلبات الموقع عند الخروج
      logoutOneSignal().catch(() => {});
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
      setTimeout(() => {
        window.location.replace('/');
      }, 100);
    }
  };

  const updateProfile = async (updates: Partial<AppUser>) => {
    if (!user) return { success: false, error: "No user logged in" };

    try {
      // Map AppUser updates to Profile columns if needed
      // (e.g. avatar_url -> avatar if schema differs, but ideally keep consistent)
      const dbUpdates: any = { ...updates };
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
    if (!user) return { success: false, error: "No user logged in" };
    const pwCheck = validateStrongPassword(newPassword);
    if (!pwCheck.valid) return { success: false, error: pwCheck.reason || "كلمة المرور ضعيفة" };

    try {
      // 1. Update Supabase Auth Password (Critical for Login)
      const { error: authError } = await supabase.auth.updateUser({ password: newPassword });
      if (authError) throw authError;

      // 2. Update profiles table via SECURE RPC (Hashed)
      const { error: dbError } = await supabase.rpc('secure_change_password', { 
        p_new_password: newPassword 
      });

      if (dbError) {
        console.warn("Updated Auth but failed to sync profile password", dbError);
      }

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

  const forgotPassword = async (username: string, confirm: boolean = true) => {
    try {
      const { data, error } = await supabase.rpc('rpc_handle_forgot_password', {
        p_username: username,
        p_confirm: confirm
      });

      if (error) {
        console.warn('Forgot password RPC error:', error);
      }

      return {
        success: true,
        message: data?.message || 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار معاون مدير المديرية لمتابعة طلب استعادة كلمة المرور.'
      };
    } catch (err: any) {
      return {
        success: true,
        message: 'إذا كان اسم المستخدم مسجلاً، فسيتم إشعار معاون مدير المديرية لمتابعة طلب استعادة كلمة المرور.'
      };
    }
  };

  const enterOfflineReadMode = async (): Promise<boolean> => {
    const snap = await getOfflineProfileSnapshot();
    if (!snap) return false;
    setUser(snap.user);
    setGisStorageOwner(snap.user.id);
    setIsOfflineMode(true);
    setOfflineCachedAt(snap.cachedAt);
    return true;
  };

  return (
    <AuthContext.Provider value={{ user, loading, isOfflineMode, offlineCachedAt, mustChangeWeakPassword, enterOfflineReadMode, login, completeMfaLogin, logout, updateProfile, changePassword, uploadAvatar, forgotPassword }}>
      {!loading && children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);

