import { useState, useEffect, Suspense, lazy } from "react";
import { createPortal } from "react-dom";
import { useSearchParams, useLocation } from "react-router-dom";
import { Layout } from "../components/layout/Layout";
import { TabSystem, type UserDashboardTab } from "../components/features/TabSystem";
import { MediaTabContent } from "../components/features/MediaTabContent";
import { RequestsTabContent } from "../features/requests/components/RequestsTabContent";
import { AudioHub } from "../components/features/AudioHub";
import { FinancialTabContent } from "../components/features/FinancialTabContent";
import { AdministrativeTabContent } from "../components/features/AdministrativeTabContent";
import { KnowledgeTabContent } from "../components/features/knowledge/KnowledgeTabContent";
import { EmployeeSearch } from "../components/shared/EmployeeSearch";
import { useDashboardData } from "../hooks/useDashboardData";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";
import { isDeveloperLevel } from "../utils/permissions";
import { supabase } from "../lib/supabase";
import { Loader2, User, Activity, Scissors, Clock, Search, X } from "lucide-react";
import { cn } from "../lib/utils";

const AttendanceAdminSettings = lazy(() => import("../features/attendance").then(m => ({ default: m.AttendanceAdminSettings })));
const AttendanceDashboard = lazy(() => import("../features/attendance").then(m => ({ default: m.AttendanceDashboard })));
const TabAdminStats = lazy(() => import("../components/admin/dashboard/TabAdminStats").then(m => ({ default: m.TabAdminStats })));
const IncentivesTabContent = lazy(() => import("../components/features/IncentivesTabContent").then(m => ({ default: m.IncentivesTabContent })));
const TrainingAndPromotionHub = lazy(() => import("../features/training/components/TrainingAndPromotionHub").then(m => ({ default: m.TrainingAndPromotionHub })));
const CapacitiesIframe = lazy(() => import("../components/admin/dashboard/CapacitiesIframe").then(m => ({ default: m.CapacitiesIframe })));
const HRDashboard = lazy(() => import("./HRDashboard").then(m => ({ default: m.HRDashboard })));
const EmployeesManagementHub = lazy(() => import("../components/admin/dashboard/EmployeesManagementHub").then(m => ({ default: m.EmployeesManagementHub })));
const DepartmentsManager = lazy(() => import("../components/admin/DepartmentsManager").then(m => ({ default: m.DepartmentsManager })));
const SupervisorsHub = lazy(() => import("../components/admin/SupervisorsHub").then(m => ({ default: m.SupervisorsHub })));

export const Dashboard = ({ onBack }: { onBack?: () => void }) => {
    const { user } = useAuth();
    const { theme } = useTheme();
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();

    const isBiometricOnly = Boolean(
        (user?.admin_role === 'biometric' || user?.admin_role === 'attendance_supervisor' || user?.username === 'attend') &&
        user?.admin_role !== 'general' &&
        !isDeveloperLevel(user?.admin_role)
    );

    const isAdminSupervisor = Boolean(
        user?.role === 'admin' && (
            isDeveloperLevel(user?.admin_role) ||
            user?.admin_role === 'general' ||
            user?.admin_role === 'hr'
        )
    );

    const allowedTabs = [
        'attendance_checkin', 'financial', 'administrative', 'polls', 'requests', 'incentives', 
        'training_courses', 'audio', 'knowledge', 'capacities', 'hr_system', 
        'manage_employees', 'departments', 'supervisors', 'attendance_admin', 'attendance_stats'
    ];

    const [activeTab, setActiveTab] = useState<UserDashboardTab>(() => {
        const urlTab = new URLSearchParams(window.location.search).get('tab');
        const stateTab = (location.state as any)?.tab;
        const target = urlTab || stateTab;
        if (target && allowedTabs.includes(target)) {
            return target as any;
        }
        if (isBiometricOnly) {
            return 'attendance_admin';
        }
        return 'administrative';
    });

    const {
        financialData, loading, departmentInfo,
        openSection, toggleSection,
        adminData, currentYearRecord,
        expandedDetail, handleDetailClick, detailLoading, detailItems,
        leavesList, selectedLeave, setSelectedLeave
    } = useDashboardData(activeTab);

    // Handle initial tab from URL or navigation state
    useEffect(() => {
        const urlTab = searchParams.get('tab');
        const stateTab = (location.state as any)?.tab;
        const targetTab = urlTab || stateTab;
        if (targetTab && allowedTabs.includes(targetTab)) {
            queueMicrotask(() => {
                setActiveTab(prev => (prev !== targetTab ? (targetTab as any) : prev));
            });
            if (urlTab) {
                searchParams.delete('tab');
                setSearchParams(searchParams, { replace: true });
            }
        }
    }, [searchParams, setSearchParams, location.state]);

    // Handle tab switching via custom events
    useEffect(() => {
        const handleSwitchTab = (e: any) => {
            if (e.detail?.tab && allowedTabs.includes(e.detail.tab)) {
                setActiveTab(e.detail.tab);
                window.scrollTo({ top: 0, behavior: 'instant' });
            }
        };
        window.addEventListener('switch_dashboard_tab', handleSwitchTab);
        
        const handleNavigateToRequests = () => {
            setActiveTab('requests');
            window.scrollTo({ top: 0, behavior: 'instant' });
        };
        window.addEventListener('navigate_to_user_requests', handleNavigateToRequests);

        return () => {
            window.removeEventListener('switch_dashboard_tab', handleSwitchTab);
            window.removeEventListener('navigate_to_user_requests', handleNavigateToRequests);
        };
    }, []);

    // Scroll to top when switching tabs
    useEffect(() => {
        window.scrollTo({ top: 0, behavior: 'instant' });
    }, [activeTab]);

    // التحقق من صلاحية إدارة دوام الكادر (مسؤولو وبدلاء التشكيلات الإدارية، المشرف العام، المطور، ومشرف HR)
    const [canAccessDutyRoster, setCanAccessDutyRoster] = useState(false);

    useEffect(() => {
        if (!user?.id) return;
        if (user.role === 'admin' && (isDeveloperLevel(user.admin_role) || user.admin_role === 'general' || user.admin_role === 'hr')) {
            setCanAccessDutyRoster(true);
            return;
        }
        let isMounted = true;
        const checkSupervisorRole = async () => {
            try {
                const { count } = await supabase
                    .from('departments')
                    .select('id', { count: 'exact', head: true })
                    .or(`manager_id.eq.${user.id},deputy_manager_id.eq.${user.id}`);

                if (isMounted && count && count > 0) {
                    setCanAccessDutyRoster(true);
                }
            } catch (err) {
                // Ignore silent check errors
            }
        };
        checkSupervisorRole();
        return () => { isMounted = false; };
    }, [user?.id, user?.role, user?.admin_role]);

    // صلاحية استخدام المكبرة للبحث السريع: المشرف العام، المطور، مشرف HR، ومسؤولو التشكيلات الإدارية
    const canUseGlobalSearch = Boolean(
        (user?.role === 'admin' && (
            isDeveloperLevel(user?.admin_role) ||
            user?.admin_role === 'general' ||
            user?.admin_role === 'hr' ||
            user?.admin_role === 'it_supervisor'
        )) ||
        user?.full_name?.includes('مسلم عقيل') ||
        user?.full_name?.includes('مسلم قيل') ||
        canAccessDutyRoster
    );
    const [showFloatingSearch, setShowFloatingSearch] = useState(false);

    const [activeAdminSubTab, setActiveAdminSubTab] = useState<'basic' | 'movements' | 'leaves' | 'duty_roster'>('basic');

    const handleSelectAdminSubTab = (subTab: 'basic' | 'movements' | 'leaves' | 'duty_roster') => {
        setActiveAdminSubTab(subTab);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const headerContent = (
        <div className="flex flex-col gap-2 w-full">
            <TabSystem activeTab={activeTab} onTabChange={setActiveTab} />
        </div>
    );

    const adminStickySubHeader = activeTab === 'administrative' ? (
        <div className={cn(
            "grid gap-1.5 p-1.5 rounded-2xl border backdrop-blur-xl shadow-md select-none",
            canAccessDutyRoster ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3",
            theme === 'light'
                ? "bg-white/95 border-gray-200/80 shadow-gray-200/40"
                : "bg-[#0f172a]/90 border-white/10 shadow-black/40"
        )}>
            {/* 1. المعلومات الأساسية */}
            <button
                type="button"
                onClick={() => handleSelectAdminSubTab('basic')}
                className={cn(
                    "flex items-center justify-center gap-1.5 py-2 px-1.5 rounded-xl text-[11px] sm:text-xs font-bold transition-all duration-200 active:scale-95",
                    activeAdminSubTab === 'basic'
                        ? "bg-blue-600 text-white shadow-md shadow-blue-500/25"
                        : theme === 'light'
                            ? "text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                            : "text-slate-300 hover:bg-white/5 hover:text-white"
                )}
            >
                <User className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">المعلومات الاساسية</span>
            </button>

            {/* 2. الحركات */}
            <button
                type="button"
                onClick={() => handleSelectAdminSubTab('movements')}
                className={cn(
                    "flex items-center justify-center gap-1.5 py-2 px-1.5 rounded-xl text-[11px] sm:text-xs font-bold transition-all duration-200 active:scale-95",
                    activeAdminSubTab === 'movements'
                        ? "bg-purple-600 text-white shadow-md shadow-purple-500/25"
                        : theme === 'light'
                            ? "text-slate-700 hover:bg-purple-50 hover:text-purple-700"
                            : "text-slate-300 hover:bg-white/5 hover:text-white"
                )}
            >
                <Activity className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">الحركات</span>
            </button>

            {/* 3. الإجازات */}
            <button
                type="button"
                onClick={() => handleSelectAdminSubTab('leaves')}
                className={cn(
                    "flex items-center justify-center gap-1.5 py-2 px-1.5 rounded-xl text-[11px] sm:text-xs font-bold transition-all duration-200 active:scale-95",
                    activeAdminSubTab === 'leaves'
                        ? "bg-emerald-600 text-white shadow-md shadow-emerald-500/25"
                        : theme === 'light'
                            ? "text-slate-700 hover:bg-emerald-50 hover:text-emerald-700"
                            : "text-slate-300 hover:bg-white/5 hover:text-white"
                )}
            >
                <Scissors className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">الاجازات ({currentYearRecord?.leaves_taken || 0})</span>
            </button>

            {/* 4. إدارة دوام الكادر (تظهر حصراً لمسؤولي التشكيلات الإدارية والإشراف) */}
            {canAccessDutyRoster && (
                <button
                    type="button"
                    onClick={() => handleSelectAdminSubTab('duty_roster')}
                    className={cn(
                        "flex items-center justify-center gap-1.5 py-2 px-1.5 rounded-xl text-[11px] sm:text-xs font-bold transition-all duration-200 active:scale-95",
                        activeAdminSubTab === 'duty_roster'
                            ? "bg-indigo-600 text-white shadow-md shadow-indigo-500/25"
                            : theme === 'light'
                                ? "text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                                : "text-slate-300 hover:bg-white/5 hover:text-white"
                    )}
                >
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">إدارة دوام الكادر</span>
                </button>
            )}
        </div>
    ) : undefined;

    const isBroadTab = 
        activeTab === 'attendance_checkin' || 
        activeTab === 'attendance_admin' || 
        activeTab === 'attendance_stats' || 
        activeTab === 'capacities' || 
        activeTab === 'hr_system' ||
        activeTab === 'manage_employees' ||
        activeTab === 'departments' ||
        activeTab === 'supervisors' ||
        activeTab === 'training_courses';

    return (
        <Layout headerContent={headerContent} stickySubHeader={adminStickySubHeader} headerTitle="الواجهة الرئيسية" showUserName={true} onBack={onBack}>
            <div className={cn("mx-auto relative pb-2 mt-1 sm:mt-2 bg-transparent", isBroadTab ? "w-full max-w-7xl px-1 sm:px-2" : "w-full max-w-4xl px-0.5 sm:px-2 md:px-4")}>
                {activeTab === 'attendance_checkin' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-brand-green" /></div>}>
                        <AttendanceDashboard employeeId={user?.id || ''} />
                    </Suspense>
                ) : activeTab === 'polls' ? (
                    <MediaTabContent />
                ) : activeTab === 'requests' ? (
                    <RequestsTabContent />
                ) : activeTab === 'incentives' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-brand-green" /></div>}>
                        <IncentivesTabContent isAdminView={false} />
                    </Suspense>
                ) : activeTab === 'training_courses' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-emerald-500" /></div>}>
                        <TrainingAndPromotionHub isAdminDashboard={isAdminSupervisor} />
                    </Suspense>
                ) : activeTab === 'knowledge' ? (
                    <KnowledgeTabContent />
                ) : activeTab === 'audio' ? (
                    <AudioHub />
                ) : activeTab === 'capacities' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-purple-600" /></div>}>
                        <div className="w-full h-[calc(100vh-140px)] sm:h-[calc(100vh-160px)] min-h-[550px] rounded-2xl overflow-hidden shadow-lg border border-purple-500/20 bg-background">
                            <CapacitiesIframe onBack={() => setActiveTab('attendance_checkin')} embedded />
                        </div>
                    </Suspense>
                ) : activeTab === 'hr_system' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-rose-600" /></div>}>
                        <HRDashboard embedded onBack={() => setActiveTab('attendance_checkin')} />
                    </Suspense>
                ) : activeTab === 'manage_employees' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-teal-600" /></div>}>
                        <EmployeesManagementHub />
                    </Suspense>
                ) : activeTab === 'departments' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-blue-600" /></div>}>
                        <DepartmentsManager theme={theme} />
                    </Suspense>
                ) : activeTab === 'supervisors' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-amber-600" /></div>}>
                        <SupervisorsHub theme={theme} currentUser={user} />
                    </Suspense>
                ) : activeTab === 'attendance_admin' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-blue-600" /></div>}>
                        <AttendanceAdminSettings />
                    </Suspense>
                ) : activeTab === 'attendance_stats' ? (
                    <Suspense fallback={<div className="p-12 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-blue-600" /></div>}>
                        <TabAdminStats theme={theme} />
                    </Suspense>
                ) : activeTab === 'financial' ? (
                    <FinancialTabContent 
                        user={user}
                        financialData={financialData}
                        loading={loading}
                        adminData={adminData}
                        openSection={openSection}
                        toggleSection={toggleSection}
                    />
                ) : (
                    <AdministrativeTabContent 
                        currentYearRecord={currentYearRecord}
                        expandedDetail={expandedDetail}
                        handleDetailClick={handleDetailClick as any}
                        detailLoading={detailLoading}
                        detailItems={detailItems}
                        financialData={financialData}
                        leavesList={leavesList}
                        selectedLeave={selectedLeave}
                        setSelectedLeave={setSelectedLeave}
                        user={user}
                        departmentInfo={departmentInfo}
                        openSection={openSection}
                        toggleSection={toggleSection}
                        activeSubTab={activeAdminSubTab}
                    />
                )}
            </div>

            {/* زر المكبرة العائم للبحث السريع عن موظف — بارز برتبة z-[70] ليعلو فوق كامل الترويسة وأشرطة التبويبات */}
            {canUseGlobalSearch && !showFloatingSearch && (
                <div className="fixed top-24 sm:top-28 left-2 sm:left-6 z-[70] animate-in fade-in zoom-in duration-300">
                    <button
                        type="button"
                        onClick={() => setShowFloatingSearch(true)}
                        className={cn(
                            "p-2.5 sm:p-3 rounded-2xl transition-all duration-300 shadow-xl backdrop-blur-2xl border-2 active:scale-95 flex items-center justify-center group ring-2 ring-brand-green/30",
                            theme === 'light'
                                ? "bg-white/95 border-brand-green/30 text-gray-800 hover:text-brand-green hover:border-brand-green shadow-gray-400/50"
                                : "bg-slate-900/95 border-brand-green/40 text-white hover:text-brand-yellow hover:border-brand-yellow shadow-black/80"
                        )}
                        title="البحث السريع عن موظف"
                    >
                        <Search className="w-5 h-5 transition-transform group-hover:scale-110 text-brand-green dark:text-brand-yellow" />
                    </button>
                </div>
            )}

            {/* نافذة البحث العائمة الذكية عبر Portal */}
            {canUseGlobalSearch && showFloatingSearch && typeof document !== 'undefined' && createPortal(
                <div 
                    className="fixed inset-0 z-[9990] flex items-start justify-center pt-16 sm:pt-24 px-4 bg-black/55 backdrop-blur-sm animate-in fade-in duration-200 font-tajawal"
                    onClick={() => setShowFloatingSearch(false)}
                >
                    <div 
                        role="dialog"
                        aria-modal="true"
                        aria-label="البحث السريع عن موظف"
                        className={cn(
                            "w-full max-w-lg rounded-3xl p-4 sm:p-5 shadow-2xl border space-y-4 animate-in zoom-in-95 duration-200 overflow-visible",
                            theme === 'light'
                                ? "bg-white border-gray-200 shadow-xl"
                                : "bg-slate-900 border-white/10 shadow-2xl"
                        )}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <div className="p-2 rounded-xl bg-brand-green/10 text-brand-green">
                                    <Search className="w-5 h-5" />
                                </div>
                                <div>
                                    <h3 className={cn("font-bold text-sm sm:text-base", theme === 'light' ? "text-gray-900" : "text-white")}>
                                        البحث السريع عن موظف
                                    </h3>
                                    <p className="text-[11px] text-muted-foreground">
                                        اكتب اسم الموظف أو رقمه الوظيفي للانتقال إلى ملفه مباشرة
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setShowFloatingSearch(false)}
                                className={cn(
                                    "p-1.5 rounded-xl transition-colors",
                                    theme === 'light' ? "hover:bg-gray-100 text-gray-500" : "hover:bg-white/10 text-white/60"
                                )}
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="relative overflow-visible">
                            <EmployeeSearch
                                portalClassName="z-[10000]"
                                onSelect={(sug) => {
                                    setShowFloatingSearch(false);
                                    window.dispatchEvent(new CustomEvent('admin_select_employee', { detail: sug }));
                                    setActiveTab('manage_employees');
                                }}
                                placeholder="اكتب اسم الموظف أو رقمه الوظيفي..."
                                autoFocus={true}
                                showIcon={true}
                                inputClassName={cn(
                                    "w-full border rounded-2xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green/40 transition-all",
                                    theme === 'light'
                                        ? "bg-gray-50 border-gray-200 text-black placeholder:text-gray-400"
                                        : "bg-white/5 border-white/10 text-white placeholder:text-white/40"
                                )}
                            />
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </Layout>
    );
};
