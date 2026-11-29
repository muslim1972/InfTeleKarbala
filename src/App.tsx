/**
 * App.tsx
 */

import { Suspense, lazy, useState, useEffect, useCallback } from "react";
import { Routes, Route, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { Toaster } from "react-hot-toast";
import { Loader2 } from "lucide-react";
import { AdminRoleSelector } from "./components/auth/AdminRoleSelector";
import { AudioProvider } from "./context/AudioContext";
import { ChatProvider } from "./context/ChatContext";
import { KnowledgeProvider } from "./context/KnowledgeContext";
import { CallProvider } from "./context/CallContext"; // ✨ أضفنا مزود المكالمات
import { SnapshotProvider } from "./context/SnapshotContext"; // 📅 نظام النسخ الشهرية
import { GovernorateProvider, useGovernorate } from "./context/GovernorateContext"; // 🌍 نظام المحافظات
import { geolocationManager } from "./utils/GeolocationManager";
import { supabase } from "./lib/supabase";
import { isDeveloperLevel, canAccessHR } from "./utils/permissions";
import { initializeOneSignal } from './services/notifications';
import { ErrorBoundary } from './components/common/ErrorBoundary';

// Lazy Loading
const Dashboard = lazy(() => import("./pages/Dashboard").then(m => ({ default: m.Dashboard })));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard").then(m => ({ default: m.AdminDashboard })));
const HRDashboard = lazy(() => import("./pages/HRDashboard").then(m => ({ default: m.HRDashboard })));
const VisitorDashboard = lazy(() => import("./pages/VisitorDashboard").then(m => ({ default: m.VisitorDashboard })));
const Login = lazy(() => import("./pages/Login").then(m => ({ default: m.Login })));
const GovernorateSelection = lazy(() => import("./pages/GovernorateSelection").then(m => ({ default: m.GovernorateSelection })));
const SplashScreen = lazy(() => import("./pages/SplashScreen").then(m => ({ default: m.SplashScreen })));
const RequestsPage = lazy(() => import("./features/requests/RequestsPage"));
const LeaveRequestPage = lazy(() => import("./features/requests/pages/LeaveRequestPage"));
const PromotionCoursesPage = lazy(() => import("./features/promotion/PromotionCoursesPage").then(m => ({ default: m.PromotionCoursesPage })));
const SummerTrainingPage = lazy(() => import("./features/training/components/SummerTrainingPage").then(m => ({ default: m.SummerTrainingPage })));
const CapacitiesIframe = lazy(() => import("./components/admin/dashboard/CapacitiesIframe").then(m => ({ default: m.CapacitiesIframe })));
const NotFound = lazy(() => import("./pages/NotFound").then(m => ({ default: m.NotFound })));
const AttendanceDashboard = lazy(() => import("./features/attendance").then(m => ({ default: m.AttendanceDashboard })));
const IncentivesTabContent = lazy(() => import("./components/features/IncentivesTabContent").then(m => ({ default: m.IncentivesTabContent })));
const FloatingAudioPlayer = lazy(() => import("./components/features/FloatingAudioPlayer").then(m => ({ default: m.FloatingAudioPlayer })));
const GlobalElements = lazy(() => import("./components/layout/GlobalElements").then(m => ({ default: m.GlobalElements })));
const KioskPage = lazy(() => import("./features/kiosk/KioskPage").then(m => ({ default: m.KioskPage })));
const PublicContinuityVerifyPage = lazy(() => import("./features/hr/components/PublicContinuityVerifyPage").then(m => ({ default: m.PublicContinuityVerifyPage })));

// Loading Component
const LoadingScreen = () => (
  <div className="min-h-screen bg-background flex items-center justify-center transition-colors duration-300">
    <div className="text-center">
      <Loader2 className="w-12 h-12 animate-spin text-brand-green mx-auto mb-4" />
      <p className="text-muted-foreground text-sm font-tajawal">جاري التحميل...</p>
    </div>
  </div>
);

interface AppContentProps {
  showSplash: boolean;
  onSplashComplete: () => void;
}

const AppContent = ({ showSplash, onSplashComplete }: AppContentProps) => {
  const { user, loading, logout } = useAuth();
  const { activeGovernorate, setActiveGovernorate } = useGovernorate();
  const location = useLocation();



  const [adminViewMode, setAdminViewMode] = useState<'admin' | 'user' | 'capacities' | 'promotion' | 'training' | 'user_incentives' | 'attendance' | 'hr' | null>(() => {
    const searchMode = new URLSearchParams(location.search).get('mode') as any;
    if (searchMode) return searchMode;
    const stateMode = (location.state as any)?.adminViewMode;
    if (stateMode) return stateMode;
    return localStorage.getItem('adminViewMode') as 'admin' | 'user' | null;
  });

  // الاستماع لتغيير وضع العرض من الأحداث العامة ومعلمات الرابط
  useEffect(() => {
    const searchMode = new URLSearchParams(location.search).get('mode') as any;
    const stateMode = (location.state as any)?.adminViewMode;
    if (searchMode) {
      setAdminViewMode(searchMode);
    } else if (stateMode) {
      setAdminViewMode(stateMode);
    }
  }, [location.search, location.state]);

  useEffect(() => {
    const handleSwitchMode = (e: any) => {
      if (e.detail?.mode) {
        setAdminViewMode(e.detail.mode);
      }
    };
    window.addEventListener('switch_admin_view_mode', handleSwitchMode);
    return () => window.removeEventListener('switch_admin_view_mode', handleSwitchMode);
  }, []);

  // ── فحص استحقاق "قسم تجهيز خدمات المعلوماتية" ───────────────────────
  // المعرف الثابت لقسم "تجهيز خدمات المعلوماتية" من seed_departments.sql
  const CAPACITIES_DEPT_ID = '33333333-2222-2222-2222-222222222222';

  const [hasCapacities, setHasCapacities] = useState(false);

  useEffect(() => {
    if (!user) {
      setHasCapacities(false);
      return;
    }

    // 1. فحص صريح: إذا كان لديه صلاحية السعات مباشرة أو مشرف عام/مطور
    const isUserAdmin = user.role === 'admin';
    if (
      user.has_capacities_access || 
      (isUserAdmin && (isDeveloperLevel(user.admin_role) || user.admin_role === 'general' || user.admin_role === 'capacities'))
    ) {
      setHasCapacities(true);
      return;
    }

    // 2. فحص تلقائي: هل ينتمي لقسم تجهيز خدمات المعلوماتية أو أقسامه الفرعية؟
    if (!user.department_id) {
      setHasCapacities(false);
      return;
    }

    const checkDepartment = async () => {
      if (!user.department_id) {
          setHasCapacities(false);
          return;
      }
      try {
        // جلب القسم الحالي للموظف
        const { data: dept } = await supabase
          .from('departments')
          .select('id, parent_id')
          .eq('id', user.department_id)
          .maybeSingle();

        if (dept) {
          // القسم نفسه أو القسم الأب هو "تجهيز خدمات المعلوماتية"
          const isEligible =
            dept.id === CAPACITIES_DEPT_ID ||
            dept.parent_id === CAPACITIES_DEPT_ID;
          setHasCapacities(isEligible);
        }
      } catch (err) {
        console.error('فحص استحقاق السعات:', err);
      }
    };

    checkDepartment();
  }, [user]);

  // Reset view mode when user logs out
  useEffect(() => {
    if (!user) {
      setAdminViewMode(null);
      localStorage.removeItem('adminViewMode');
    }
  }, [user]);

  // الاستماع لرسالة تسجيل الخروج من iframe السعات — خروج كامل من التطبيق
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'capacities-logout') {
        logout();
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [logout]);

  // إدارة Geolocation: إيقاف التتبع عند تبديل التبويبة لضمان الخصوصية وتوفير الموارد
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        geolocationManager.clearAllWatches();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // Persist view mode choice (لا نحفظ capacities/promotion/training/user_incentives/attendance لأنهما وضع مؤقت)
  useEffect(() => {
    if (adminViewMode) {
      if (!['capacities', 'promotion', 'training', 'user_incentives', 'attendance', 'hr'].includes(adminViewMode)) {
        localStorage.setItem('adminViewMode', adminViewMode);
      }
    } else {
      localStorage.removeItem('adminViewMode');
    }
  }, [adminViewMode]);

  const isBiometricOnly = Boolean(
    (user?.admin_role === 'biometric' || user?.admin_role === 'attendance_supervisor' || user?.username === 'attend') &&
    user?.admin_role !== 'general' &&
    !isDeveloperLevel(user?.admin_role)
  );

  useEffect(() => {
    if (isBiometricOnly && adminViewMode === 'admin') {
      setAdminViewMode('user');
      localStorage.setItem('adminViewMode', 'user');
    }
  }, [isBiometricOnly, adminViewMode]);


  // إظهار شاشة التحميل فقط عند عدم توفر بيانات مستخدم مخزنة مسبقاً
  if (loading) return <LoadingScreen />;

  // ── عرض الشاشة الافتتاحية (مرة واحدة لكل جلسة — لجميع الحالات) ──
  if (showSplash) {
    return <SplashScreen onComplete={onSplashComplete} />;
  }

  // إذا لم يكن هناك مستخدم مسجل: عرض واجهة اختيار المحافظة أو شاشة الدخول للمحافظة المحددة
  if (!user) {
    if (!activeGovernorate) {
      return <GovernorateSelection onSelect={() => {}} />;
    }
    return <Login onBack={() => setActiveGovernorate('')} />;
  }

  // ── توجيه المستخدم حسب الصلاحيات (للمستخدمين المسجلين فقط) ──
  const isAdmin = user.role === 'admin';
  const hasHR = canAccessHR(user);
  const needsRoleSelection = true; // All users now see the Welcome Dashboard

  if (user.role === 'visitor') {
    return <VisitorDashboard />;
  }

  if (needsRoleSelection) {
    // مستوى الإشراف (الإعلام): لا يحتاج شاشة اختيار الأدوار بل يدخل مباشرة إلى لوحة الموظف (حيث تتوفر له تبويبة إشراف)
    if (user?.admin_role === 'media' && !adminViewMode) {
      return <Dashboard />;
    }

    // إذا لم يختر المستخدم وضع الدخول بعد: عرض شاشة اختيار الأدوار بجميع بطاقاتها
    if (!adminViewMode) {
      return <AdminRoleSelector onSelect={setAdminViewMode as any} hasCapacities={hasCapacities} hasHR={hasHR} />;
    }
    // عرض واجهة السعات كـ iframe داخلي
    if (adminViewMode === 'capacities') {
      return <CapacitiesIframe onBack={() => setAdminViewMode(null)} />;
    }
    // عرض واجهة دورات الترفيع
    if (adminViewMode === 'promotion') {
      return (
        <ErrorBoundary onReset={() => setAdminViewMode(null)} resetText="العودة للصفحة الرئيسية" fallbackTitle="حدث خطأ في واجهة دورات الترفيع">
          <PromotionCoursesPage onBack={() => setAdminViewMode(null)} />
        </ErrorBoundary>
      );
    }
    // عرض واجهة التدريب الصيفي
    if (adminViewMode === 'training') {
       return (
         <ErrorBoundary onReset={() => setAdminViewMode(null)} resetText="العودة للصفحة الرئيسية" fallbackTitle="حدث خطأ في واجهة التدريب الصيفي">
           <SummerTrainingPage onBack={() => setAdminViewMode(null)} />
         </ErrorBoundary>
       );
    }
    // عرض الحوافز المستقلة لجميع المستخدمين
    if (adminViewMode === 'user_incentives') {
       return (
         <div className="pt-2 px-2 sm:px-4 relative max-w-5xl mx-auto pb-[calc(7.25rem+env(safe-area-inset-bottom,0px))] md:pb-[calc(8rem+env(safe-area-inset-bottom,0px))] font-tajawal">
             <IncentivesTabContent isAdminView={false} onBack={() => setAdminViewMode(null)} />
         </div>
       );
    }
    // عرض الحضور والانصراف لجميع المستخدمين
    if (adminViewMode === 'attendance') {
       return (
         <div className="pt-2 px-2 sm:px-4 relative max-w-5xl mx-auto pb-[calc(7.25rem+env(safe-area-inset-bottom,0px))] md:pb-[calc(8rem+env(safe-area-inset-bottom,0px))] font-tajawal">
             <AttendanceDashboard employeeId={user.id} onBack={() => setAdminViewMode(null)} />
         </div>
       );
    }
    // عرض واجهة الموارد البشرية
    if (adminViewMode === 'hr') {
      return (
        <ErrorBoundary onReset={() => setAdminViewMode(null)} resetText="العودة للصفحة الرئيسية" fallbackTitle="حدث خطأ في واجهة الموارد البشرية">
          <HRDashboard onBack={() => setAdminViewMode(null)} />
        </ErrorBoundary>
      );
    }
    // عرض الواجهة المختارة
    if (adminViewMode === 'user') return <Dashboard onBack={() => setAdminViewMode(null)} />;
    if (adminViewMode === 'admin' && isAdmin) return <AdminDashboard onBack={() => setAdminViewMode(null)} />;
    // fallback
    return <Dashboard />;
  }

  return <Dashboard />;
};

const ChatLayout = lazy(() => import("./components/chat/ChatLayout").then(m => ({ default: m.ChatLayout })));

// Protected Routes logic
const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user) return <Login />;
  return <>{children}</>;
};

function App() {
  const location = useLocation();
  const [showSplash, setShowSplash] = useState(() => {
    return sessionStorage.getItem('splashShown') !== 'true';
  });

  const handleSplashComplete = useCallback(() => {
    sessionStorage.setItem('splashShown', 'true');
    setShowSplash(false);
  }, []);

  // منع ظهور الفوتر والعناصر العائمة أثناء عرض شاشة البداية تماماً
  const isSplashRoute = location.pathname === '/' || location.pathname === '/login';
  const hideGlobalChrome = showSplash && isSplashRoute;

  useEffect(() => {
    initializeOneSignal();
  }, []);

  return (
    <ErrorBoundary>
      <div dir="rtl">
        <AuthProvider>
          <GovernorateProvider>
          <SnapshotProvider>
          <AudioProvider>
            <ChatProvider>
              <CallProvider> {/* ✨ نظام المكالمات أصبح نشطاً الآن */}
                <KnowledgeProvider>
                  <Toaster position="top-center" reverseOrder={false} />
                  <Suspense fallback={<LoadingScreen />}>
                    <Routes>
                      <Route path="/chat" element={<ProtectedRoute><ChatLayout /></ProtectedRoute>}>
                        <Route path=":conversationId" element={null} />
                      </Route>
                      <Route path="/requests/leave" element={<ProtectedRoute><LeaveRequestPage /></ProtectedRoute>} />
                      <Route path="/requests" element={<ProtectedRoute><RequestsPage /></ProtectedRoute>} />
                      <Route path="/" element={<AppContent showSplash={showSplash} onSplashComplete={handleSplashComplete} />} />
                      <Route path="/login" element={<AppContent showSplash={showSplash} onSplashComplete={handleSplashComplete} />} />
                      {/* البصمة البايومترية العامة — مسار عام بلا تسجيل دخول (جلسة خدمة مرمّزة) */}
                      <Route path="/kiosk" element={<KioskPage />} />
                      <Route path="/kiosk/*" element={<KioskPage />} />
                      <Route path="/kiosk/index.html" element={<KioskPage />} />
                      {/* التحقق الرقمي من صحة صدور الوثائق — مسار عام عبر QR Code بلا تسجيل دخول */}
                      <Route path="/verify/continuity/:id" element={<PublicContinuityVerifyPage />} />
                      <Route path="/*" element={<NotFound />} />
                    </Routes>
                    {!hideGlobalChrome && <FloatingAudioPlayer />}
                    {!hideGlobalChrome && <GlobalElements />}
                  </Suspense>
                </KnowledgeProvider>
              </CallProvider>
            </ChatProvider>
          </AudioProvider>
          </SnapshotProvider>
          </GovernorateProvider>
        </AuthProvider>
      </div>
    </ErrorBoundary>
  );
}

export default App;

