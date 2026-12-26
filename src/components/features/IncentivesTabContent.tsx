// IncentivesTabContent v5 - محرك الحساب المركزي مع إصلاح التحميل من DB
import { formatDate } from '../../utils/formatDate';
import { useState, useEffect, useRef } from "react";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../context/ThemeContext";
import { useGovernorate } from "../../context/GovernorateContext";
import { isDeveloperLevel } from "../../utils/permissions";
import { toast } from "react-hot-toast";
import { 
    Search, 
    User, 
    ShieldCheck, 
    Coins, 
    Loader2, 
    Save,
    ClipboardList,
    Check,
    X,
    ChevronLeft,
    Users
} from "lucide-react";
import { Input } from "../ui/Input";
import { Button } from "../ui/Button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/Select";
import { IncentivesCommitteesUploader } from "./IncentivesCommitteesUploader";
import { DisbursedIncentivesCard } from "./DisbursedIncentivesCard";
import { UploadCloud } from "lucide-react";


interface IncentiveRecord {
    id?: string;
    user_id: string;
    year: number;
    month: number;
    certificate_text: string;
    certificate_points: number;
    service_years: number;
    service_points: number;
    position_name: string;
    position_points: number;
    work_location_type: string;
    work_location_points: number;
    eval_commitment: number;
    eval_speed_accuracy: number;
    eval_initiative: number;
    eval_cooperation: number;
    eval_skills_development: number;
    is_project_manager: boolean;
    project_management_points: number;
    is_financial_legal: boolean;
    financial_legal_points: number;
    committees_count: number;
    committees_points: number;
    extraordinary_points: number;
    special_cases_points: number;
    penalty_days_deduction: number;
    unauthorized_absence_days: number;
    leaves_over_30_days: boolean;
    special_leaves_hajj_maternity: boolean;
    regular_leave_days: number;
    sick_leave_days: number;
    is_fully_suspended: boolean;
    deductions_points: number;
    total_points: number;
    calculated_incentive: number;
    status: string;
}

interface IncentivesTabContentProps {
    isAdminView?: boolean;
    onBack?: () => void;
}

export const IncentivesTabContent = ({ isAdminView = false, onBack }: IncentivesTabContentProps) => {
    const { user: currentUser } = useAuth();
    const { theme } = useTheme();
    const { activeGovernorate } = useGovernorate();

    const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
    const [selectedMonth, setSelectedMonth] = useState(() => new Date().getMonth() + 1);

    // تبديل عرض شاشة المنتسب بين تفاصيل الحافز واللجان المعتمدة
    const [incentiveSubView, setIncentiveSubView] = useState<'details' | 'committees'>('details');
    // تبويبة الإدارة: إعداد أم رفع ملف
    const [adminTab, setAdminTab] = useState<'settings' | 'upload_file'>('settings');
    // اللجان المعتمدة الشهرية للمنتسب
    const [monthlyCommittees, setMonthlyCommittees] = useState<any[]>([]);
    const [loadingCommittees, setLoadingCommittees] = useState(false);
    const fetchMonthlyCommittees = async () => {
        if (!currentUser?.id) return;
        setLoadingCommittees(true);
        try {
            const { data, error } = await supabase
                .from('monthly_incentive_committees')
                .select('*')
                .eq('user_id', currentUser.id)
                .eq('year', selectedYear)
                .eq('month', selectedMonth)
                .order('committee_order', { ascending: true });
            if (!error && data) {
                setMonthlyCommittees(data);
            } else {
                setMonthlyCommittees([]);
            }
        } catch {
            setMonthlyCommittees([]);
        } finally {
            setLoadingCommittees(false);
        }
    };
    useEffect(() => {
        fetchMonthlyCommittees();
    }, [currentUser?.id, selectedYear, selectedMonth]);

    // اقتطاع الاسم الأول والثاني فقط لاسم الموظف
    const getShortName = (fullName?: string) => {
        if (!fullName) return 'الموظف';
        const parts = fullName.trim().split(/\s+/).filter(Boolean);
        if (parts.length >= 2) return `${parts[0]} ${parts[1]}`;
        return parts[0] || 'الموظف';
    };

    // الصلاحيات
    const isDeveloperOrGeneral = (isDeveloperLevel(currentUser?.admin_role) || currentUser?.admin_role === 'general' || currentUser?.admin_role === 'director') && isAdminView;
    const [isDepartmentManager, setIsDepartmentManager] = useState(false);

    // البحث والموظفون
    const [searchQuery, setSearchQuery] = useState("");
    const [suggestions, setSuggestions] = useState<any[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [searching, setSearching] = useState(false);
    const [selectedEmployee, setSelectedEmployee] = useState<any>(null);
    const searchRef = useRef<HTMLDivElement>(null);

    // قيمة النقطة لشهر وسنة معينة
    const [pointValue, setPointValue] = useState<number>(0);
    const [loadingPoint, setLoadingPoint] = useState(false);

    // سجل الحوافز الحالي
    const [incentiveData, setIncentiveData] = useState<IncentiveRecord | null>(null);
    const [saving, setSaving] = useState(false);
    const [loadingRecord, setLoadingRecord] = useState(false);

    // حالة التحكم بقيمة النقطة
    const [pointValInput, setPointValInput] = useState<number | "">("");
    const [savingPoint, setSavingPoint] = useState(false);

    // الفحص لمعرفة هل الموظف الحالي مدير قسم (يُفعَّل فقط في واجهة الإدارة حتى يرى المشرف حافزه الشخصي في لوحة الموظف)
    useEffect(() => {
        if (!isAdminView) {
            setIsDepartmentManager(false);
            return;
        }
        const checkManagerStatus = async () => {
            if (!currentUser) return;
            try {
                const { data, error } = await supabase
                    .rpc('get_departments_bypass_rls')
                    .select('id')
                    .eq('manager_id', currentUser.id)
                    .maybeSingle();
                
                if (error) console.error("Error checking manager status:", error);
                if (data) {
                    setIsDepartmentManager(true);
                }
            } catch (err) {
                console.error("Error checking manager status:", err);
            }
        };
        checkManagerStatus();
    }, [currentUser, isAdminView]);

    // جلب قيمة النقطة للشهر والسنة المحددين
    const fetchPointValue = async (yr: number, mth: number) => {
        setLoadingPoint(true);
        try {
            const { data, error } = await supabase
                .from('incentive_point_values')
                .select('point_value')
                .eq('year', yr)
                .eq('month', mth)
                .maybeSingle();
            
            if (error) console.error("Error fetching point value:", error);
            if (data) {
                setPointValue(Number(data.point_value));
                setPointValInput(Number(data.point_value));
            } else {
                setPointValue(0);
                setPointValInput("");
            }
        } catch (e) {
            console.error("Error fetching point value:", e);
        } finally {
            setLoadingPoint(false);
        }
    };

    const handleSavePoint = async () => {
        if (pointValInput === "") {
            toast.error("يرجى إدخال قيمة النقطة أولاً");
            return;
        }
        setSavingPoint(true);
        try {
            const { error } = await supabase
                .from('incentive_point_values')
                .upsert({
                    year: selectedYear,
                    month: selectedMonth,
                    point_value: Number(pointValInput),
                    updated_at: new Date().toISOString()
                }, { onConflict: 'year,month' });

            if (error) throw error;
            setPointValue(Number(pointValInput));
            toast.success("تم حفظ قيمة النقطة بنجاح");
        } catch (e: any) {
            console.error(e);
            toast.error("فشل الحفظ: " + e.message);
        } finally {
            setSavingPoint(false);
        }
    };

    const handleClearPoint = async () => {
        const confirmClear = window.confirm("هل تريد تفريغ قيمة النقطة لهذا الشهر؟");
        if (!confirmClear) return;
        
        setSavingPoint(true);
        try {
            const { error } = await supabase
                .from('incentive_point_values')
                .delete()
                .eq('year', selectedYear)
                .eq('month', selectedMonth);

            if (error) throw error;
            setPointValue(0);
            setPointValInput("");
            toast.success("تم تفريغ قيمة النقطة بنجاح");
        } catch (e: any) {
            console.error(e);
            toast.error("فشل تفريغ القيمة: " + e.message);
        } finally {
            setSavingPoint(false);
        }
    };

    useEffect(() => {
        fetchPointValue(selectedYear, selectedMonth);
    }, [selectedYear, selectedMonth]);

    // مزامنة احتساب الحافز المالي عند تغيير قيمة النقطة أو إجمالي النقاط
    useEffect(() => {
        if (incentiveData) {
            const newCalc = Math.ceil(incentiveData.total_points * pointValue);
            if (incentiveData.calculated_incentive !== newCalc) {
                setIncentiveData(prev => {
                    if (!prev) return null;
                    return {
                        ...prev,
                        calculated_incentive: newCalc
                    };
                });
            }
        }
    }, [pointValue, incentiveData?.total_points]);

    // إغلاق مقترحات البحث عند النقر في الخارج
    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
                setShowSuggestions(false);
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    // جلب مقترحات البحث المخصصة للمسؤول أو المشرف
    useEffect(() => {
        const fetchSuggestions = async () => {
            const trimmed = searchQuery.trim();
            if (!trimmed || !currentUser) {
                setSuggestions([]);
                return;
            }

            setSearching(true);
            try {
                if (isDeveloperOrGeneral) {
                    // عزل المحافظات: البحث داخل محافظة المستخدم النشطة فقط
                    // ('all' للمطور فقط — بلا محافظة محددة = لا نتائج fail-closed)
                    if (!activeGovernorate) {
                        setSuggestions([]);
                        return;
                    }
                    let query = supabase
                        .from('profiles')
                        .select('id, full_name, job_number, department_id, appointment_date')
                        .or(`job_number.ilike.${trimmed}%,full_name.ilike.${trimmed}%`);
                    if (activeGovernorate !== 'all') {
                        query = query.eq('governorate', activeGovernorate);
                    }
                    const { data, error } = await query
                        .order('full_name')
                        .limit(10);

                    if (error) console.error("Error fetching profiles:", error);
                    if (data) setSuggestions(data);
                } else if (isDepartmentManager) {
                    // المسؤول يبحث شجرياً بمنتسبي قسمه فقط
                    const { data, error } = await supabase
                        .rpc('get_managed_employees', { p_manager_id: currentUser.id });
                    
                    if (error) console.error("Error fetching managed employees:", error);
                    if (data) {
                        const filtered = data.filter((emp: any) => 
                            emp.full_name.includes(trimmed) || emp.job_number.startsWith(trimmed)
                        ).slice(0, 10);
                        setSuggestions(filtered);
                    }
                }
            } catch (err) {
                console.error("Error fetching suggestions:", err);
            } finally {
                setSearching(false);
            }
        };

        const timer = setTimeout(fetchSuggestions, 300);
        return () => clearTimeout(timer);
    }, [searchQuery, currentUser, isDeveloperOrGeneral, isDepartmentManager, activeGovernorate]);

    // استنتاج المنصب الإداري ونقاطه من شجرة الأقسام
    const inferPositionDetails = async (empId: string) => {
        try {
            const { data: depts, error } = await supabase
                .rpc('get_departments_bypass_rls')
                .select('name, level')
                .eq('manager_id', empId);

            if (error) console.error("Error inferring position:", error);
            const deptArr = depts as any[]; if (deptArr && deptArr.length > 0) {
                // الموظف يدير قسماً، نأخذ المنصب المناسب لأعلى مستوى قسم يديره
                const sorted = [...deptArr].sort((a, b) => a.level - b.level); // الأقل رقماً هو الأعلى مستوى
                const topDept = sorted[0];
                
                let position_name = "";
                let position_points = 0;

                if (topDept.level === 1) {
                    position_name = "مدير المديرية";
                    position_points = 30;
                } else if (topDept.level === 2) {
                    position_name = "معاون مدير المديرية";
                    position_points = 25;
                } else if (topDept.level === 3) {
                    position_name = "مدير قسم خارج المقر او المحافظات";
                    position_points = 18;
                } else if (topDept.level === 4) {
                    position_name = "معاون مدير قسم او شعبة خارج المقر";
                    position_points = 12;
                } else {
                    position_name = `مسؤول إداري (${topDept.name})`;
                    position_points = 12;
                }
                return { position_name, position_points };
            }
        } catch (e) {
            console.error("Error inferring position:", e);
        }
        return { position_name: "", position_points: 0 };
    };

    // احتساب نقاط الشهادة
    const getCertificatePoints = (certText: string) => {
        if (!certText) return 6; // القيمة الافتراضية
        const t = certText.trim();
        if (t.includes('دكتوراه') || t.includes('ماجستير')) return 10;
        if (t.includes('دبلوم عالي') || t.includes('بكالوريوس') || t.includes('بكلوريوس')) return 9;
        if (t.includes('دبلوم') || t.includes('الاعدادية') || t.includes('إعدادية')) return 8;
        if (t.includes('المتوسطة') || t.includes('الابتدائية') || t.includes('ابتدائية')) return 7;
        return 6; // بدون شهادة أو غير ذلك
    };

    // احتساب سنوات الخدمة تلقائياً
    const calculateServiceYears = (appointmentDate: string) => {
        if (!appointmentDate) return 0;
        const appDate = new Date(appointmentDate);
        const today = new Date();
        let years = today.getFullYear() - appDate.getFullYear();
        const m = today.getMonth() - appDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < appDate.getDate())) {
            years--;
        }
        return Math.max(0, years);
    };

    // جلب أو تهيئة سجل حوافز الموظف
    const loadEmployeeIncentiveRecord = async (emp: any) => {
        setLoadingRecord(true);
        try {
            // 1. محاولة جلب سجل الحوافز المخزن مسبقاً لهذا الشهر والسنة
            const { data: record, error } = await supabase
                .from('incentive_records')
                .select('*')
                .eq('user_id', emp.id)
                .eq('year', selectedYear)
                .eq('month', selectedMonth)
                .maybeSingle();

            if (error) console.error("Error loading incentive record:", error);

            // جلب البيانات الديناميكية الحقيقية دائماً (سواء كان هناك سجل محفوظ أم لا)
            const { data: certificate, error: certError } = await supabase.rpc('staff_certificate', { p_user: emp.id });
            // لا تُحسب النقاط على «بدون شهادة» لأن القراءة تعذّرت
            if (certError) throw certError;

            const certText = certificate || "بدون شهادة";
            const serviceYears = calculateServiceYears(emp.appointment_date);

            if (record) {
                // تحديث القيم الديناميكية في السجل المحفوظ (سنوات الخدمة والشهادة) 
                // لأنها قد تكون قديمة أو من تجارب سابقة
                const refreshedRecord = {
                    ...(record as IncentiveRecord),
                    service_years: serviceYears,
                    certificate_text: certText,
                };
                // إعادة تشغيل محرك الحساب الكامل لضمان تناسق جميع القيم
                const calculatedData = calculateIncentivesLocally(refreshedRecord);
                setIncentiveData(calculatedData);
            } else {
                // إذا لم يكن مسجلاً، نقوم بتهيئة السجل الجديد بالقيم التلقائية
                const certPoints = getCertificatePoints(certText);
                const servicePoints = Math.min(13, serviceYears * 0.5);

                // استنتاج المنصب الإداري ونقاطه
                const posDetails = await inferPositionDetails(emp.id);

                const initialData = {
                    user_id: emp.id,
                    year: selectedYear,
                    month: selectedMonth,
                    certificate_text: certText,
                    certificate_points: certPoints,
                    service_years: serviceYears,
                    service_points: servicePoints,
                    position_name: posDetails.position_name,
                    position_points: posDetails.position_points,
                    work_location_type: "لا ينطبق",
                    work_location_points: 0,
                    eval_commitment: 2,
                    eval_speed_accuracy: 2,
                    eval_initiative: 2,
                    eval_cooperation: 2,
                    eval_skills_development: 2,
                    is_project_manager: false,
                    project_management_points: 0,
                    is_financial_legal: false,
                    financial_legal_points: 0,
                    committees_count: 0,
                    committees_points: 0,
                    extraordinary_points: 0,
                    special_cases_points: 0,
                    penalty_days_deduction: 0,
                    unauthorized_absence_days: 0,
                    leaves_over_30_days: false,
                    special_leaves_hajj_maternity: false,
                    regular_leave_days: 0,
                    sick_leave_days: 0,
                    is_fully_suspended: false,
                    deductions_points: 0,
                    total_points: 0,
                    calculated_incentive: 0,
                    status: 'draft'
                };
                
                // احتساب القيم فوراً حتى لا يظهر 0 عند تحديد موظف لأول مرة
                const calculatedData = calculateIncentivesLocally(initialData as any);
                setIncentiveData(calculatedData);
            }
        } catch (e) {
            console.error("Error loading incentive record:", e);
            toast.error("حدث خطأ أثناء تحميل سجل الحوافز");
        } finally {
            setLoadingRecord(false);
        }
    };

    // عند تغيير الموظف المختار
    const handleSelectEmployee = (emp: any) => {
        setSelectedEmployee(emp);
        setSearchQuery(emp.full_name);
        setShowSuggestions(false);
        loadEmployeeIncentiveRecord(emp);
    };

    // إعادة احتساب الحوافز محلياً
    const calculateIncentivesLocally = (data: IncentiveRecord): IncentiveRecord => {
        const newData = { ...data };

        // 1. حساب الخدمة الوظيفية (بدون تقريب هنا، التقريب في النهاية فقط)
        newData.service_points = Math.min(13, newData.service_years * 0.5);

        // 2. حساب نقاط الشهادة
        newData.certificate_points = getCertificatePoints(newData.certificate_text);

        // 2.5 استنتاج نقاط المنصب ديناميكياً
        let posPts = 0;
        const pos = newData.position_name;
        if (pos === "المدير العام") posPts = 50;
        else if (pos === "المعاون") posPts = 45;
        else if (pos === "عضو مجلس الادارة") posPts = 35;
        else if (pos === "مدير المديرية") posPts = 30;
        else if (pos === "معاون مدير المديرية") posPts = 25;
        else if (pos === "مدير القسم في مقر الشركة") posPts = 20;
        else if (pos === "معاون مدير قسم او مسؤول شعبة في الشركة / اقسام نوعية") posPts = 20;
        else if (pos === "مدير قسم خارج المقر او المحافظات") posPts = 18;
        else if (pos === "معاون مدير قسم او شعبة خارج المقر") posPts = 12;
        newData.position_points = posPts;

        // 2.6 استنتاج نقاط موقع العمل ديناميكياً
        let locPts = 0;
        const loc = newData.work_location_type;
        if (loc === "مقر الشركة والمديريات التخصصية والتخطيط") locPts = 15;
        else if (loc === "مقرات المديريات والأقسام خارج المقر الرئيس") locPts = 10;
        else if (loc === "موقع يبعد 40 كم فأكثر عن السكن") locPts = 10;
        else if (loc === "مراكز السيطرة والتشغيل") locPts = 30;
        newData.work_location_points = locPts;

        // 3. حساب اللجان
        newData.committees_points = Math.min(15, newData.committees_count * 5);

        // 3.5 نقاط المشاريع والتخصص المالي من الأعلام (flags)
        newData.project_management_points = newData.is_project_manager ? 10 : 0;
        newData.financial_legal_points = newData.is_financial_legal ? 5 : 0;
        
        // 4. مجموع نقاط المعيار الوظيفي الإجمالي
        const evaluationTotal = 
            Number(newData.eval_commitment) + 
            Number(newData.eval_speed_accuracy) + 
            Number(newData.eval_initiative) + 
            Number(newData.eval_cooperation) + 
            Number(newData.eval_skills_development);

        const basePoints = 
            Number(newData.certificate_points) + 
            Number(newData.service_points) + 
            Number(newData.position_points) + 
            Number(newData.work_location_points) + 
            evaluationTotal + 
            Number(newData.project_management_points) + 
            Number(newData.financial_legal_points) + 
            Number(newData.committees_points) + 
            Number(newData.extraordinary_points) + 
            Number(newData.special_cases_points);

        // 5. حساب الخصومات والأيام
        // استقطاع الإجازات الاعتيادية والمرضية حسب الأيام عدا 3 أيام في الشهر
        const regularDeductDays = Math.max(0, newData.regular_leave_days - 3);
        const sickDeductDays = Math.max(0, newData.sick_leave_days - 3);
        
        // غياب بدون عذر (يحجب 3 أضعاف)
        const absenceDeductDays = newData.unauthorized_absence_days * 3;

        // إجمالي أيام الخصم
        const totalDeductedDays = 
            Number(newData.penalty_days_deduction) + 
            regularDeductDays + 
            sickDeductDays + 
            absenceDeductDays;

        // احتساب نقاط الخصم: (النقاط الأساسية / 30 يوماً) * إجمالي أيام الخصم
        let deductions = (basePoints / 30) * totalDeductedDays;
        
        // التقريب لأقرب مرتبة عشرية
        deductions = Math.round(deductions * 100) / 100;
        newData.deductions_points = deductions;

        // 6. الحجب الكامل في الحالات الخاصة
        let finalPoints = basePoints - deductions;
        if (newData.is_fully_suspended || newData.leaves_over_30_days || newData.special_leaves_hajj_maternity) {
            finalPoints = 0;
        }

        // التقريب للأعلى للحصول على رقم صحيح دائمًا
        newData.total_points = Math.max(0, Math.ceil(finalPoints));
        
        // تعديل نقاط الخصم الظاهرة لتكون مطابقة تماماً للمجموع (لإخفاء الكسور عن المستخدم)
        newData.deductions_points = basePoints - newData.total_points;
        
        // 7. الحساب المالي (التقريب للأعلى لمنع الكسور في المبالغ المالية)
        newData.calculated_incentive = Math.ceil(newData.total_points * pointValue);

        return newData;
    };

    // تغيير الحقول يدوياً
    const handleFieldChange = (key: keyof IncentiveRecord, value: any) => {
        if (!incentiveData) return;
        
        const updatedData = { ...incentiveData, [key]: value };

        // تحديث نقاط الشهادة تلقائياً إذا تم تغيير النص
        if (key === 'certificate_text') {
            updatedData.certificate_points = getCertificatePoints(value);
        }

        // تحديث نقاط موقع العمل
        if (key === 'work_location_type') {
            let pts = 0;
            if (value === "مقر الشركة والمديريات التخصصية والتخطيط") pts = 15;
            else if (value === "مقرات المديريات والأقسام خارج المقر الرئيس") pts = 10;
            else if (value === "موقع يبعد 40 كم فأكثر عن السكن") pts = 10;
            else if (value === "مراكز السيطرة والتشغيل") pts = 30;
            updatedData.work_location_points = pts;
        }

        // تحديث نقاط اللجان
        if (key === 'committees_count') {
            updatedData.committees_points = Math.min(15, Number(value) * 5);
        }

        // تحديث نقاط المشاريع
        if (key === 'is_project_manager') {
            updatedData.project_management_points = value ? 10 : 0;
        }

        // تحديث نقاط التخصص المالي والقانوني
        if (key === 'is_financial_legal') {
            updatedData.financial_legal_points = value ? 5 : 0;
        }

        // إعادة الاحتساب التلقائي
        const calculated = calculateIncentivesLocally(updatedData);
        setIncentiveData(calculated);
    };

    // حفظ السجل في قاعدة البيانات
    const handleSaveIncentives = async (statusToSave: 'draft' | 'approved') => {
        if (!incentiveData || !selectedEmployee || !currentUser) return;
        
        setSaving(true);
        try {
            const latestCalculatedIncentive = Math.ceil(incentiveData.total_points * pointValue);
            const payload = {
                ...incentiveData,
                calculated_incentive: latestCalculatedIncentive,
                status: statusToSave,
                created_by: currentUser.id,
                updated_at: new Date().toISOString()
            };

            const { error } = await supabase
                .from('incentive_records')
                .upsert(payload, { onConflict: 'user_id,year,month' });

            if (error) throw error;

            toast.success(statusToSave === 'approved' ? "تم اعتماد حوافز الموظف بنجاح" : "تم حفظ المسودة بنجاح");
            
            // تحديث البيانات المحلية
            setIncentiveData(payload);
        } catch (e: any) {
            console.error("Error saving incentives:", e);
            toast.error("فشل في حفظ الحوافز: " + e.message);
        } finally {
            setSaving(false);
        }
    };

    // جلب حوافز الموظف العادي (للقراءة فقط) عند تحميل الصفحة
    const [userRecord, setUserRecord] = useState<any>(null);
    const [loadingUserRecord, setLoadingUserRecord] = useState(false);

    useEffect(() => {
        // إذا كان الموظف عادياً (مستخدم) وليس له صلاحيات إدخال، نجلب حوافزه لشهر وسنة محددين تلقائياً
        const loadOwnIncentives = async () => {
            if (isDeveloperOrGeneral || isDepartmentManager || !currentUser) return;
            setLoadingUserRecord(true);
            try {
                const { data, error } = await supabase
                    .from('incentive_records')
                    .select('*')
                    .eq('user_id', currentUser.id)
                    .eq('year', selectedYear)
                    .eq('month', selectedMonth)
                    .maybeSingle();

                if (error) console.error("Error fetching own incentives:", error);
                setUserRecord(data);
            } catch (err) {
                console.error("Error fetching own incentives:", err);
            } finally {
                setLoadingUserRecord(false);
            }
        };

        loadOwnIncentives();
    }, [currentUser, selectedYear, selectedMonth, isDeveloperOrGeneral, isDepartmentManager]);

    // عرض شاشة الموظف العادي (للقراءة فقط)
    if (!isDeveloperOrGeneral && !isDepartmentManager) {
        return (
            <div className={`rounded-2xl border p-4 sm:p-6 backdrop-blur-md ${theme === 'light' ? 'bg-white/70 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                {/* السطر العلوي: كشف حوافز: الاسم الأول والثاني + التفاصيل + زر العودة */}
                <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-slate-200 dark:border-slate-800">
                    <div>
                        <h2 className={`text-base sm:text-lg md:text-xl font-bold ${theme === 'light' ? 'text-gray-900' : 'text-white'}`}>
                            كشف حوافز: {getShortName(currentUser?.full_name)}
                        </h2>
                        <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
                            تفاصيل احتساب النقاط والحافز المالي لشهر {selectedMonth} / {selectedYear}
                        </p>
                    </div>

                    {onBack && (
                        <button
                            type="button"
                            onClick={onBack}
                            className="bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/80 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold py-1.5 px-3 sm:px-4 rounded-xl shadow-sm transition-all flex items-center gap-1.5 hover:scale-[1.02] active:scale-[0.98] text-xs sm:text-sm shrink-0"
                        >
                            <span>العودة</span>
                            <ChevronLeft className="w-4 h-4" />
                        </button>
                    )}
                </div>

                {/* كشف الحوافز المصروفة للأشهر الخمسة 2026 */}
                <DisbursedIncentivesCard
                    userId={currentUser?.id}
                    jobNumber={currentUser?.job_number}
                    employeeName={currentUser?.full_name}
                />

                {/* السطر الثاني: أزرار التبديل واختيار التاريخ (متجاوبة تماماً مع شاشات الموبايل لمنع أي انحراف أفقي) */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 w-full mb-3">
                    {/* أزرار التبويب: تفاصيل الحافز واللجان المعتمدة */}
                    <div className="grid grid-cols-2 gap-1.5 sm:flex sm:items-center sm:gap-2 w-full sm:w-auto">
                        <button
                            type="button"
                            onClick={() => setIncentiveSubView('details')}
                            className={`font-bold py-2 px-2.5 sm:px-4 rounded-xl border shadow-sm transition-all flex items-center justify-center gap-1.5 text-xs sm:text-sm shrink-0 ${
                                incentiveSubView === 'details'
                                    ? 'bg-amber-600 hover:bg-amber-700 text-white border-amber-700 shadow-amber-500/20'
                                    : theme === 'light'
                                        ? 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                            }`}
                        >
                            <Coins className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            <span>تفاصيل الحافز</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => setIncentiveSubView('committees')}
                            className={`font-bold py-2 px-2.5 sm:px-4 rounded-xl border shadow-sm transition-all flex items-center justify-center gap-1.5 text-xs sm:text-sm shrink-0 ${
                                incentiveSubView === 'committees'
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-emerald-500/20'
                                    : theme === 'light'
                                        ? 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                                        : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                            }`}
                        >
                            <Users className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            <span>اللجان المعتمدة</span>
                        </button>
                    </div>

                    {/* قوائم اختيار التاريخ: تتوزع بانتظام لمنع أي فيض أفقي */}
                    <div className="grid grid-cols-2 gap-1.5 sm:flex sm:gap-2 w-full sm:w-auto">
                        <Select value={selectedYear.toString()} onValueChange={(val) => setSelectedYear(parseInt(val))}>
                            <SelectTrigger className="w-full sm:w-24 h-9 text-xs sm:text-sm">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {[2025, 2026, 2027].map(yr => (
                                    <SelectItem key={yr} value={yr.toString()}>{yr}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>

                        <Select value={selectedMonth.toString()} onValueChange={(val) => setSelectedMonth(parseInt(val))}>
                            <SelectTrigger className="w-full sm:w-28 h-9 text-xs sm:text-sm">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {Array.from({ length: 12 }, (_, i) => i + 1).map(mth => (
                                    <SelectItem key={mth} value={mth.toString()}>شهر {mth}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                </div>

                {/* المحتوى المعروض بناءً على حالة زر التبويب */}
                {incentiveSubView === 'committees' ? (
                    /* حالة اللجان المعتمدة: أعمدة اسم اللجنة، رقم الأمر، تاريخ الأمر */
                    <div className={`p-4 sm:p-5 rounded-2xl border shadow-sm transition-colors ${
                        theme === 'light' ? 'bg-white border-slate-200' : 'bg-slate-900/60 border-slate-800'
                    }`}>
                        <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100 dark:border-slate-800">
                            <div className="flex items-center gap-2">
                                <Users className="w-5 h-5 text-indigo-500" />
                                <h3 className="font-bold text-sm sm:text-base text-slate-800 dark:text-slate-100">
                                    اللجان المعتمدة لاحتساب الحوافز (شهر {selectedMonth} / {selectedYear})
                                </h3>
                            </div>
                            <span className="text-xs bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold px-2.5 py-0.5 rounded-full border border-indigo-200/50 dark:border-indigo-800/50">
                                {loadingCommittees ? 'جاري التحقق...' : monthlyCommittees.length === 0 ? 'لا توجد لجان مسجلة' : monthlyCommittees.length === 1 ? 'لجنة واحدة معتمدة' : monthlyCommittees.length === 2 ? 'لجنتان معتمدتان' : '3 لجان معتمدة'}
                            </span>
                        </div>

                        {/* جدول أعمدة: اسم اللجنة | رقم الأمر | تاريخ الأمر */}
                        <div className="overflow-x-auto">
                            <table className="w-full text-right border-collapse">
                                <thead>
                                    <tr className={`border-b text-xs font-bold ${
                                        theme === 'light' ? 'bg-slate-50 text-slate-600 border-slate-200' : 'bg-slate-800/50 text-slate-300 border-slate-700'
                                    }`}>
                                        <th className="py-2.5 px-3 text-right rounded-r-lg">#</th>
                                        <th className="py-2.5 px-4 text-right">اسم اللجنة</th>
                                        <th className="py-2.5 px-4 text-center">رقم الأمر</th>
                                        <th className="py-2.5 px-4 text-center rounded-l-lg">تاريخ الأمر</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs sm:text-sm">
                                    {loadingCommittees ? (
                                        <tr>
                                            <td colSpan={4} className="py-8 text-center text-muted-foreground">
                                                <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-brand-green" />
                                                <span>جاري جلب اللجان المعتمدة...</span>
                                            </td>
                                        </tr>
                                    ) : monthlyCommittees.length > 0 ? (
                                        [1, 2, 3].map((orderNum) => {
                                            const comm = monthlyCommittees.find(c => c.committee_order === orderNum);
                                            if (comm) {
                                                return (
                                                    <tr key={orderNum} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                                                        <td className="py-3 px-3 font-mono font-bold text-slate-400">{orderNum}</td>
                                                        <td className="py-3 px-4 font-semibold text-slate-800 dark:text-slate-200">
                                                            {comm.committee_name}
                                                        </td>
                                                        <td className="py-3 px-4 text-center font-mono text-slate-600 dark:text-slate-300">
                                                            <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-xs">
                                                                {comm.order_number || '—'}
                                                            </span>
                                                        </td>
                                                        <td className="py-3 px-4 text-center font-mono text-slate-600 dark:text-slate-300">
                                                            <span className="bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded text-xs">
                                                                {formatDate(comm.order_date) || '—'}
                                                            </span>
                                                        </td>
                                                    </tr>
                                                );
                                            }
                                            return (
                                                <tr key={orderNum} className="opacity-40 text-muted-foreground">
                                                    <td className="py-3 px-3 font-mono font-bold">{orderNum}</td>
                                                    <td className="py-3 px-4 text-xs">لا توجد لجنة معتمدة</td>
                                                    <td className="py-3 px-4 text-center text-xs">—</td>
                                                    <td className="py-3 px-4 text-center text-xs">—</td>
                                                </tr>
                                            );
                                        })
                                    ) : (
                                        <tr>
                                            <td colSpan={4} className="py-8 text-center text-muted-foreground">
                                                <Users className="w-8 h-8 mx-auto opacity-30 mb-2" />
                                                <p className="font-semibold text-xs">لا توجد لجان معتمدة مسجلة لحسابك في شهر {selectedMonth} / {selectedYear}</p>
                                                <p className="text-[11px] text-muted-foreground/70">المشاركة في اللجان اختيارية وتُحتسب بحد أقصى 3 لجان شهرياً.</p>
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>

                        <div className="mt-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-dashed border-slate-200 dark:border-slate-700 text-center">
                            <p className="text-xs text-muted-foreground">
                                📌 اللجان المعتمدة لاحتساب الحوافز بحد أقصى 3 لجان شهرياً وتؤثر مباشرة في نقاط واستحقاق الحافز المالي.
                            </p>
                        </div>
                    </div>
                ) : (
                    /* حالة تفاصيل الحافز: ملخص بسطرين + تفاصيل النقاط والتقييم */
                    loadingUserRecord ? (
                        <div className="py-20 flex justify-center w-full">
                            <Loader2 className="w-8 h-8 animate-spin text-brand-green" />
                        </div>
                    ) : userRecord ? (
                        <div className="space-y-4">
                            {/* بطاقة ملخص الحافز المدمجة ذات السطرين المختصرين */}
                            <div className={`p-3.5 sm:p-4 rounded-2xl border shadow-sm transition-colors ${
                                theme === 'light' 
                                    ? 'bg-gradient-to-l from-emerald-50/80 via-white to-blue-50/50 border-emerald-200/80' 
                                    : 'bg-gradient-to-l from-emerald-950/20 via-slate-900/60 to-blue-950/20 border-slate-800'
                            }`}>
                                {/* السطر 1: قيمة النقطة على اليمين | مجموع النقاط على اليسار */}
                                <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                                    <div className="flex items-center gap-2">
                                        <div className="w-2 h-2 rounded-full bg-blue-500 shrink-0"></div>
                                        <span className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 font-semibold">
                                            قيمة النقطة:
                                        </span>
                                        <span className={`text-sm sm:text-base font-extrabold font-mono ${theme === 'light' ? 'text-blue-900' : 'text-blue-300'}`}>
                                            {loadingPoint ? <Loader2 className="w-3.5 h-3.5 animate-spin inline ml-1" /> : pointValue.toLocaleString()} <span className="text-xs font-normal">د.ع</span>
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-2">
                                        <span className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 font-semibold">
                                            مجموع النقاط:
                                        </span>
                                        <span className={`text-sm sm:text-base font-black font-mono px-2.5 py-0.5 rounded-lg ${
                                            theme === 'light' ? 'bg-emerald-100 text-emerald-800' : 'bg-emerald-950/60 text-emerald-300'
                                        }`}>
                                            {userRecord.total_points}
                                        </span>
                                    </div>
                                </div>

                                {/* السطر 2: مبلغ الحافز على اليمين | الحالة مصدق ومعتمد على اليسار */}
                                <div className="flex items-center justify-between gap-3 pt-3">
                                    <div className="flex items-center gap-2">
                                        <div className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></div>
                                        <span className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 font-semibold">
                                            مبلغ الحافز:
                                        </span>
                                        <span className={`text-base sm:text-lg font-black font-mono ${theme === 'light' ? 'text-emerald-900' : 'text-emerald-200'}`}>
                                            {(userRecord.calculated_incentive || Math.ceil(userRecord.total_points * pointValue)).toLocaleString()} <span className="text-xs font-normal">د.ع</span>
                                        </span>
                                    </div>

                                    <div>
                                        <span className={`text-xs px-3 py-1 rounded-full font-bold inline-flex items-center gap-1 ${
                                            userRecord.status === 'approved' 
                                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30' 
                                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                                        }`}>
                                            <Check className="w-3 h-3 stroke-[2.5]" />
                                            <span>{userRecord.status === 'approved' ? 'مصدق ومعتمد' : 'مسودة'}</span>
                                        </span>
                                    </div>
                                </div>
                            </div>

                            {/* تفاصيل المعايير */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div className={`p-4 rounded-xl border ${theme === 'light' ? 'bg-gray-50/50' : 'bg-white/5'}`}>
                                    <h3 className="font-bold text-sm mb-3">تفاصيل النقاط الأساسية</h3>
                                    <div className="space-y-2 text-sm">
                                        <div className="flex justify-between"><span>التحصيل العلمي ({userRecord.certificate_text}):</span><span className="font-bold">{userRecord.certificate_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>الخدمة الوظيفية ({userRecord.service_years} سنة):</span><span className="font-bold">{userRecord.service_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>المنصب الإداري ({userRecord.position_name || 'لا يوجد'}):</span><span className="font-bold">{userRecord.position_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>موقع العمل ({userRecord.work_location_type}):</span><span className="font-bold">{userRecord.work_location_points} نقاط</span></div>
                                    </div>
                                </div>

                                <div className={`p-4 rounded-xl border ${theme === 'light' ? 'bg-gray-50/50' : 'bg-white/5'}`}>
                                    <h3 className="font-bold text-sm mb-3">التقييم واللجان والإضافات</h3>
                                    <div className="space-y-2 text-sm">
                                        <div className="flex justify-between"><span>مجموع نقاط تقييم المسؤول:</span><span className="font-bold">{(userRecord.eval_commitment + userRecord.eval_speed_accuracy + userRecord.eval_initiative + userRecord.eval_cooperation + userRecord.eval_skills_development)} / 10 نقاط</span></div>
                                        <div className="flex justify-between"><span>إدارة المشاريع (مهندس عقد/مدير مشروع):</span><span className="font-bold">{userRecord.project_management_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>تخصص مالي وقانوني وعقود وتدقيق:</span><span className="font-bold">{userRecord.financial_legal_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>المشاركة في اللجان ({userRecord.committees_count} لجان):</span><span className="font-bold">{userRecord.committees_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>حوافز استثنائية من المدير العام:</span><span className="font-bold">{userRecord.extraordinary_points} نقاط</span></div>
                                        <div className="flex justify-between"><span>النقاط الإضافية للأمراض المستعصية:</span><span className="font-bold">{userRecord.special_cases_points} نقاط</span></div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="text-center py-16 text-muted-foreground">
                            <ClipboardList className="w-12 h-12 mx-auto mb-3 opacity-30" />
                            <p className="text-sm">لم يقم المسؤول باحتساب حوافزك لهذا الشهر بعد.</p>
                        </div>
                    )
                )}
            </div>
        );
    }

    // عرض واجهة الإدخال والاحتساب للمسؤولين والمشرفين والمطور
    return (
        <div className="w-full px-0 sm:px-2 md:container md:mx-auto pb-2 space-y-1.5 sm:space-y-2">
            {/* المنطقة 1: الشريط العلوي المشترك (أزرار التبويب 2 + تحديد الشهر والسنة) */}
            <div className={`p-1.5 sm:p-2.5 rounded-xl sm:rounded-2xl border backdrop-blur-md flex items-center justify-between gap-1 sm:gap-2 flex-nowrap w-full shadow-sm ${
                theme === 'light' ? 'bg-white/80 border-slate-200' : 'bg-slate-950/70 border-white/10'
            }`}>
                {/* أزرار 2: زر إعداد وزر رفع ملف */}
                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setAdminTab('settings')}
                        className={`font-bold py-1.5 px-2 sm:px-4 rounded-lg sm:rounded-xl border shadow-sm transition-all flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs md:text-sm shrink-0 ${
                            adminTab === 'settings'
                                ? 'bg-brand-green hover:bg-brand-green/90 text-white border-brand-green/80 shadow-emerald-500/20'
                                : theme === 'light'
                                    ? 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                        }`}
                    >
                        <Coins className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                        <span>إعداد</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setAdminTab('upload_file')}
                        className={`font-bold py-1.5 px-2 sm:px-4 rounded-lg sm:rounded-xl border shadow-sm transition-all flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs md:text-sm shrink-0 ${
                            adminTab === 'upload_file'
                                ? 'bg-blue-600 hover:bg-blue-700 text-white border-blue-700 shadow-blue-500/20'
                                : theme === 'light'
                                    ? 'bg-white hover:bg-slate-50 text-slate-700 border-slate-200'
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                        }`}
                    >
                        <UploadCloud className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                        <span>رفع ملف</span>
                    </button>
                </div>

                {/* تحديد التاريخ: تحديد شهر وتحديد سنة */}
                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                    <Select value={selectedYear.toString()} onValueChange={(val) => setSelectedYear(parseInt(val))}>
                        <SelectTrigger className="w-[68px] sm:w-24 h-8 sm:h-9 text-[11px] sm:text-xs px-1.5 sm:px-2">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {[2025, 2026, 2027].map(yr => (
                                <SelectItem key={yr} value={yr.toString()}>{yr}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>

                    <Select value={selectedMonth.toString()} onValueChange={(val) => setSelectedMonth(parseInt(val))}>
                        <SelectTrigger className="w-[78px] sm:w-28 h-8 sm:h-9 text-[11px] sm:text-xs px-1.5 sm:px-2">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {Array.from({ length: 12 }, (_, i) => i + 1).map(mth => (
                                <SelectItem key={mth} value={mth.toString()}>شهر {mth}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            </div>

            {/* محتوى التبويبة: إما رفع ملف أو إعداد النقاط وتقييم الموظف */}
            {adminTab === 'upload_file' ? (
                <IncentivesCommitteesUploader
                    year={selectedYear}
                    month={selectedMonth}
                    theme={theme}
                    onCommitteesUpdated={fetchMonthlyCommittees}
                />
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-1.5 sm:gap-3 items-start">
                    {/* الجزء الأيمن: تحديد القيمة المعتمدة واختيار الموظف */}
                    <div className="lg:col-span-1 space-y-1.5 sm:space-y-2 relative z-30">
{/* السطر الأول: تحديد القيمة المعتمدة للشهر المحدد أعلاه */}
                        {isDeveloperOrGeneral && (
                            <div className={`p-3 sm:p-4 rounded-xl sm:rounded-2xl border backdrop-blur-md shadow-sm ${
                                theme === 'light' ? 'bg-blue-50/50 border-blue-200/60' : 'bg-blue-950/20 border-blue-900/30'
                            }`}>
                                <div className="space-y-2">
                                    <span className="text-xs sm:text-sm text-muted-foreground block font-bold">
                                        تحديد القيمة المعتمدة للشهر المحدد اعلاه
                                    </span>
                                    <div className="flex flex-wrap items-center gap-2 w-full">
                                        <div className="relative flex-1 min-w-[120px]">
                                            <Input
                                                type="number"
                                                placeholder="القيمة..."
                                                value={pointValInput}
                                                onChange={(e) => setPointValInput(e.target.value === "" ? "" : Number(e.target.value))}
                                                className="no-spin pl-8 text-sm font-bold font-mono"
                                                disabled={loadingPoint || savingPoint}
                                            />
                                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground text-xs sm:text-sm">د.ع</span>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={handleSavePoint}
                                            disabled={loadingPoint || savingPoint}
                                            className="p-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl shadow-md transition active:scale-95 flex items-center justify-center shrink-0"
                                            title="حفظ القيمة"
                                        >
                                            {savingPoint ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4 stroke-[3]" />}
                                        </button>

                                        <button
                                            type="button"
                                            onClick={handleClearPoint}
                                            disabled={loadingPoint || savingPoint}
                                            className="p-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl shadow-md transition active:scale-95 flex items-center justify-center shrink-0"
                                            title="تفريغ الحقل"
                                        >
                                            <X className="w-4 h-4 stroke-[3]" />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
{/* البحث عن الموظفين */}
                <div className={`p-3 sm:p-4 rounded-xl sm:rounded-2xl border backdrop-blur-md ${theme === 'light' ? 'bg-white/60 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                    <h3 className="font-bold text-sm mb-3 flex items-center gap-2"><User className="w-4 h-4" /> اختيار الموظف لتحديد تقييمه ونقاطه</h3>
                    
                    <div className="relative overflow-visible" ref={searchRef}>
                        <div className="relative">
                            <Search className="w-4 h-4 text-gray-400 absolute right-3 top-3" />
                            <input
                                type="text"
                                placeholder="ابحث بالاسم أو الرقم الوظيفي..."
                                value={searchQuery}
                                onChange={e => {
                                    setSearchQuery(e.target.value);
                                    setShowSuggestions(true);
                                }}
                                className={`w-full pr-9 pl-3 py-2 text-sm border rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-green/30 transition-all ${
                                    theme === 'light' ? 'bg-white text-black border-gray-200' : 'bg-white/5 text-white border-white/10'
                                }`}
                            />
                            {searching && (
                                <Loader2 className="w-4 h-4 animate-spin text-brand-green absolute left-3 top-3" />
                            )}
                        </div>

                        {showSuggestions && suggestions.length > 0 && (
                            <div className={`absolute z-50 w-full mt-2 rounded-xl border shadow-xl overflow-hidden backdrop-blur-md max-h-60 overflow-y-auto ${
                                theme === 'light' ? 'bg-white border-gray-100' : 'bg-slate-900 border-white/5'
                            }`}>
                                {suggestions.map(sug => (
                                    <button
                                        key={sug.id}
                                        onClick={() => handleSelectEmployee(sug)}
                                        className={`w-full text-right px-4 py-2.5 flex items-center justify-between border-b last:border-0 text-sm transition-colors ${
                                            theme === 'light' ? 'hover:bg-gray-50 border-gray-100 text-gray-800' : 'hover:bg-white/5 border-white/5 text-gray-200'
                                        }`}
                                    >
                                        <div>
                                            <div className="font-bold">{sug.full_name}</div>
                                            <div className="text-sm text-muted-foreground">{sug.job_number}</div>
                                        </div>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* الجزء الأيسر: استعراض الحوافز واحتسابها للموظف المختار */}
            <div className="lg:col-span-2">
                {loadingRecord ? (
                    <div className={`p-20 flex justify-center items-center rounded-2xl border backdrop-blur-md ${theme === 'light' ? 'bg-white/60' : 'bg-slate-950/60'}`}>
                        <Loader2 className="w-8 h-8 animate-spin text-brand-green" />
                    </div>
                ) : selectedEmployee && incentiveData ? (
                    <div className={`p-6 rounded-2xl border space-y-6 backdrop-blur-md ${theme === 'light' ? 'bg-white/60 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                        
                        {/* ترويسة معلومات الموظف */}
                        <div className="flex justify-between items-start border-b pb-4">
                            <div>
                                <h2 className="font-bold text-lg">{selectedEmployee.full_name}</h2>
                                <p className="text-sm text-muted-foreground mt-1">الرقم الوظيفي: {selectedEmployee.job_number}</p>
                            </div>
                            <span className={`text-sm px-2.5 py-1 rounded-full font-bold ${incentiveData.status === 'approved' ? 'bg-green-500/10 text-green-500' : 'bg-amber-500/10 text-amber-500'}`}>
                                {incentiveData.status === 'approved' ? 'معتمد ومصدق' : 'مسودة'}
                            </span>
                        </div>

                        {/* ملخص احتساب النقاط والمبلغ النهائي */}
                        <div className={`p-5 rounded-2xl border grid grid-cols-1 md:grid-cols-2 gap-4 ${theme === 'light' ? 'bg-gradient-to-br from-green-50 to-emerald-50 border-green-200' : 'bg-gradient-to-br from-green-950/20 to-emerald-950/10 border-green-900/30'}`}>
                            <div className="flex flex-col justify-center items-center border-l border-dashed border-green-200 dark:border-green-900/30 p-2">
                                <span className="text-[11px] text-emerald-800/80 dark:text-emerald-400/80 font-bold mb-1">مجموع النقاط المستحقة للموظف</span>
                                <span className={`text-4xl font-extrabold ${theme === 'light' ? 'text-emerald-900' : 'text-emerald-200'}`}>{incentiveData.total_points}</span>
                                <span className="text-sm text-muted-foreground mt-1">(بعد خصم {incentiveData.deductions_points} نقاط)</span>
                            </div>
                            <div className="flex flex-col justify-center items-center p-2">
                                <span className="text-[11px] text-emerald-800/80 dark:text-emerald-400/80 font-bold mb-1">الحافز المالي المستحق</span>
                                <span className={`text-2xl font-black ${theme === 'light' ? 'text-emerald-950' : 'text-emerald-100'}`}>{incentiveData.calculated_incentive?.toLocaleString()} د.ع</span>
                                <span className="text-[9px] text-muted-foreground mt-1">(النقاط الكلية * {pointValue} د.ع قيمة النقطة)</span>
                            </div>
                        </div>

                        {/* 1. حقول المعيار الوظيفي الأساسي */}
                        <div className="space-y-4">
                            <h3 className="font-bold text-sm text-brand-green border-b pb-1">1. المعيار الوظيفي الأساسي (للقراءة والتعديل)</h3>
                            
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {/* التحصيل العلمي */}
                                <div className="space-y-1.5">
                                    <label className="text-sm font-bold text-muted-foreground">التحصيل العلمي</label>
                                    <Select value={incentiveData.certificate_text} onValueChange={(val) => handleFieldChange('certificate_text', val)}>
                                        <SelectTrigger className="w-full text-sm">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {['دكتوراه', 'ماجستير', 'دبلوم عالي', 'بكالوريوس', 'دبلوم', 'الاعدادية', 'المتوسطة', 'الابتدائية', 'يقرأ ويكتب', 'أمي'].map(cert => (
                                                <SelectItem key={cert} value={cert}>{cert}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <span className="text-sm text-brand-green font-bold">النقاط المستحقة: {incentiveData.certificate_points} نقاط</span>
                                </div>

                                {/* الخدمة الوظيفية */}
                                <div className="space-y-1.5">
                                    <label className="text-sm font-bold text-muted-foreground">الخدمة الوظيفية (سنوات)</label>
                                    <Input
                                        type="number"
                                        min="0"
                                        value={incentiveData.service_years}
                                        onChange={(e) => handleFieldChange('service_years', parseFloat(e.target.value) || 0)}
                                        className="text-sm"
                                    />
                                    <span className="text-sm text-brand-green font-bold">النقاط المستحقة: {incentiveData.service_points} نقاط (حد أقصى 13)</span>
                                </div>

                                {/* المنصب الإداري */}
                                <div className="space-y-1.5">
                                    <label className="text-sm font-bold text-muted-foreground">المنصب الإداري (المستوى الوظيفي)</label>
                                    <Select value={incentiveData.position_name || "لا يوجد"} onValueChange={(val) => {
                                        handleFieldChange('position_name', val === "لا يوجد" ? "" : val);
                                    }}>
                                        <SelectTrigger className="w-full text-sm">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {["لا يوجد", "المدير العام", "المعاون", "عضو مجلس الادارة", "مدير المديرية", "معاون مدير المديرية", "مدير القسم في مقر الشركة", "معاون مدير قسم او مسؤول شعبة في الشركة / اقسام نوعية", "مدير قسم خارج المقر او المحافظات", "معاون مدير قسم او شعبة خارج المقر"].map(pos => (
                                                <SelectItem key={pos} value={pos}>{pos}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <span className="text-sm text-brand-green font-bold">النقاط المستحقة: {incentiveData.position_points} نقاط</span>
                                </div>

                                {/* موقع العمل الجغرافي */}
                                <div className="space-y-1.5">
                                    <label className="text-sm font-bold text-muted-foreground">موقع العمل الجغرافي</label>
                                    <Select value={incentiveData.work_location_type} onValueChange={(val) => handleFieldChange('work_location_type', val)}>
                                        <SelectTrigger className="w-full text-sm">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {["لا ينطبق", "مقر الشركة والمديريات التخصصية والتخطيط", "مقرات المديريات والأقسام خارج المقر الرئيس", "موقع يبعد 40 كم فأكثر عن السكن", "مراكز السيطرة والتشغيل"].map(loc => (
                                                <SelectItem key={loc} value={loc}>{loc}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <span className="text-sm text-brand-green font-bold">النقاط المستحقة: {incentiveData.work_location_points} نقاط</span>
                                </div>
                            </div>
                        </div>

                        {/* 2. تقييم المسؤول المباشر */}
                        <div className="space-y-4">
                            <h3 className="font-bold text-sm text-brand-green border-b pb-1">2. تقييم المسؤول المباشر (الحد الأقصى 10 نقاط)</h3>
                            
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">الالتزام بساعات العمل الفعلية (0-2)</label>
                                    <Input
                                        type="number"
                                        min="0" max="2" step="0.5"
                                        value={incentiveData.eval_commitment === 0 ? "" : incentiveData.eval_commitment}
                                        onChange={(e) => handleFieldChange('eval_commitment', Math.min(2, Math.max(0, parseFloat(e.target.value) || 0)))}
                                        className="text-sm"
                                    />
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">سرعة ودقة إنجاز المهام (0-2)</label>
                                    <Input
                                        type="number"
                                        min="0" max="2" step="0.5"
                                        value={incentiveData.eval_speed_accuracy === 0 ? "" : incentiveData.eval_speed_accuracy}
                                        onChange={(e) => handleFieldChange('eval_speed_accuracy', Math.min(2, Math.max(0, parseFloat(e.target.value) || 0)))}
                                        className="text-sm"
                                    />
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">المبادرة وتصدي للمهام (0-2)</label>
                                    <Input
                                        type="number"
                                        min="0" max="2" step="0.5"
                                        value={incentiveData.eval_initiative === 0 ? "" : incentiveData.eval_initiative}
                                        onChange={(e) => handleFieldChange('eval_initiative', Math.min(2, Math.max(0, parseFloat(e.target.value) || 0)))}
                                        className="text-sm"
                                    />
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">التعاون والعمل الجماعي (0-2)</label>
                                    <Input
                                        type="number"
                                        min="0" max="2" step="0.5"
                                        value={incentiveData.eval_cooperation === 0 ? "" : incentiveData.eval_cooperation}
                                        onChange={(e) => handleFieldChange('eval_cooperation', Math.min(2, Math.max(0, parseFloat(e.target.value) || 0)))}
                                        className="text-sm"
                                    />
                                </div>

                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">تطوير المهارات والأفكار (0-2)</label>
                                    <Input
                                        type="number"
                                        min="0" max="2" step="0.5"
                                        value={incentiveData.eval_skills_development === 0 ? "" : incentiveData.eval_skills_development}
                                        onChange={(e) => handleFieldChange('eval_skills_development', Math.min(2, Math.max(0, parseFloat(e.target.value) || 0)))}
                                        className="text-sm"
                                    />
                                </div>
                            </div>
                        </div>

                        {/* 3. إضافات الحوافز الاستثنائية واللجان والتكليفات */}
                        <div className="space-y-4">
                            <h3 className="font-bold text-sm text-brand-green border-b pb-1">3. التكليفات واللجان والحوافز الخاصة</h3>
                            
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div className="space-y-3">
                                    {/* مهندس عقد أو مدير مشروع */}
                                    <div className="flex items-center justify-between p-2.5 rounded-lg border">
                                        <div className="text-sm">
                                            <span className="font-bold block">إدارة المشاريع وعقود المهندسين</span>
                                            <span className="text-sm text-muted-foreground">تمنح 10 نقاط لمسؤولية الإشراف والمشروع.</span>
                                        </div>
                                        <input
                                            type="checkbox"
                                            checked={incentiveData.is_project_manager}
                                            onChange={(e) => handleFieldChange('is_project_manager', e.target.checked)}
                                            className="w-4 h-4 rounded text-brand-green focus:ring-brand-green"
                                        />
                                    </div>

                                    {/* موظف تخصصي مالي وقانوني وعقود وتدقيق */}
                                    <div className="flex items-center justify-between p-2.5 rounded-lg border">
                                        <div className="text-sm">
                                            <span className="font-bold block">موظف تخصصي (مالي/قانوني/تدقيق)</span>
                                            <span className="text-sm text-muted-foreground">يمنح 5 نقاط لحملة العناوين المالية والقانونية والرقابة.</span>
                                        </div>
                                        <input
                                            type="checkbox"
                                            checked={incentiveData.is_financial_legal}
                                            onChange={(e) => handleFieldChange('is_financial_legal', e.target.checked)}
                                            className="w-4 h-4 rounded text-brand-green focus:ring-brand-green"
                                        />
                                    </div>
                                </div>

                                <div className="space-y-3">
                                    {/* عدد اللجان المشارك بها */}
                                    <div className="space-y-1">
                                        <label className="text-sm font-bold text-muted-foreground">المشاركة في اللجان (من 0 إلى 3)</label>
                                        <Input
                                            type="number"
                                            min="0" max="3"
                                            value={incentiveData.committees_count === 0 ? "" : incentiveData.committees_count}
                                            onChange={(e) => handleFieldChange('committees_count', Math.min(3, Math.max(0, parseInt(e.target.value) || 0)))}
                                            className="text-sm"
                                        />
                                        <span className="text-sm text-brand-green font-bold">نقاط اللجان المستحقة: {incentiveData.committees_points} نقاط</span>
                                    </div>

                                    {/* حوافز المدير العام وحالات المرضى */}
                                    <div className="grid grid-cols-2 gap-2">
                                        <div className="space-y-1">
                                            <label className="text-sm font-bold text-muted-foreground">حوافز متميزة للمدير العام (0-10)</label>
                                            <Input
                                                type="number"
                                                min="0" max="10"
                                                value={incentiveData.extraordinary_points === 0 ? "" : incentiveData.extraordinary_points}
                                                onChange={(e) => handleFieldChange('extraordinary_points', Math.min(10, Math.max(0, parseFloat(e.target.value) || 0)))}
                                                className="text-sm"
                                            />
                                        </div>

                                        <div className="space-y-1">
                                            <label className="text-sm font-bold text-muted-foreground">نقاط الأمراض المستعصية (0-10)</label>
                                            <Input
                                                type="number"
                                                min="0" max="10"
                                                value={incentiveData.special_cases_points === 0 ? "" : incentiveData.special_cases_points}
                                                onChange={(e) => handleFieldChange('special_cases_points', Math.min(10, Math.max(0, parseFloat(e.target.value) || 0)))}
                                                className="text-sm"
                                            />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* 4. الخصومات والاستقطاعات الرقمية */}
                        <div className="space-y-4">
                            <h3 className="font-bold text-sm text-rose-500 border-b pb-1">4. الخصومات والاستقطاعات الرقمية (تطرح من الحافز)</h3>
                            
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                {/* أيام العقوبات */}
                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">أيام حجب العقوبات خلال الشهر</label>
                                    <Input
                                        type="number"
                                        min="0"
                                        value={incentiveData.penalty_days_deduction === 0 ? "" : incentiveData.penalty_days_deduction}
                                        onChange={(e) => handleFieldChange('penalty_days_deduction', Math.max(0, parseInt(e.target.value) || 0))}
                                        placeholder="لفت نظر 30، انذار 60، إلخ"
                                        className="text-sm"
                                    />
                                </div>

                                {/* غياب بدون عذر */}
                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">أيام الغياب بدون عذر مشروع</label>
                                    <Input
                                        type="number"
                                        min="0"
                                        value={incentiveData.unauthorized_absence_days === 0 ? "" : incentiveData.unauthorized_absence_days}
                                        onChange={(e) => handleFieldChange('unauthorized_absence_days', Math.max(0, parseInt(e.target.value) || 0))}
                                        className="text-sm"
                                    />
                                    <span className="text-[9px] text-rose-500 font-bold block mt-1">(تُخصم 3 أضعاف النقاط اليومية)</span>
                                </div>

                                {/* أيام إجازة اعتيادية */}
                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">إجازات اعتيادية براتب تام (أيام)</label>
                                    <Input
                                        type="number"
                                        min="0"
                                        value={incentiveData.regular_leave_days === 0 ? "" : incentiveData.regular_leave_days}
                                        onChange={(e) => handleFieldChange('regular_leave_days', Math.max(0, parseInt(e.target.value) || 0))}
                                        className="text-sm"
                                    />
                                    <span className="text-[9px] text-muted-foreground block mt-1">(تستقطع عدا 3 أيام في الشهر)</span>
                                </div>

                                {/* أيام إجازة مرضية */}
                                <div className="space-y-1">
                                    <label className="text-sm font-bold text-muted-foreground">إجازات مرضية خلال الشهر (أيام)</label>
                                    <Input
                                        type="number"
                                        min="0"
                                        value={incentiveData.sick_leave_days === 0 ? "" : incentiveData.sick_leave_days}
                                        onChange={(e) => handleFieldChange('sick_leave_days', Math.max(0, parseInt(e.target.value) || 0))}
                                        className="text-sm"
                                    />
                                    <span className="text-[9px] text-muted-foreground block mt-1">(تستقطع عدا 3 أيام عدا المستعصية)</span>
                                </div>

                                {/* إجازات وحجب كامل */}
                                <div className="col-span-1 md:col-span-2 grid grid-cols-2 gap-2 pt-4">
                                    <div className="flex items-center justify-between p-2 rounded border">
                                        <span className="text-sm font-bold text-rose-500">حجب كامل (إجازة &gt; 30 يوماً)</span>
                                        <input
                                            type="checkbox"
                                            checked={incentiveData.leaves_over_30_days}
                                            onChange={(e) => handleFieldChange('leaves_over_30_days', e.target.checked)}
                                            className="w-4 h-4 rounded text-rose-500 focus:ring-rose-500"
                                        />
                                    </div>

                                    <div className="flex items-center justify-between p-2 rounded border">
                                        <span className="text-sm font-bold text-rose-500">حجب كامل (أمومة/حج/دراسة)</span>
                                        <input
                                            type="checkbox"
                                            checked={incentiveData.special_leaves_hajj_maternity}
                                            onChange={(e) => handleFieldChange('special_leaves_hajj_maternity', e.target.checked)}
                                            className="w-4 h-4 rounded text-rose-500 focus:ring-rose-500"
                                        />
                                    </div>

                                    <div className="flex items-center justify-between p-2 rounded border col-span-2">
                                        <span className="text-sm font-bold text-rose-500">توقيف/سجن/حبس/سحب يد/فصل/عزل</span>
                                        <input
                                            type="checkbox"
                                            checked={incentiveData.is_fully_suspended}
                                            onChange={(e) => handleFieldChange('is_fully_suspended', e.target.checked)}
                                            className="w-4 h-4 rounded text-rose-500 focus:ring-rose-500"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* أزرار الحفظ والاعتماد */}
                        <div className="flex flex-col sm:flex-row gap-4 border-t pt-4">
                            <Button
                                onClick={() => handleSaveIncentives('draft')}
                                disabled={saving}
                                className="flex-1 py-3 font-bold text-sm bg-slate-700 hover:bg-slate-800 text-white gap-2"
                            >
                                <Save className="w-4 h-4" />
                                حفظ كمسودة
                            </Button>
                            
                            <Button
                                onClick={() => handleSaveIncentives('approved')}
                                disabled={saving}
                                className="flex-1 py-3 font-bold text-sm bg-brand-green hover:bg-brand-green/90 text-white gap-2 shadow-lg"
                            >
                                <ShieldCheck className="w-4 h-4" />
                                اعتماد وتصديق الحوافز
                            </Button>
                        </div>

                    </div>
                ) : (
                    <div className={`p-20 text-center rounded-2xl border backdrop-blur-md ${theme === 'light' ? 'bg-white/60 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                        <ClipboardList className="w-16 h-16 text-muted-foreground/30 mx-auto mb-4" />
                        <h3 className="font-bold text-lg mb-2">عرض وإعداد نقاط الحوافز</h3>
                        <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                            اختر موظفاً من قائمة البحث بالجانب الأيمن للبدء في احتساب نقاطه وإدخال التقييم المباشر والخصومات الخاصة به.
                        </p>
                    </div>
                )}
            </div>
                </div>
            )}
        </div>
    );
};