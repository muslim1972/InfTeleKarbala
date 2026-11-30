import { useRef, useState, useEffect } from "react";
import { motion } from "framer-motion";
import { cn } from "../../lib/utils";
import { Wallet, FileText, PieChart, ChevronRight, ChevronLeft, ClipboardList, Music, GraduationCap, Fingerprint, BarChart3, ShieldCheck, Network, Briefcase, UserCog, Building2, Shield } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { supabase } from "../../lib/supabase";
import toast from "react-hot-toast";
import { isDeveloperLevel, canAccessBiometricAdmin, canAccessHR } from "../../utils/permissions";

export type UserDashboardTab = 'attendance_checkin' | 'financial' | 'administrative' | 'polls' | 'requests' | 'incentives' | 'training_courses' | 'audio' | 'knowledge' | 'supervision' | 'capacities' | 'hr_system' | 'manage_employees' | 'departments' | 'supervisors' | 'attendance_admin' | 'attendance_stats';

interface TabSystemProps {
    activeTab: UserDashboardTab;
    onTabChange: (tab: UserDashboardTab) => void;
}

export const TabSystem = ({ activeTab, onTabChange }: TabSystemProps) => {
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const [showLeftArrow, setShowLeftArrow] = useState(false);
    const [showRightArrow, setShowRightArrow] = useState(false);
    const { user } = useAuth();
    const isAdmin = user?.role === 'admin';
    const isDeveloper = isDeveloperLevel(user?.admin_role);

    // التحقق المباشر من إعداد التفعيل الشامل للمحافظة
    const [isGovAllEnabled, setIsGovAllEnabled] = useState(false);

    useEffect(() => {
        if (!user || user.can_view_requests) return;
        const gov = user.governorate || 'karbala';
        
        const checkGovSetting = async () => {
            try {
                const { data } = await supabase
                    .from('app_settings')
                    .select('value')
                    .eq('key', `requests_tab_all_enabled_${gov}`)
                    .maybeSingle();

                if (data?.value?.enabled) {
                    setIsGovAllEnabled(true);
                }
            } catch (err) {
                // Ignore silent check errors
            }
        };

        checkGovSetting();
    }, [user?.governorate, user?.can_view_requests]);

    const isBiometricOnly = Boolean(
        (user?.admin_role === 'biometric' || user?.admin_role === 'attendance_supervisor' || user?.username === 'attend') &&
        user?.admin_role !== 'general' &&
        !isDeveloperLevel(user?.admin_role)
    );

    const hasAdminDashboard = isAdmin && !isBiometricOnly;

    const isSpecialAccount = Boolean(
        user?.full_name?.includes('تجريبي 2') ||
        user?.full_name?.includes('مستخدم تجريبي') ||
        user?.username?.includes('تجريبي 2') ||
        user?.username?.includes('مستخدم تجريبي') ||
        user?.username === 'test2' ||
        user?.username === 'test' ||
        user?.full_name?.includes('مسلم عقيل') ||
        user?.full_name?.includes('مسلم قيل')
    );

    // تبويبة تدريب ودورات تظهر في واجهة المستخدم فقط لمن لا يملك بطاقة إشراف ولكنه مخوّل بالترفيع أو التدريب
    const canSeeUserTrainingCourses = Boolean(
        !hasAdminDashboard && (
            user?.can_access_promotion === true ||
            user?.is_promotion_lecturer === true ||
            user?.is_training_supervisor === true
        )
    );

    const isRequestsAllowed =
        isAdmin ||
        isDeveloper ||
        Boolean(user?.can_view_requests) ||
        isGovAllEnabled ||
        isSpecialAccount;

    // تبويبة إدارة البصمة تظهر حصراً للأصناف الأربعة المعتمدة:
    // (مشرف عام general، مطور developer، مشرف بصمة biometric/attend، ومن له checkbox في تبويبة المشرفون has_attendance_access)
    const canAccessBiometricTab = canAccessBiometricAdmin(user);

    // التحقق من صلاحية الإشراف لمسؤولي التشكيلات وبدلائهم
    const [canAccessSupervision, setCanAccessSupervision] = useState(false);

    useEffect(() => {
        if (!user?.id) return;
        let isMounted = true;
        const checkSupervisorRole = async () => {
            try {
                const { count } = await supabase
                    .from('departments')
                    .select('id', { count: 'exact', head: true })
                    .or(`manager_id.eq.${user.id},deputy_manager_id.eq.${user.id}`);
                
                if (isMounted && count && count > 0) {
                    setCanAccessSupervision(true);
                }
            } catch (err) {
                // Ignore silent check errors
            }
        };
        checkSupervisorRole();
        return () => { isMounted = false; };
    }, [user?.id]);

    // فحص استحقاق "قسم تجهيز خدمات المعلوماتية"
    const [hasCapacities, setHasCapacities] = useState(false);

    useEffect(() => {
        if (!user) {
            setHasCapacities(false);
            return;
        }

        // 1. فحص فوري: المشرف العام أو المطور أو مشرف السعات أو من لديه checkbox السعات في المشرفون/البيانات الأساسية
        if (
            user.has_capacities_access === true ||
            (isAdmin && (isDeveloper || user.admin_role === 'general' || user.admin_role === 'capacities'))
        ) {
            setHasCapacities(true);
            return;
        }

        // 2. فحص الهيكلية: هل ينتمي الموظف لقسم تجهيز خدمات المعلوماتية أو إحدى شعبه؟
        if (!user.department_id) {
            setHasCapacities(false);
            return;
        }

        let isMounted = true;
        const checkDepartment = async () => {
            try {
                const { data: dept } = await supabase
                    .from('departments')
                    .select('id, name, parent_id')
                    .eq('id', user.department_id)
                    .maybeSingle();

                if (!isMounted || !dept) return;

                if (
                    dept.id === '33333333-2222-2222-2222-222222222222' ||
                    dept.parent_id === '33333333-2222-2222-2222-222222222222' ||
                    (dept.name && dept.name.includes('تجهيز خدمات المعلوماتية'))
                ) {
                    setHasCapacities(true);
                    return;
                }

                if (dept.parent_id) {
                    const { data: parentDept } = await supabase
                        .from('departments')
                        .select('id, name')
                        .eq('id', dept.parent_id)
                        .maybeSingle();

                    if (isMounted && parentDept) {
                        if (
                            parentDept.id === '33333333-2222-2222-2222-222222222222' ||
                            (parentDept.name && parentDept.name.includes('تجهيز خدمات المعلوماتية'))
                        ) {
                            setHasCapacities(true);
                        }
                    }
                }
            } catch (err) {
                console.error('فحص استحقاق قسم السعات:', err);
            }
        };

        checkDepartment();
        return () => { isMounted = false; };
    }, [user, isAdmin, isDeveloper]);

    // فحص استحقاق إدارة الموارد البشرية (مشرف عام، مطور، مشرف HR، والمخوّلون)
    const canAccessHRSystem = Boolean(
        (isAdmin && (isDeveloper || user?.admin_role === 'general' || user?.admin_role === 'hr')) ||
        canAccessHR(user)
    );

    // 1. صلاحية إدارة الموظفين (المطور، المشرف العام، مشرف HR فقط)
    const canAccessManageEmployees = Boolean(
        isAdmin && (isDeveloper || user?.admin_role === 'general' || user?.admin_role === 'hr')
    );

    // 2. صلاحية الهيكلية الإدارية (المطور، المشرف العام، مشرف HR فقط)
    const canAccessDepartments = Boolean(
        isAdmin && (isDeveloper || user?.admin_role === 'general' || user?.admin_role === 'hr')
    );

    // 3. صلاحية المشرفون (المطور، المشرف العام فقط — لا يدخلها مشرف HR)
    const canAccessSupervisors = Boolean(
        isAdmin && (isDeveloper || user?.admin_role === 'general')
    );

    // 4. صلاحية تدريب ودورات (المطور، المشرف العام، مشرف HR، أو من لديه صلاحية تدريب سابقة)
    const canAccessAdminTraining = Boolean(
        isAdmin && (isDeveloper || user?.admin_role === 'general' || user?.admin_role === 'hr')
    );
    const canShowTraining = canAccessAdminTraining || canSeeUserTrainingCourses;

    const tabs = [
        { id: 'attendance_checkin', label: 'تثبيت البصمة', icon: Fingerprint },
        { id: 'administrative', label: 'الموارد البشرية', icon: FileText },
        { id: 'financial', label: 'المالية', icon: Wallet },
        { id: 'polls', label: 'الاعلام', icon: PieChart },
        { id: 'requests', label: 'الطلبات', icon: ClipboardList },
        { id: 'knowledge', label: 'عزز معلوماتك', icon: GraduationCap },
        { id: 'audio', label: 'القرآن الكريم', icon: Music },
        ...((canAccessSupervision || isAdmin || isDeveloper) ? [
            { id: 'supervision', label: 'إشراف', icon: ShieldCheck }
        ] as const : []),
        ...(hasCapacities ? [
            { id: 'capacities', label: 'قسم تجهيز خدمات المعلوماتية', icon: Network }
        ] as const : []),
        ...(canAccessHRSystem ? [
            { id: 'hr_system', label: 'إدارة الموارد البشرية', icon: Briefcase }
        ] as const : []),
        ...(canAccessManageEmployees ? [
            { id: 'manage_employees', label: 'إدارة الموظفين', icon: UserCog }
        ] as const : []),
        ...(canAccessDepartments ? [
            { id: 'departments', label: 'الهيكلية الإدارية', icon: Building2 }
        ] as const : []),
        ...(canAccessSupervisors ? [
            { id: 'supervisors', label: 'المشرفون', icon: Shield }
        ] as const : []),
        ...(canShowTraining ? [
            { id: 'training_courses', label: 'تدريب ودورات', icon: GraduationCap }
        ] as const : []),
        ...(canAccessBiometricTab ? [
            { id: 'attendance_admin', label: 'إدارة البصمة', icon: Fingerprint },
            { id: 'attendance_stats', label: 'الإحصاءات', icon: BarChart3 }
        ] as const : [])
    ] as const;

    const checkScroll = () => {
        if (scrollContainerRef.current) {
            const { scrollLeft, scrollWidth, clientWidth } = scrollContainerRef.current;
            const scrollableWidth = scrollWidth - clientWidth;

            if (scrollableWidth <= 0) {
                setShowLeftArrow(false);
                setShowRightArrow(false);
                return;
            }

            const current = scrollLeft;
            const isRTL = window.getComputedStyle(scrollContainerRef.current).direction === 'rtl';

            if (isRTL) {
                const absCurrent = Math.abs(current);
                setShowRightArrow(absCurrent > 1);
                setShowLeftArrow(absCurrent < scrollableWidth - 1);
            } else {
                setShowLeftArrow(current > 1);
                setShowRightArrow(current < scrollableWidth - 1);
            }
        }
    };

    useEffect(() => {
        checkScroll();
        window.addEventListener("resize", checkScroll);
        return () => window.removeEventListener("resize", checkScroll);
    }, []);

    const scroll = (direction: "left" | "right") => {
        if (scrollContainerRef.current) {
            const scrollAmount = 150;
            const alignDirection = direction === "left" ? -scrollAmount : scrollAmount;

            scrollContainerRef.current.scrollBy({
                left: alignDirection,
                behavior: "smooth",
            });
        }
    };

    return (
        <div className="relative flex items-center group w-full">
            {/* Right Arrow (Visual Right) */}
            {showRightArrow && (
                <div className="absolute right-0 z-20 h-full flex items-center pr-1 pointer-events-none">
                    <button
                        onClick={(e) => { e.preventDefault(); scroll("right"); }}
                        className="w-8 h-8 rounded-full bg-white/90 dark:bg-slate-800/90 shadow-md border border-slate-200 dark:border-slate-700 flex items-center justify-center text-red-600 animate-blink-red hover:bg-white dark:hover:bg-slate-800 transition-all pointer-events-auto active:scale-90"
                    >
                        <ChevronRight className="w-5 h-5" strokeWidth={3} />
                    </button>
                </div>
            )}

            <div
                ref={scrollContainerRef}
                className="relative flex gap-1 p-1 bg-muted/80 backdrop-blur-xl rounded-xl border border-white/10 dark:border-white/5 shadow-lg w-full ring-1 ring-black/5 dark:ring-white/5 overflow-x-auto scrollbar-hide"
                onScroll={checkScroll}
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
                {tabs.map((tab) => {
                    const isActive = activeTab === tab.id;
                    const Icon = tab.icon;

                    return (
                        <button
                            key={tab.id}
                            onClick={() => {
                                if (tab.id === 'requests' && !isRequestsAllowed) {
                                    toast('ستضاف هذه الميزة قريباً ... بإذن الله', { icon: '🚧' });
                                    return;
                                }
                                onTabChange(tab.id as any);
                            }}
                            className={cn(
                                "relative flex-1 min-w-[100px] flex items-center justify-center gap-2 py-3 px-3 text-sm font-bold rounded-lg transition-all duration-300 z-0 overflow-hidden shrink-0",
                                isActive
                                    ? "text-white shadow-md animate-in zoom-in-95 duration-200"
                                    : "text-muted-foreground hover:text-foreground hover:bg-white/10 dark:hover:bg-white/5"
                            )}
                        >
                            {isActive && (
                                <motion.div
                                    layoutId="activeTab"
                                    className="absolute inset-0 bg-gradient-to-r from-brand-green to-brand-green-dark shadow-[0_0_20px_rgba(34,197,94,0.4)] rounded-lg -z-10"
                                    transition={{ type: "spring", bounce: 0.25, duration: 0.6 }}
                                >
                                    {/* Shiny Overlay Effect */}
                                    <div className="absolute inset-0 bg-gradient-to-tr from-white/20 to-transparent opacity-50" />
                                </motion.div>
                            )}
                            <Icon className={cn("w-4 h-4 transition-transform", isActive && "scale-110")} />
                            <span className="relative z-10">{tab.label}</span>
                        </button>
                    );
                })}
                {/* Spacer to allow scrolling to the very end if needed */}
                <div className="w-1 shrink-0" />
            </div>

            {/* Left Arrow (Visual Left) */}
            {showLeftArrow && (
                <div className="absolute left-0 z-20 h-full flex items-center pl-1 pointer-events-none">
                    <button
                        onClick={(e) => { e.preventDefault(); scroll("left"); }}
                        className="w-8 h-8 rounded-full bg-white/90 dark:bg-slate-800/90 shadow-md border border-slate-200 dark:border-slate-700 flex items-center justify-center text-red-600 animate-blink-red hover:bg-white dark:hover:bg-slate-800 transition-all pointer-events-auto active:scale-90"
                    >
                        <ChevronLeft className="w-5 h-5" strokeWidth={3} />
                    </button>
                </div>
            )}
        </div>
    );
};
