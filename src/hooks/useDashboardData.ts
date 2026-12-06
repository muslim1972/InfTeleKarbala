import { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../context/AuthContext";
import { useSnapshots } from "../context/SnapshotContext";
import { smoothScrollToId } from "./useSmoothScroll";

// كاش مشترك في الذاكرة لشجرة الأقسام (15 دقيقة) لمنع ضرب get_departments_bypass_rls في كل دخول
const DEPTS_CACHE_TTL_MS = 15 * 60 * 1000;
let cachedDepts: { fetchedAt: number; data: any[] } | null = null;
let inflightDepts: Promise<any[]> | null = null;

async function fetchDepartmentsCached(): Promise<any[]> {
    const now = Date.now();
    if (cachedDepts && now - cachedDepts.fetchedAt < DEPTS_CACHE_TTL_MS) {
        return cachedDepts.data;
    }
    if (inflightDepts) return inflightDepts;
    inflightDepts = (async () => {
        try {
            const { data } = await supabase.rpc('get_departments_bypass_rls').select('*');
            const list = data || [];
            cachedDepts = { fetchedAt: Date.now(), data: list };
            return list;
        } finally {
            inflightDepts = null;
        }
    })();
    return inflightDepts;
}

export const useDashboardData = (activeTab: string) => {
    const { user } = useAuth();
    const { isHistorical, historicalSnapshot, getHistoricalData } = useSnapshots();
    const loadedKeyRef = useRef<string | null>(null);
    
    // Data State
    const [financialData, setFinancialData] = useState<any>(null);
    const [loading, setLoading] = useState(false);
    const [departmentInfo, setDepartmentInfo] = useState({
        name: 'غير محدد',
        managerName: 'غير محدد',
        sectionName: '',
        deptName: ''
    });

    // UI State for Collapsible Sections
    const [openSection, setOpenSection] = useState<string | null>(null);

    // Admin State
    const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
    const [adminData, setAdminData] = useState<any>(null);
    const [yearlyData, setYearlyData] = useState<any[]>([]);

    // Detailed View State
    const [expandedDetail, setExpandedDetail] = useState<'thanks' | 'committees' | 'penalties' | 'leaves' | null>(null);
    const [detailItems, setDetailItems] = useState<any[]>([]);
    const [detailLoading, setDetailLoading] = useState(false);

    // Leaves Specific State
    const [leavesList, setLeavesList] = useState<any[]>([]);
    const [selectedLeave, setSelectedLeave] = useState<any>(null);

    const toggleSection = (section: string) => {
        setOpenSection(prev => {
            const newState = prev === section ? null : section;

            // Auto-scroll when opening
            if (newState) {
                smoothScrollToId(`financial-group-${section}`, 180);
            }
            return newState;
        });
    };

    // Fetch Leaves for selected year ONLY when on the administrative tab
    useEffect(() => {
        if (!user?.id || activeTab !== 'administrative') return;
        const fetchLeaves = async () => {
            const { data } = await supabase
                .from('leaves_details')
                .select('*')
                .eq('user_id', user.id)
                .eq('year', selectedYear)
                .order('start_date', { ascending: false });

            if (data) setLeavesList(data);
        };
        fetchLeaves();
        setSelectedLeave(null); // Reset selection on year change
    }, [selectedYear, user?.id, activeTab]);

    const handleDetailClick = async (type: 'thanks' | 'committees' | 'penalties' | 'leaves') => {
        if (expandedDetail === type) {
            setExpandedDetail(null);
            return;
        }

        setExpandedDetail(type);
        setDetailLoading(true);
        setDetailItems([]);

        try {
            let tableName = '';
            switch (type) {
                case 'thanks': tableName = 'thanks_details'; break;
                case 'committees': tableName = 'committees_details'; break;
                case 'penalties': tableName = 'penalties_details'; break;
                case 'leaves': tableName = 'leaves_details'; break;
            }

            const { data, error } = await supabase
                .from(tableName)
                .select('*')
                .eq('user_id', user?.id)
                .eq('year', selectedYear);

            if (error) {
                console.error("Supabase Error:", error);
                throw error;
            }

            setDetailItems(data || []);
        } catch (err) {
            console.error("Error fetching details:", err);
        } finally {
            setDetailLoading(false);
        }
    };

    // Computed Yearly Data
    const currentYearRecord = yearlyData.find(r => r.year === selectedYear) || {};

    // Fetch All Data in Parallel with Request Deduplication (محسّن للأداء وإلغاء تكرار الطلبات)
    const fetchData = useCallback(async (force = false) => {
        if (!user?.id) return;
        const currentKey = `${user.id}:${isHistorical ? historicalSnapshot?.id : 'live'}`;
        // إذا كانت البيانات محملة بالفعل لنفس المستخدم والحالة ولم يكن هناك طلب تحديث إجباري، نتفادى إعادة الطلب
        if (!force && loadedKeyRef.current === currentKey) return;

        setLoading(true);
        try {
            let finDataRaw: any = null;
            let deptsRaw: any[] = [];

            if (isHistorical && historicalSnapshot) {
                // وضع استعراض أرشيف شهر تاريخي محدد (للقراءة فقط)
                const [histResult, adminResult, yearlyResult, deptsResult] = await Promise.all([
                    getHistoricalData(user.id),
                    supabase
                        .from('administrative_summary')
                        .select('*')
                        .eq('user_id', user.id)
                        .maybeSingle(),
                    supabase
                        .from('yearly_records')
                        .select('*')
                        .eq('user_id', user.id),
                    fetchDepartmentsCached()
                ]);

                finDataRaw = histResult?.financial || null;
                if (adminResult.data) setAdminData(adminResult.data);
                if (yearlyResult.data) setYearlyData(yearlyResult.data);
                deptsRaw = deptsResult || [];
            } else {
                // الوضع الحي الافتراضي (قراءة قاعدة البيانات الحية)
                const [financialResult, adminResult, yearlyResult, deptsResult] = await Promise.all([
                    supabase
                        .from('financial_records')
                        .select('*')
                        .eq('user_id', user.id)
                        .order('updated_at', { ascending: false })
                        .limit(1)
                        .maybeSingle(),
                    supabase
                        .from('administrative_summary')
                        .select('*')
                        .eq('user_id', user.id)
                        .maybeSingle(),
                    supabase
                        .from('yearly_records')
                        .select('*')
                        .eq('user_id', user.id),
                    fetchDepartmentsCached()
                ]);

                finDataRaw = financialResult.data || null;
                if (adminResult.data) setAdminData(adminResult.data);
                if (yearlyResult.data) setYearlyData(yearlyResult.data);
                deptsRaw = deptsResult || [];
            }

            // تعيين البيانات المالية مع حساب الإجماليات للعرض
            if (finDataRaw) {
                const data = finDataRaw;

                const parseMoney = (val: any) => {
                    if (typeof val === 'number') return val;
                    if (!val) return 0;
                    const clean = String(val).replace(/,/g, '').replace(/[^\d.]/g, '');
                    const num = parseFloat(clean);
                    return isNaN(num) ? 0 : num;
                };

                const certAllow = parseMoney(data.certificate_allowance);
                const posAllow = parseMoney(data.position_allowance);
                const engAllow = parseMoney(data.engineering_allowance);
                const riskAllow = parseMoney(data.risk_allowance);
                const legalAllow = parseMoney(data.legal_allowance);
                const add50Allow = parseMoney(data.additional_50_percent_allowance);
                const transAllow = parseMoney(data.transport_allowance);
                const maritalAllow = parseMoney(data.marital_allowance);
                const childAllow = parseMoney(data.children_allowance);

                const totalAllowances = certAllow + posAllow + engAllow + riskAllow + legalAllow + add50Allow + transAllow + maritalAllow + childAllow;

                const taxDeduct = parseMoney(data.tax_deduction_amount);
                const loanDeduct = parseMoney(data.loan_deduction);
                const execDeduct = parseMoney(data.execution_deduction);
                const retireDeduct = parseMoney(data.retirement_deduction);
                const schoolDeduct = parseMoney(data.school_stamp_deduction);
                const socialDeduct = parseMoney(data.social_security_deduction);
                const otherDeduct = parseMoney(data.other_deductions);

                const totalDeductions = taxDeduct + loanDeduct + execDeduct + retireDeduct + schoolDeduct + socialDeduct + otherDeduct;

                const nominalSalary = parseMoney(data.nominal_salary);
                const grossSalary = nominalSalary + totalAllowances;
                const netSalary = grossSalary - totalDeductions;

                setFinancialData({
                    ...data,
                    total_allowances: totalAllowances,
                    gross_salary: grossSalary,
                    total_deductions: totalDeductions,
                    net_salary: netSalary
                });
            } else {
                setFinancialData({
                    user_id: user.id,
                    nominal_salary: 0
                } as any);
            }

            // Compute Department & Manager Details
            const deptData = deptsRaw;
            if (user.department_id) {
                let currentDept = deptData.find((d: any) => d.id === user.department_id);
                const originDeptName = currentDept?.name || 'غير محدد';
                let sectionName = '';
                let deptName = '';

                if (currentDept) {
                    if (currentDept.level === 4) {
                        sectionName = currentDept.name;
                        const parent = deptData.find((d: any) => d.id === currentDept.parent_id);
                        if (parent) deptName = parent.name;
                    } else if (currentDept.level === 3) {
                        deptName = currentDept.name;
                    } else if (currentDept.level === 5) {
                        const parent = deptData.find((d: any) => d.id === currentDept.parent_id);
                        if (parent) {
                            sectionName = parent.name;
                            const grandParent = deptData.find((d: any) => d.id === parent.parent_id);
                            if (grandParent) deptName = grandParent.name;
                        }
                    }
                }

                let nearestManagerId = null;

                const visitedDepts = new Set<string>();
                while (currentDept && !visitedDepts.has(currentDept.id)) {
                    visitedDepts.add(currentDept.id);
                    if (currentDept.manager_id) {
                        nearestManagerId = currentDept.manager_id;
                        break;
                    }
                    currentDept = deptData.find((d: any) => d.id === currentDept.parent_id);
                }

                let managerName = 'لا يوجد مسؤول مباشر';
                if (nearestManagerId) {
                    if (nearestManagerId === user.id && currentDept?.parent_id) {
                        const parentNode = deptData.find((d: any) => d.id === currentDept.parent_id);
                        if (parentNode && parentNode.manager_id) {
                            nearestManagerId = parentNode.manager_id;
                        }
                    }

                    if (nearestManagerId !== user.id) { 
                        // جلب اسم المدير المباشر لمعرفة مع من الإجازة معلقة
                        const { data: mgrProfiles } = await supabase.rpc('get_available_profiles_by_ids', { profile_ids: [nearestManagerId] });
                        if (mgrProfiles && mgrProfiles.length > 0) managerName = mgrProfiles[0].full_name;
                    } else {
                        managerName = 'الإدارة العليا';
                    }
                }

                setDepartmentInfo({ name: originDeptName, managerName, sectionName, deptName });
            }

            // تم تحميل البيانات بنجاح لهذا المستخدم
            loadedKeyRef.current = currentKey;
        } catch (error) {
            console.error("Error fetching data:", error);
        } finally {
            setLoading(false);
        }
    }, [user?.id, user?.department_id, isHistorical, historicalSnapshot?.id, getHistoricalData]);

    useEffect(() => {
        if (user?.id && (activeTab === 'financial' || activeTab === 'administrative')) {
            fetchData();
        }
    }, [user?.id, activeTab, fetchData, isHistorical, historicalSnapshot?.id]);

    // Reset details when year changes
    useEffect(() => {
        setExpandedDetail(null);
        setDetailItems([]);
    }, [selectedYear]);

    return {
        financialData, loading, departmentInfo,
        openSection, toggleSection,
        selectedYear, setSelectedYear, adminData, yearlyData, currentYearRecord,
        expandedDetail, setExpandedDetail, detailItems, detailLoading, handleDetailClick,
        leavesList, selectedLeave, setSelectedLeave
    };
};
