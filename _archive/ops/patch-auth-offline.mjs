import fs from 'fs';

const p = 'src/context/AuthContext.tsx';
let s = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const rep = (a, b) => {
  if (!s.includes(a)) throw new Error('Missing: ' + a.slice(0, 80));
  s = s.replace(a, b);
};

rep(
  `import { resetFiberSimSession } from "../features/fiber-simulator/session-reset";`,
  `import { resetFiberSimSession } from "../features/fiber-simulator/session-reset";\nimport { saveOfflineProfileSnapshot, getOfflineProfileSnapshot, clearOfflineProfileSnapshot } from "../utils/offlineReadCache";\nimport { cacheManager } from "../cache/CacheManager";`
);

rep(
  `interface AuthContextType {\n  user: AppUser | null;\n  loading: boolean;\n  login:`,
  `interface AuthContextType {\n  user: AppUser | null;\n  loading: boolean;\n  isOfflineMode: boolean;\n  offlineCachedAt: number | null;\n  login:`
);

rep(
  `const AuthContext = createContext<AuthContextType>({\n  user: null,\n  loading: true,\n  login:`,
  `const AuthContext = createContext<AuthContextType>({\n  user: null,\n  loading: true,\n  isOfflineMode: false,\n  offlineCachedAt: null,\n  login:`
);

rep(
  `  const [loading, setLoading] = useState(() => {\n    if (typeof window === 'undefined') return true;\n    try {\n      if (sessionStorage.getItem("visitor_user")) return false;\n      if (sessionStorage.getItem("cached_app_user")) return false;\n    } catch (e) {}\n    return true;\n  });`,
  `  const [loading, setLoading] = useState(() => {\n    if (typeof window === 'undefined') return true;\n    try {\n      if (sessionStorage.getItem("visitor_user")) return false;\n      if (sessionStorage.getItem("cached_app_user")) return false;\n    } catch (e) {}\n    return true;\n  });\n\n  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(() =>\n    typeof navigator !== 'undefined' ? !navigator.onLine : false\n  );\n  const [offlineCachedAt, setOfflineCachedAt] = useState<number | null>(null);`
);

rep(
  `        // 1. Check for Visitor Session\n        const visitor = sessionStorage.getItem("visitor_user");\n        if (visitor) {\n          if (isMounted) {\n            setUser(JSON.parse(visitor));\n            setLoading(false);\n          }\n          return;\n        }`,
  `        // 1. Check for Visitor Session\n        const visitor = sessionStorage.getItem("visitor_user");\n        if (visitor) {\n          if (isMounted) {\n            setUser(JSON.parse(visitor));\n            setLoading(false);\n          }\n          return;\n        }\n\n        if (typeof navigator !== 'undefined' && !navigator.onLine) {\n          const snap = await getOfflineProfileSnapshot();\n          if (snap && isMounted) {\n            setUser(snap.user);\n            setGisStorageOwner(snap.user.id);\n            setIsOfflineMode(true);\n            setOfflineCachedAt(snap.cachedAt);\n            setLoading(false);\n            return;\n          }\n        }`
);

rep(
  `            setUser(appUser);\n            /* استرجاع مالك خرائط GIS المحلية بعد أي إعادة تحميل للصفحة */\n            setGisStorageOwner(appUser.id);\n            resetFiberSimSession();\n            sessionStorage.setItem("cached_app_user", JSON.stringify(appUser));`,
  `            setUser(appUser);\n            setIsOfflineMode(false);\n            setOfflineCachedAt(Date.now());\n            void saveOfflineProfileSnapshot(appUser);\n            /* استرجاع مالك خرائط GIS المحلية بعد أي إعادة تحميل للصفحة */\n            setGisStorageOwner(appUser.id);\n            resetFiberSimSession();\n            sessionStorage.setItem("cached_app_user", JSON.stringify(appUser));`
);

rep(
  `            setTimeout(() => {\n              initOneSignal(appUser.id).catch(() => {});\n              logVisit(appUser).catch(() => {});\n            }, 1000);\n          }\n        } else if (!session && (sessionError as any)?.message !== 'auth_timeout') {\n          sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");\n          if (isMounted && !sessionStorage.getItem("visitor_user")) {\n            setUser(null);\n          }\n        }`,
  `            setTimeout(() => {\n              initOneSignal(appUser.id).catch(() => {});\n              logVisit(appUser).catch(() => {});\n            }, 1000);\n          } else if (isMounted) {\n            const snap = await getOfflineProfileSnapshot();\n            if (snap && snap.user.id === session.user.id) {\n              setUser(snap.user);\n              setIsOfflineMode(true);\n              setOfflineCachedAt(snap.cachedAt);\n            }\n          }\n        } else if (!session) {\n          const isNetErr = (sessionError as any)?.message === 'auth_timeout' || (typeof navigator !== 'undefined' && !navigator.onLine);\n          if (isNetErr) {\n            const snap = await getOfflineProfileSnapshot();\n            if (snap && isMounted) {\n              setUser(snap.user);\n              setIsOfflineMode(true);\n              setOfflineCachedAt(snap.cachedAt);\n              return;\n            }\n          }\n          if ((sessionError as any)?.message !== 'auth_timeout') {\n            sessionStorage.removeItem("cached_app_user"); localStorage.removeItem("cached_app_user");\n            if (isMounted && !sessionStorage.getItem("visitor_user")) {\n              setUser(null);\n            }\n          }\n        }`
);

rep(
  `    // مراقبة فورية لعودة التطبيق للواجهة الأمامية للتحقق من إلغاء الجلسة\n    const verifyLiveSession = async () => {\n      if (document.visibilityState === 'visible') {\n        try {\n          const { data: activeProfile, error: pErr } = await supabase.rpc('get_own_profile').maybeSingle();\n          if (pErr || !activeProfile) {\n            console.warn("الجلسة ملغاة أو منتهية الصلاحية. تسجيل الخروج الفوري...");\n            sessionStorage.removeItem("cached_app_user");\n            localStorage.removeItem("cached_app_user");\n            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});\n            if (isMounted) setUser(null);\n          }\n        } catch (e) {}\n      }\n    };\n\n    document.addEventListener('visibilitychange', verifyLiveSession);\n    window.addEventListener('focus', verifyLiveSession);\n\n    return () => {\n      isMounted = false;\n      document.removeEventListener('visibilitychange', verifyLiveSession);\n      window.removeEventListener('focus', verifyLiveSession);\n      subscription.unsubscribe();\n    };`,
  `    // مراقبة فورية لعودة التطبيق للواجهة الأمامية للتحقق من إلغاء الجلسة (مع تمييز انقطاع الشبكة)\n    const verifyLiveSession = async () => {\n      if (typeof navigator !== 'undefined' && !navigator.onLine) {\n        if (isMounted) setIsOfflineMode(true);\n        return;\n      }\n      if (document.visibilityState === 'visible') {\n        try {\n          const { data: activeProfile, error: pErr } = await supabase.rpc('get_own_profile').maybeSingle();\n          if (pErr) {\n            const msg = String((pErr as any)?.message || '');\n            const status = (pErr as any)?.status;\n            const isNetFail = msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed') || !navigator.onLine;\n            if (isNetFail) {\n              if (isMounted) setIsOfflineMode(true);\n              return;\n            }\n            if (status === 401 || status === 403 || (pErr as any)?.code === 'PGRST301') {\n              console.warn("الجلسة ملغاة أو منتهية الصلاحية. تسجيل الخروج الفوري...");\n              sessionStorage.removeItem("cached_app_user");\n              localStorage.removeItem("cached_app_user");\n              void clearOfflineProfileSnapshot();\n              void cacheManager.clear();\n              await supabase.auth.signOut({ scope: 'local' }).catch(() => {});\n              if (isMounted) setUser(null);\n            }\n            return;\n          }\n          if (!activeProfile) {\n            console.warn("الجلسة ملغاة أو منتهية الصلاحية. تسجيل الخروج الفوري...");\n            sessionStorage.removeItem("cached_app_user");\n            localStorage.removeItem("cached_app_user");\n            void clearOfflineProfileSnapshot();\n            void cacheManager.clear();\n            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});\n            if (isMounted) setUser(null);\n          } else if (isMounted) {\n            setIsOfflineMode(false);\n          }\n        } catch (e) {\n          if (typeof navigator !== 'undefined' && !navigator.onLine && isMounted) {\n            setIsOfflineMode(true);\n          }\n        }\n      }\n    };\n\n    const handleOnline = () => {\n      if (isMounted) setIsOfflineMode(false);\n      void verifyLiveSession();\n    };\n    const handleOffline = () => {\n      if (isMounted) setIsOfflineMode(true);\n    };\n\n    document.addEventListener('visibilitychange', verifyLiveSession);\n    window.addEventListener('focus', verifyLiveSession);\n    window.addEventListener('online', handleOnline);\n    window.addEventListener('offline', handleOffline);\n\n    return () => {\n      isMounted = false;\n      document.removeEventListener('visibilitychange', verifyLiveSession);\n      window.removeEventListener('focus', verifyLiveSession);\n      window.removeEventListener('online', handleOnline);\n      window.removeEventListener('offline', handleOffline);\n      subscription.unsubscribe();\n    };`
);

rep(
  `      /* حالة المحاكي في الذاكرة تُمسح فوراً — لا يحملها الحساب التالي */\n      resetFiberSimSession();`,
  `      /* حالة المحاكي في الذاكرة تُمسح فوراً — لا يحملها الحساب التالي */\n      resetFiberSimSession();\n      void clearOfflineProfileSnapshot();\n      void cacheManager.clear();\n      setIsOfflineMode(false);\n      setOfflineCachedAt(null);`
);

rep(
  `<AuthContext.Provider value={{ user, loading, login,`,
  `<AuthContext.Provider value={{ user, loading, isOfflineMode, offlineCachedAt, login,`
);

fs.writeFileSync(p, s, 'utf8');
console.log('AuthContext updated successfully');
