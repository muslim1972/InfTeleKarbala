import { getBaghdadTodayStr, isEmployeeDetached } from '../utils/employeeStatusHelpers';

import { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "../lib/supabase";
import { toast } from "react-hot-toast";
import { useEmployeeSearch } from "./useEmployeeSearch";
import { cleanText, cleanCertificate } from "../utils/profileUtils";
import { isDeveloperLevel } from "../utils/permissions";
import { validateStrongPassword } from "../utils/passwordPolicy";
import { useSnapshots } from "../context/SnapshotContext";

function withSavedStatus(employee: any) {
    return {
        ...employee,
        savedStatus: employee.administrative_status,
        savedDetachment: employee.admin_status_detachment_date,
        savedStatusDetails: {
            administrative_status: employee.administrative_status,
            admin_status_detachment_date: employee.admin_status_detachment_date,
            admin_status_entity: employee.admin_status_entity,
            admin_status_order_number: employee.admin_status_order_number,
            admin_status_order_date: employee.admin_status_order_date,
        },
        admin_status_return_date: null,
    };
}

export function statusTransition(employee: any) {
    const today = getBaghdadTodayStr();
    const next = employee?.is_retired ? null : employee?.administrative_status;
    const closing = !!employee?.savedStatus && next !== employee.savedStatus
        && (!employee.savedDetachment || employee.savedDetachment <= today);
    const returnDate = closing
        ? (next ? employee.admin_status_detachment_date : employee.admin_status_return_date)
        : null;
    const locked = employee?.savedStatus !== 'deceased' && isEmployeeDetached(employee?.savedStatusDetails, today);
    return { next, closing, returnDate, today, locked };
}

export const useEmployeeManager = (currentUser: any, setActiveTab?: (tab: string) => void, detailsRef?: React.RefObject<HTMLDivElement>) => {
    const { isHistorical, historicalSnapshot, getHistoricalData } = useSnapshots();

    // 1. Loading State
    const [loading, setLoading] = useState(false);

    // 2. Add Employee Form State
    const [formData, setFormData] = useState({
        username: "",
        password: "",
        full_name: "",
        job_number: "",
        gender: "male",
        birth_date: "",
        role: "user",
        admin_role: null as string | null,
        department_id: null as string | null
    });

    // 3. Search & Manage Employees State
    const [searchJobNumber, setSearchJobNumber] = useState("");
    const [suggestions, setSuggestions] = useState<any[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [searchExpanded, setSearchExpanded] = useState(false);

    const [selectedEmployee, setSelectedEmployee] = useState<any>(null);
    const [financialData, setFinancialData] = useState<any>(null);
    const [adminData, setAdminData] = useState<any>(null);
    const [yearlyData, setYearlyData] = useState<any[]>([]);

    // 4. Five Year Leave State
    const [activeFiveYearLeave, setActiveFiveYearLeave] = useState<any>(null);
    const [showFiveYearLeaveModal, setShowFiveYearLeaveModal] = useState(false);
    const [showFiveYearLeaveHistoryModal, setShowFiveYearLeaveHistoryModal] = useState(false);
    const [newFiveYearLeave, setNewFiveYearLeave] = useState<any>({
        order_number: '',
        order_date: '',
        start_date: '',
        end_date: ''
    });

    // 5. Admin Records State
    const [selectedAdminYear, setSelectedAdminYear] = useState(() => new Date().getFullYear());
    const [adminRecords, setAdminRecords] = useState<{
        thanks: any[];
        committees: any[];
        penalties: any[];
        leaves: any[];
    }>({
        thanks: [],
        committees: [],
        penalties: [],
        leaves: []
    });

    // 6. Field Permissions State
    const [fieldPermissions, setFieldPermissions] = useState<any[]>([]);

    // 7. Profile Updater State
    const [showProfileUpdater, setShowProfileUpdater] = useState(false);

    const fetchFieldPermissions = async () => {
        try {
            const { data } = await supabase.from('field_permissions').select('*');
            if (data) setFieldPermissions(data);
        } catch (e) {
            console.error(e);
        }
    };

    useEffect(() => {
        fetchFieldPermissions();
    }, []);

    // --- Core Logic Functions ---

    // حراس منع سباق الطلبات وتلوث الحالة بين الموظفين عند التنقل السريع
    const loadSeqRef = useRef(0);
    const activeEmployeeIdRef = useRef<string | null>(null);
    const inFlightEmployeeIdRef = useRef<string | null>(null);

    // Load Employee Profile & Related Data
    const loadEmployeeData = useCallback(async (partialUser: any) => {
        const targetId = partialUser?.id;
        if (!targetId) return;

        const seq = ++loadSeqRef.current;
        activeEmployeeIdRef.current = targetId;
        inFlightEmployeeIdRef.current = targetId;

        try {
            setLoading(true);

            // Fetch FULL user
            const { data: fullUserData, error: userError } = await supabase
                .from('profiles')
                .select('*')
                .eq('id', targetId)
                .single();

            if (seq !== loadSeqRef.current) return;
            if (userError) throw userError;
            if (!fullUserData) throw new Error("تعذر جلب بيانات الموظف");

            if (fullUserData.avatar && !fullUserData.avatar_url) {
                fullUserData.avatar_url = fullUserData.avatar;
            }

            if (!fullUserData.department_id) {
                const { data: managedDepts } = await supabase
                    .rpc('get_departments_bypass_rls')
                    .select('id')
                    .eq('manager_id', fullUserData.id)
                    .limit(1);

                if (seq !== loadSeqRef.current) return;
                const managedDept = Array.isArray(managedDepts) ? managedDepts[0] : (managedDepts as any);
                if (managedDept?.id) {
                    fullUserData.department_id = managedDept.id;
                    supabase.from('profiles').update({ department_id: managedDept.id }).eq('id', fullUserData.id).then();
                }
            }

            // Fetch Financial (تاريخي من الأرشيف أو حي من القاعدة)
            let finData: any = null;
            if (isHistorical && historicalSnapshot) {
                const hist = await getHistoricalData(fullUserData.id);
                if (seq !== loadSeqRef.current) return;
                finData = hist?.financial || null;
                if (hist?.profile) {
                    if (hist.profile.job_title) fullUserData.job_title = hist.profile.job_title;
                    if (hist.profile.dept_text) fullUserData.dept_text = hist.profile.dept_text;
                    if (hist.profile.section_text) fullUserData.section_text = hist.profile.section_text;
                    if (hist.profile.unit_text) fullUserData.unit_text = hist.profile.unit_text;
                }
            } else {
                const { data: liveFin, error: finError } = await supabase
                    .from('financial_records')
                    .select('*')
                    .eq('user_id', fullUserData.id)
                    .maybeSingle();

                if (seq !== loadSeqRef.current) return;
                if (finError) throw finError;
                finData = liveFin;
            }

            const emptyFinancial = {
                user_id: fullUserData.id,
                nominal_salary: 0,
                job_title: "",
                salary_grade: "",
                salary_stage: "",
                certificate_text: "",
                certificate_percentage: 0,
                certificate_allowance: 0,
                engineering_allowance: 0,
                legal_allowance: 0,
                transport_allowance: 0,
                marital_allowance: 0,
                children_allowance: 0,
                position_allowance: 0,
                risk_allowance: 0,
                additional_50_percent_allowance: 0,
                tax_deduction_status: "",
                tax_deduction_amount: 0,
                loan_deduction: 0,
                execution_deduction: 0,
                retirement_deduction: 0,
                school_stamp_deduction: 0,
                social_security_deduction: 0,
                other_deductions: 0
            };

            let nextFinancial: any;
            let showMissingFinNotice = false;
            if (!finData) {
                nextFinancial = emptyFinancial;
                showMissingFinNotice = true;
            } else {
                const combined = { ...emptyFinancial, ...finData };
                if (combined.certificate_text) {
                    combined.certificate_text = cleanCertificate(combined.certificate_text);
                }

                if (combined.nominal_salary > 0 && combined.risk_allowance > 0) {
                    const rawPerc = (combined.risk_allowance / combined.nominal_salary) * 100;
                    combined.risk_percentage = Math.round(rawPerc / 5) * 5 + "";
                }

                if (combined.certificate_percentage !== null && combined.certificate_percentage !== undefined) {
                    let p = Number(combined.certificate_percentage);
                    if (!isNaN(p) && p > 0 && p <= 1.5) {
                        p = Math.round(p * 100);
                    }
                    combined.certificate_percentage = String(p);
                }

                nextFinancial = combined;
            }

            // Fetch Admin, Yearly & Five Year Leaves in parallel before atomic state commit
            const [admRes, yRes, fylRes] = await Promise.all([
                supabase
                    .from('administrative_summary')
                    .select('*')
                    .eq('user_id', fullUserData.id)
                    .maybeSingle(),
                supabase
                    .from('yearly_records')
                    .select('*')
                    .eq('user_id', fullUserData.id)
                    .order('year', { ascending: false }),
                supabase
                    .from('five_year_leaves')
                    .select('*')
                    .eq('user_id', fullUserData.id)
                    .order('created_at', { ascending: false })
            ]);

            if (seq !== loadSeqRef.current) return;

            // التزام ذري كامل للحالة دفعة واحدة لمنع اختلاط سجل مالي لموظف مع ملف موظف آخر
            setSelectedEmployee(withSavedStatus(fullUserData));
            setSearchExpanded(false);
            setFinancialData(nextFinancial);

            if (!admRes.error) {
                setAdminData(admRes.data || {
                    user_id: fullUserData.id,
                    remaining_leave_balance: 0,
                    five_year_law_leaves: 0,
                    disengagement_date: null,
                    resumption_date: null
                });
            }

            if (!yRes.error) setYearlyData(yRes.data || []);

            setActiveFiveYearLeave(!fylRes.error && fylRes.data && fylRes.data.length > 0 ? fylRes.data[0] : null);
            setNewFiveYearLeave({ order_number: '', order_date: '', start_date: '', end_date: '' });

            if (showMissingFinNotice) {
                if (!isHistorical) {
                    toast.success("الموظف موجود (يرجى إدخال بيانات الراتب الجديدة)");
                } else {
                    toast("لا يوجد قيد مالي لهذا الموظف في الأرشيف المختار", { icon: 'ℹ️' });
                }
            } else {
                toast.success("تم جلب بيانات الموظف بنجاح");
            }
        } catch (error: any) {
            if (seq === loadSeqRef.current) {
                console.error(error);
                toast.error(error.message || "حدث خطأ أثناء تحميل البيانات");
            }
        } finally {
            if (seq === loadSeqRef.current) {
                inFlightEmployeeIdRef.current = null;
                setLoading(false);
            }
        }
    }, [isHistorical, historicalSnapshot, getHistoricalData]);

    const refreshSelectedEmployee = useCallback(() => {
        const targetId = activeEmployeeIdRef.current || selectedEmployee?.id;
        if (!targetId) return;
        if (inFlightEmployeeIdRef.current === targetId) return;
        loadEmployeeData({ id: targetId });
    }, [selectedEmployee?.id, loadEmployeeData]);

    // تحديث بيانات الموظف المختار تلقائياً عند تبديل الشهر التاريخي
    useEffect(() => {
        const targetId = activeEmployeeIdRef.current || selectedEmployee?.id;
        if (targetId) {
            loadEmployeeData({ id: targetId });
        }
    }, [historicalSnapshot?.id, isHistorical]);

    // Search Job Number
    const handleSearch = async (specificJobNumber?: string) => {
        const trimmedSearch = specificJobNumber || searchJobNumber.trim();
        if (!trimmedSearch) return;
        setLoading(true);
        try {
            const { data: userData, error: userError } = await supabase
                .from('profiles')
                .select('id')
                .or(`job_number.eq.${trimmedSearch},username.eq.${trimmedSearch}`)
                .maybeSingle();

            if (userError) throw userError;

            if (!userData) {
                toast.error("الموظف غير موجود برقم: " + trimmedSearch);
                activeEmployeeIdRef.current = null;
                setSelectedEmployee(null);
                setFinancialData(null);
                setLoading(false);
                return;
            }

            await loadEmployeeData({ id: userData.id });
        } catch (error: any) {
            toast.error(error.message);
            setLoading(false);
        }
    };

    // Update Employee
    const handleUpdateEmployee = async () => {
        if (isHistorical) {
            toast.error("لا يمكن التعديل: أنت في وضع استعراض أرشيف شهر مغلق رسمياً", { icon: '🔒' });
            return;
        }
        if (!selectedEmployee || !financialData) return;
        if (!currentUser) return;

        // حارس منع اختلاط الحالة: رفض الحفظ إذا كان السجل المالي المحمّل لا يعود للموظف المختار حالياً
        if (financialData.user_id && financialData.user_id !== selectedEmployee.id) {
            toast.error("تم رصد عدم تطابق بين ملف الموظف والبيانات المالية؛ جارٍ إعادة المزامنة بأمان، يرجى المحاولة بعد لحظة.");
            await loadEmployeeData({ id: selectedEmployee.id });
            return;
        }

        const full_name = selectedEmployee.full_name?.trim();
        const job_number = selectedEmployee.job_number?.trim();
        const username = selectedEmployee.username?.trim();
        const password = selectedEmployee.password?.trim();

        if (!full_name || !job_number || !username) {
            toast.error("تأكد من ملء الحقول الأساسية");
            return;
        }

        const { next, closing, returnDate, today, locked } = statusTransition(selectedEmployee);
        if (locked && next !== 'deceased' && (closing ||
            selectedEmployee.savedDetachment !== selectedEmployee.admin_status_detachment_date)) {
            toast.error("يتطلب إنهاء الإعفاء الساري اعتماد طلب مباشرة من تبويب الطلبات");
            return;
        }
        if ((next === 'study_leave' || next === 'special_exemption') &&
            (!selectedEmployee.admin_status_order_number?.trim() || !selectedEmployee.admin_status_order_date)) {
            toast.error("أدخل رقم الكتاب أو الأمر الإداري وتاريخه");
            return;
        }
        if (next === 'special_exemption' && !selectedEmployee.admin_status_entity?.trim()) {
            toast.error("أدخل سبب الإعفاء من البصمة");
            return;
        }
        if (next && (next !== selectedEmployee.savedStatus || selectedEmployee.savedDetachment)
            && !selectedEmployee.admin_status_detachment_date) {
            toast.error("أدخل تاريخ الانفكاك لتحديد بداية الإعفاء من البصمة");
            return;
        }

        if (closing && (!returnDate || returnDate > today ||
            (selectedEmployee.savedDetachment && returnDate <= selectedEmployee.savedDetachment))) {
            toast.error("أدخل تاريخ المباشرة بعد تاريخ الانفكاك وبما لا يتجاوز اليوم");
            return;
        }

        if (password) {
            const pwCheck = validateStrongPassword(password);
            if (!pwCheck.valid) {
                toast.error(pwCheck.reason || "كلمة المرور يجب أن تكون 8 مراتب على الأقل وتحتوي على حرف ورقم ورمز خاص");
                return;
            }
        }

        setLoading(true);
        try {
            const passwordUpdatePayload: any = {};

            // 1. Sync with Auth and Hash if password was provided
            if (password) {
                const { data: newHash, error: hashErr } = await supabase.rpc('hash_password', { password });
                if (hashErr) throw new Error("فشل تشفير كلمة المرور: " + hashErr.message);

                const { error: syncError } = await supabase.rpc('rpc_sync_user_auth', {
                    p_user_id: selectedEmployee.id,
                    p_email: `${job_number}@inftele.com`,
                    p_password: password
                });

                if (syncError) throw new Error("فشل مزامنة بيانات الدخول: " + syncError.message);
                
                passwordUpdatePayload.password_hash = newHash;
                passwordUpdatePayload.password = password;
            }

            const certText = financialData.certificate_text?.trim() || '';
            const certPerc = Number(financialData.certificate_percentage || 0);
            const stripAl = (t: string) => t.replace(/^ال/, '');
            let expectedPerc = 0;
            const normalizedCert = stripAl(certText).replace(/ى/g, 'ي');

            if (normalizedCert.includes('دكتوراه')) expectedPerc = 150;
            else if (normalizedCert.includes('ماجستير')) expectedPerc = 125;
            else if (normalizedCert.includes('دبلوم عالي')) expectedPerc = 55;
            else if (normalizedCert.includes('بكلوريوس') || normalizedCert.includes('بكالوريوس')) expectedPerc = 45;
            else if (normalizedCert.includes('دبلوم')) expectedPerc = 35;
            else if (normalizedCert.includes('اعدادية')) expectedPerc = 25;
            else if (normalizedCert.includes('متوسطة') || normalizedCert.includes('ابتدائية') || normalizedCert.includes('يقرأ ويكتب') || normalizedCert.includes('امي')) expectedPerc = 15;

            if (certPerc !== expectedPerc && certText) {
                toast.error(`خطأ: شهادة "${certText}" نسبةها يجب أن تكون ${expectedPerc}%`);
                setLoading(false);
                return;
            }

            const updateProfile = supabase
                .from('profiles')
                .update({
                    full_name, job_number, username,
                    ...passwordUpdatePayload,
                    role: selectedEmployee.role,
                    admin_role: selectedEmployee.role === 'admin' ? (selectedEmployee.admin_role || 'developer') : null,
                    department_id: selectedEmployee.department_id,
                    avatar: selectedEmployee.avatar_url || selectedEmployee.avatar,
                    specialization: selectedEmployee.specialization,
                    graduation_year: selectedEmployee.graduation_year,
                    appointment_date: selectedEmployee.appointment_date,
                    gender: selectedEmployee.gender,
                    birth_date: selectedEmployee.birth_date,
                    work_nature: selectedEmployee.work_nature,
                    dept_text: cleanText(selectedEmployee.dept_text),
                    section_text: cleanText(selectedEmployee.section_text),
                    unit_text: cleanText(selectedEmployee.unit_text),
                    mother_name: selectedEmployee.mother_name,
                    phone_number: selectedEmployee.phone_number,
                    general_specialization: selectedEmployee.general_specialization,
                    position_title: selectedEmployee.position_title,
                    reinstatement_date: selectedEmployee.reinstatement_date,
                    leave_date: selectedEmployee.leave_date,
                    reinstatement_type: selectedEmployee.reinstatement_type,
                    is_retired: selectedEmployee.is_retired ?? false,
                    retirement_date: selectedEmployee.retirement_date || null,
                    retirement_note: selectedEmployee.retirement_note || null,
                    administrative_status: selectedEmployee.is_retired ? null : (selectedEmployee.administrative_status || null),
                    admin_status_return_date: returnDate || null,
                    admin_status_entity: next === 'secondment' || next === 'special_exemption' ? selectedEmployee.admin_status_entity?.trim() || null : null,
                    admin_status_order_number: (selectedEmployee.is_retired || !selectedEmployee.administrative_status) ? null : (selectedEmployee.admin_status_order_number || null),
                    admin_status_order_date: (selectedEmployee.is_retired || !selectedEmployee.administrative_status) ? null : (selectedEmployee.admin_status_order_date || null),
                    admin_status_detachment_date: (selectedEmployee.is_retired || !selectedEmployee.administrative_status) ? null : (selectedEmployee.admin_status_detachment_date || null),
                    updated_at: new Date().toISOString(),
                    last_modified_by: currentUser.id,
                    last_modified_by_name: currentUser.full_name,
                    last_modified_at: new Date().toISOString()
                })
                .eq('id', selectedEmployee.id);
            // لا تُعد تفعيل إعفاء انتهى بالمباشرة أثناء فتح شاشة التعديل.
            if (selectedEmployee.savedStatus) updateProfile.eq('administrative_status', selectedEmployee.savedStatus);
            else updateProfile.is('administrative_status', null);
            if (selectedEmployee.savedDetachment) updateProfile.eq('admin_status_detachment_date', selectedEmployee.savedDetachment);
            else updateProfile.is('admin_status_detachment_date', null);
            const { data: savedProfile, error: userError } = await updateProfile
                .select('administrative_status, admin_status_detachment_date, admin_status_history, admin_status_entity, admin_status_order_number, admin_status_order_date')
                .maybeSingle();
            if (userError) throw userError;
            if (!savedProfile) throw new Error("تغيّرت الحالة الإدارية أو تعذّر حفظها. أعد فتح ملف الموظف وراجع الحالة.");
            setSelectedEmployee((current: any) => current?.id === selectedEmployee.id
                ? withSavedStatus({ ...current, ...savedProfile, password: '' })
                : current);

            // حذف id دائماً عند الحفظ بـ onConflict:'user_id' حتى لا يحاول Postgres تحديث المفتاح الأساسي id فيصطدم بـ financial_records_pkey
            const { id: _finId, created_at: _finCreatedAt, risk_percentage: _risk_percentage, ...financialPayload } = financialData;
            const { data: savedFin, error: finError } = await supabase
                .from('financial_records')
                .upsert({
                    ...financialPayload,
                    user_id: selectedEmployee.id,
                    updated_at: new Date().toISOString(),
                    last_modified_by: currentUser.id,
                    last_modified_by_name: currentUser.full_name,
                    last_modified_at: new Date().toISOString()
                }, { onConflict: 'user_id' })
                .select()
                .maybeSingle();
            if (finError) throw finError;
            if (savedFin) {
                setFinancialData(savedFin);
            }

            if (adminData) {
                const { id: _admId, created_at: _admCreatedAt, ...adminPayload } = adminData;
                const { data: savedAdm, error: admError } = await supabase
                    .from('administrative_summary')
                    .upsert({
                        ...adminPayload,
                        user_id: selectedEmployee.id,
                        updated_at: new Date().toISOString(),
                        last_modified_by: currentUser.id,
                        last_modified_by_name: currentUser.full_name,
                        last_modified_at: new Date().toISOString()
                    }, { onConflict: 'user_id' })
                    .select()
                    .maybeSingle();
                if (admError) throw admError;
                if (savedAdm) {
                    setAdminData(savedAdm);
                }
            }

            if (yearlyData && yearlyData.length > 0) {
                const { error: yError } = await supabase
                    .from('yearly_records')
                    .upsert(yearlyData.map(r => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: 'user_id,year' });
                if (yError) throw yError;
            }

            toast.success("تم حفظ التعديلات بنجاح");
        } catch (error: any) {
            const rawMsg = String(error?.message || '');
            if (rawMsg.includes('financial_records_pkey') || rawMsg.includes('duplicate key')) {
                toast.error("حدث تعارض في معرف السجل المالي أثناء التزامن؛ يرجى إعادة اختيار الموظف والمحاولة مجدداً.");
            } else {
                toast.error(rawMsg || "فشل في حفظ التعديلات");
            }
        } finally {
            setLoading(false);
        }
    };

    // Save New Employee
    const handleSaveEmployee = async (e: React.FormEvent) => {
        e.preventDefault();
        if (isHistorical) {
            toast.error("لا يمكن الإضافة أو التعديل: أنت في وضع استعراض أرشيف شهر مغلق رسمياً", { icon: '🔒' });
            return;
        }
        
        const full_name = formData.full_name?.trim();
        const job_number = formData.job_number?.trim();
        const password = formData.password?.trim();

        // 1. التحقق الصارم والمفصل للحقول الإلزامية برقم ورسالة واضحة
        if (!full_name || full_name.length < 3) {
            toast.error("يرجى إدخال الاسم الكامل للموظف (ثلاثي أو رباعي)");
            return;
        }

        if (!job_number) {
            toast.error("يرجى إدخال الرقم الوظيفي الموحد للموظف");
            return;
        }

        if (!/^\d+$/.test(job_number)) {
            toast.error("الرقم الوظيفي يجب أن يحتوي على أرقام فقط بدون مسافات أو رموز");
            return;
        }

        if (!formData.department_id) {
            toast.error("يرجى اختيار التشكيل الإداري (المرجع / القسم) للموظف");
            return;
        }

        const cleanUsername = (formData.username || '').trim().replace(/\s+/g, ' ');

        if (!cleanUsername) {
            toast.error("يرجى كتابة اسم المستخدم المؤقت للدخول");
            return;
        }

        const pwCheck = validateStrongPassword(password || '');
        if (!pwCheck.valid) {
            toast.error(pwCheck.reason || "كلمة المرور المؤقتة غير مطابقة للضوابط الأمنية");
            return;
        }

        setLoading(true);
        try {
            const [{ data: byJob }, { data: byUser }] = await Promise.all([
                supabase.from('profiles').select('id, job_number').eq('job_number', job_number).limit(1),
                supabase.from('profiles').select('id, username').eq('username', cleanUsername).limit(1)
            ]);

            if (byJob && byJob.length > 0) {
                toast.error("هذا الرقم الوظيفي مستخدم بالفعل!");
                setLoading(false);
                return;
            }
            if (byUser && byUser.length > 0) {
                toast.error("اسم المستخدم هذا موجود بالفعل!");
                setLoading(false);
                return;
            }

            const email = `${job_number}@inftele.com`;
            const newUserId = crypto.randomUUID();

            // Sync with Auth via Edge Function
            const { data: syncData, error: syncError } = await supabase.functions.invoke('admin-sync-auth', {
                body: {
                    user_id: newUserId,
                    email: email,
                    password: password
                }
            });
            if (syncError) {
                let detail = syncError.message;
                try {
                    // Try to read the actual error body from the response
                    if (syncError.context && typeof syncError.context.json === 'function') {
                        const body = await syncError.context.json();
                        detail = body?.error || detail;
                    } else if (syncData?.error) {
                        detail = syncData.error;
                    }
                } catch { /* ignore parse error */ }

                // تحسين رسائل أخطاء المصادقة لتكون مفهومة وباللغة العربية
                if (detail.includes('already been registered') || detail.includes('already registered')) {
                    throw new Error(`الرقم الوظيفي (${job_number}) مسجل مسبقاً في نظام الحسابات والمصادقة (Auth). يرجى التأكد من الرقم الوظيفي وعدم تكراره.`);
                }
                throw new Error(detail);
            }

            // Use the ID returned by the edge function (may differ if email already existed)
            const actualUserId = syncData?.user_id || newUserId;
            const finalGovernorate = currentUser?.governorate || sessionStorage.getItem('selectedGovernorate');

            if (!finalGovernorate) {
                toast.error("لم يتم العثور على المحافظة. يرجى تسجيل الخروج والدخول مرة أخرى لتحديث جلستك.");
                setLoading(false);
                return;
            }

            // تنظيف الحقول الاختيارية لمنع أخطاء syntax مثل إرسال سلسلة فارغة لحقل date في postgres
            const safeBirthDate = (formData.birth_date && String(formData.birth_date).trim()) ? String(formData.birth_date).trim() : null;
            const safeDeptId = formData.department_id || null;
            const isEmployeeAdmin = formData.role === 'admin';
            const safeAdminRole = isEmployeeAdmin ? (formData.admin_role || 'general') : null;

            const { data: user, error: userError } = await supabase
                .from('profiles')
                .insert([{ 
                    ...formData, 
                    id: actualUserId, 
                    full_name, 
                    job_number, 
                    username: cleanUsername, 
                    role: formData.role || 'user',
                    admin_role: safeAdminRole, // عزل صارم: لا يحمل الموظف العادي أي admin_role أبداً
                    birth_date: safeBirthDate,
                    department_id: safeDeptId,
                    password: null, // Don't store plain text
                    password_hash: syncData.hash, // Use hash returned from Edge Function
                    updated_at: new Date().toISOString(),
                    governorate: finalGovernorate
                }])
                .select().single();
            if (userError) throw userError;

            await supabase
                .from('financial_records')
                .upsert([{ user_id: user.id, nominal_salary: 0 }], { onConflict: 'user_id', ignoreDuplicates: true });

            toast.success("تم إضافة الموظف بنجاح، جارِ الانتقال...");
            setSearchJobNumber(job_number);
            activeEmployeeIdRef.current = user.id;
            if (setActiveTab) setActiveTab('admin_manage');
            
            setSelectedEmployee(user);
            setFinancialData({ user_id: user.id, nominal_salary: 0 });

            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (detailsRef?.current) detailsRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
            });

            setFormData({ username: "", password: "", full_name: "", job_number: "", gender: "male", birth_date: "", role: "user", admin_role: null, department_id: null });
        } catch (error: any) {
            toast.error("فشل إكمال العملية: " + error.message);
        } finally {
            setLoading(false);
        }
    };

    const handleDeleteEmployee = async () => {
        if (!selectedEmployee) return;
        if (selectedEmployee.job_number === '103130486' || selectedEmployee.full_name.includes('مسلم عقيل')) {
            toast.error("لا يمكن حذف حساب مدير النظام المطور!");
            return;
        }
        if (!currentUser?.full_name?.includes('مسلم عقيل') && !currentUser?.full_name?.includes('مسلم قيل')) {
            toast.error("عذراً، فقط مدير النظام يمكنه الحذف.");
            return;
        }

        const confirmDelete = window.confirm(`تأكيد حذف: ${selectedEmployee.full_name}؟`);
        if (!confirmDelete) return;

        const confirmJobNumber = window.prompt(`لتأكيد الحذف، اكتب الرقم الوظيفي (${selectedEmployee.job_number}):`);
        if (confirmJobNumber !== selectedEmployee.job_number) return;

        setLoading(true);
        try {
            // استخدام دالة الحذف الشاملة الجديدة
            const { error: deleteError } = await supabase.rpc('rpc_delete_user_robust', { 
                p_user_id: selectedEmployee.id 
            });
            
            if (deleteError) throw deleteError;

            toast.success("تم حذف الموظف وكافة متعلقاته بنجاح");
            activeEmployeeIdRef.current = null;
            setSelectedEmployee(null); 
            setFinancialData(null); 
            setAdminData(null); 
            setYearlyData([]); 
            setSearchJobNumber('');
        } catch (error: any) {
            console.error("Delete Error:", error);
            toast.error(error.message || "فشل في حذف الموظف. تأكد من تنفيذ سكربت الحذف الجديد في قاعدة البيانات.");
        } finally {
            setLoading(false);
        }
    };

    // Five Year Leave Create
    const handleCreateFiveYearLeave = async () => {
        if (!newFiveYearLeave.order_number || !newFiveYearLeave.order_date || !newFiveYearLeave.start_date) {
            toast.error("يرجى ملء جميع حقلي الأمر وتاريخ الانفكاك."); return;
        }
        setLoading(true);
        try {
            await supabase.from('five_year_leaves').insert({
                user_id: selectedEmployee.id, ...newFiveYearLeave, status: 'active',
                created_by: currentUser?.id, created_by_name: currentUser?.full_name
            });
            if (financialData?.id) {
                await supabase.from('financial_records').update({
                    is_five_year_leave: true, leave_start_date: newFiveYearLeave.start_date, leave_end_date: newFiveYearLeave.end_date
                }).eq('id', financialData.id);
            }
            toast.success("تم تفعيل إجازة الخمس سنوات بنجاح.");
            await loadEmployeeData(selectedEmployee);
        } catch (e: any) {
            toast.error(e.message || "حدث خطأ أثناء تفعيل الإجازة.");
        } finally {
            setLoading(false);
        }
    };

    const handleNewFiveYearLeaveChange = (field: string, value: string) => {
        setNewFiveYearLeave((prev: any) => {
            const next = { ...prev, [field]: value };
            if (field === 'start_date' && value) {
                const date = new Date(value);
                date.setFullYear(date.getFullYear() + 5);
                next.end_date = date.toISOString().split('T')[0];
            }
            return next;
        });
    };

    const handleFiveYearLeaveChange = (checked: boolean) => {
        if (!financialData) return;
        setFinancialData({ ...financialData, is_five_year_leave: checked });
        toast.success(checked ? "تم تأشير الموظف بإجازة 5 سنوات" : "تم إزالة التأشير");
    };

    // Admin Records
    const fetchAdminRecords = async () => {
        if (!selectedEmployee) return;
        setLoading(true);
        try {
            const [thanks, committees, penalties, leaves] = await Promise.all([
                supabase.from('thanks_details').select('*').eq('user_id', selectedEmployee.id).eq('year', selectedAdminYear),
                supabase.from('committees_details').select('*').eq('user_id', selectedEmployee.id).eq('year', selectedAdminYear),
                supabase.from('penalties_details').select('*').eq('user_id', selectedEmployee.id).eq('year', selectedAdminYear),
                supabase.from('leaves_details').select('*').eq('user_id', selectedEmployee.id).eq('year', selectedAdminYear)
            ]);
            setAdminRecords({ thanks: thanks.data || [], committees: committees.data || [], penalties: penalties.data || [], leaves: leaves.data || [] });
        } catch {
            toast.error("فشل جلب السجلات");
        } finally {
            setLoading(false);
        }
    };

    const handleSaveRecord = async (type: 'thanks' | 'committees' | 'penalties' | 'leaves', data: any) => {
        if (!selectedEmployee || !currentUser?.id) return;
        const isNewRecord = !data.id;
        // استنتاج السنة الفعلية من تاريخ السجل نفسه
        const dateValue: string | undefined = data.book_date || data.start_date || data.penalty_date;
        const parsedDateYear = dateValue && /^\d{4}/.test(dateValue) ? parseInt(dateValue.slice(0, 4), 10) : NaN;
        const targetYear = !isNaN(parsedDateYear) ? parsedDateYear : selectedAdminYear;

        setLoading(true);
        try {
            await supabase.from(`${type}_details`).upsert([{
                ...data, user_id: selectedEmployee.id, year: targetYear,
                last_modified_by: currentUser.id, last_modified_by_name: currentUser.full_name, last_modified_at: new Date().toISOString()
            }]);

            if (isNewRecord) {
                const fieldsMap: any = { thanks: 'thanks_books_count', committees: 'committees_count', penalties: 'penalties_count', leaves: 'leaves_taken' };
                const field = fieldsMap[type];
                if (field) {
                    const yearRec = yearlyData.find(yr => yr.year === targetYear);
                    if (yearRec) await supabase.from('yearly_records').update({ [field]: (yearRec[field] || 0) + 1 }).eq('id', yearRec.id);
                    else await supabase.from('yearly_records').insert({ user_id: selectedEmployee.id, year: targetYear, [field]: 1 });
                    
                    const { data: yData } = await supabase.from('yearly_records').select('*').eq('user_id', selectedEmployee.id).order('year', { ascending: false });
                    setYearlyData(yData || []);
                }
            }
            toast.success(isNewRecord ? "تم إضافة السجل" : "تم تحديث السجل");
            if (targetYear !== selectedAdminYear) {
                setSelectedAdminYear(targetYear);
            } else {
                fetchAdminRecords();
            }
        } catch (error: any) {
            toast.error("فشل الحفظ: " + error.message);
        } finally {
            setLoading(false);
        }
    };

    const handleDeleteRecord = async (type: 'thanks' | 'committees' | 'penalties' | 'leaves', id: string) => {
        if (!confirm("تأكيد حذف السجل؟")) return;
        setLoading(true);
        try {
            const existingItem = (adminRecords[type] || []).find((item: any) => item.id === id);
            const targetYear = existingItem?.year || selectedAdminYear;

            await supabase.from(`${type}_details`).delete().eq('id', id);
            
            const fieldsMap: any = { thanks: 'thanks_books_count', committees: 'committees_count', penalties: 'penalties_count', leaves: 'leaves_taken' };
            const field = fieldsMap[type];
            if (field) {
                const yearRec = yearlyData.find(yr => yr.year === targetYear);
                if (yearRec && (yearRec[field] || 0) > 0) {
                    await supabase.from('yearly_records').update({ [field]: (yearRec[field] || 0) - 1 }).eq('id', yearRec.id);
                }
                const { data: yData } = await supabase.from('yearly_records').select('*').eq('user_id', selectedEmployee.id).order('year', { ascending: false });
                setYearlyData(yData || []);
            }
            toast.success("تم الحذف");
            fetchAdminRecords();
        } catch (error: any) {
            toast.error("فشل الحذف: " + error.message);
        } finally {
            setLoading(false);
        }
    };

    // Auto-search Suggestions (powered by global useEmployeeSearch hook)
    const _empSearch = useEmployeeSearch({
        selectFields: 'id, full_name, job_number, username, role',
        limit: 50,
        debounceMs: 300,
        enabled: searchExpanded
    });

    // مزامنة searchJobNumber مع الخطاف العالمي
    useEffect(() => {
        _empSearch.setQuery(searchJobNumber);
    }, [searchJobNumber]);

    // مزامنة نتائج الخطاف مع suggestions
    useEffect(() => {
        setSuggestions(_empSearch.results);
        setShowSuggestions(_empSearch.results.length > 0);
    }, [_empSearch.results]);

    // ----------------------------
    // Financial Fields Definition
    // ----------------------------
    const financialFields = {
        basic: [
            {
                key: 'job_title',
                label: 'العنوان الوظيفي',
                options: [
                    'ر. مهندسين اقدم اول', 'ر. مهندسين اقدم', 'ر. مهندسين', 'مهندس', 'م. مهندس',
                    'ر. مبرمجين اقدم اول', 'ر. مبرمجين اقدم', 'ر. مبرمجين', 'مبرمج', 'م. مبرمج',
                    'ر. مشغلين اقدم اول', 'ر. مشغلين اقدم', 'ر. مشغلين', 'مشغل حاسبة', 'م. مشغل حاسبة',
                    'مدير فني اقدم', 'مدير فني', 'فني اقدم', 'فني', 'عامل خدمة', 'عقد', 'أجير يومي'
                ]
            },
            { key: 'salary_grade', label: 'الدرجة في سلم الرواتب', options: Array.from({ length: 10 }, (_, i) => (i + 1).toString()) },
            { key: 'salary_stage', label: 'المرحلة في الدرجة الوظيفية', options: Array.from({ length: 10 }, (_, i) => (i + 1).toString()) },
            { key: 'certificate_text', label: 'التحصيل الدراسي', options: ['دكتوراه', 'ماجستير', 'دبلوم عالي', 'بكالوريوس', 'دبلوم', 'الاعدادية', 'المتوسطة', 'الابتدائية', 'يقرأ ويكتب', 'أمي'] },
            { key: 'certificate_percentage', label: 'نسبة م.الشهادة', suffix: '%', options: ['0', '15', '25', '35', '45', '55', '75', '85', '100', '125', '150'] },
            { key: 'nominal_salary', label: 'الراتب الاسمي', isMoney: true },
            { key: 'risk_percentage', label: 'الخطورة %', suffix: '%', options: Array.from({ length: 20 }, (_, i) => ((i + 1) * 5).toString()) },
        ],
        allowances: [
            { key: 'certificate_allowance', label: 'م. الشهادة', isMoney: true },
            { key: 'engineering_allowance', label: 'م. هندسية', isMoney: true, disabled: true },
            { key: 'legal_allowance', label: 'م. القانونية', isMoney: true, disabled: true },
            { 
                key: 'transport_allowance', 
                label: 'م. النقل', 
                isMoney: true, 
                options: [
                    { value: '0', label: 'بلا' },
                    { value: '20000', label: '20000' },
                    { value: '30000', label: '30000' },
                    { value: '40000', label: '40000' },
                    { value: '50000', label: '50000' },
                    { value: '60000', label: '60000' }
                ] 
            },
            { key: 'marital_allowance', label: 'م. الزوجية', isMoney: true },
            { key: 'children_allowance', label: 'م. الاطفال', isMoney: true },
            { key: 'position_allowance', label: 'م. المنصب', isMoney: true },
            { key: 'risk_allowance', label: 'م. الخطورة', isMoney: true, disabled: true },
            { key: 'additional_50_percent_allowance', label: 'م. اضافية 50%', isMoney: true },
        ],
        deductions: [
            { key: 'tax_deduction_status', label: 'حالة الاستقطاع الضريبي' },
            { key: 'tax_deduction_amount', label: 'الاستقطاع الضريبي', isMoney: true, disabled: true },
            { key: 'loan_deduction', label: 'استقطاع مبلغ القرض', isMoney: true },
            { key: 'execution_deduction', label: 'استقطاع مبالغ التنفيذ', isMoney: true },
            { key: 'retirement_deduction', label: 'استقطاع التقاعد', isMoney: true, disabled: true },
            { key: 'school_stamp_deduction', label: 'استقطاع طابع مدرسي', isMoney: true, disabled: true },
            { key: 'social_security_deduction', label: 'استقطاع الحماية الاجتماعية', isMoney: true, disabled: true },
            { key: 'other_deductions', label: 'استقطاع مبلغ مطروح', isMoney: true },
        ]
    };

    const handleFinancialChange = (key: string, value: any) => {
        if (!financialData) return;
        const newData = { ...financialData, [key]: value };

        if (key === 'certificate_text') {
            let perc = 0;
            const t = value.trim();
            if (t.includes('دكتوراه')) perc = 150;
            else if (t.includes('ماجستير')) perc = 125;
            else if (t.includes('دبلوم عالي') || t.includes('دبلو م عالي')) perc = 55;
            else if (t.includes('بكلوريوس') || t.includes('بكالوريوس')) perc = 45;
            else if (t.includes('دبلوم') || t.includes('معهد')) perc = 35;
            else if (t.includes('الاعدادية') || t.includes('اعدادية')) perc = 25;
            else if (t.includes('المتوسطة') || t.includes('الابتدائية') || t.includes('يقرأ ويكتب') || t.includes('أمي') || t.includes('دون')) perc = 15;

            if (perc > 0 || t.includes('يقرأ') || t.includes('أمي')) newData.certificate_percentage = perc;
        }

        if (key === 'certificate_percentage') {
            const p = Number(value);
            if (p === 150) newData.certificate_text = 'دكتوراه';
            else if (p === 125) newData.certificate_text = 'ماجستير';
            else if (p === 55) newData.certificate_text = 'دبلوم عالي';
            else if (p === 45) newData.certificate_text = 'بكالوريوس';
            else if (p === 35) newData.certificate_text = 'دبلوم';
            else if (p === 25) newData.certificate_text = 'الاعدادية';
            else if (p === 15) {
                const current = (newData.certificate_text || '').trim();
                const isBasic = /(متوسط|ابتدائ|دون|أمي|امي|يقرأ)/.test(current);
                if (!isBasic) newData.certificate_text = 'الابتدائية';
            }
        }

        if (key === 'certificate_text' || key === 'certificate_percentage' || key === 'nominal_salary') {
            const nominal = parseFloat(String(newData.nominal_salary || '0').replace(/[^0-9.]/g, '') || '0');
            let certP = parseFloat(String(newData.certificate_percentage || '0') || '0');
            if (!isNaN(certP) && certP > 0 && certP <= 1.5) {
                certP = Math.round(certP * 100);
            }
            if (!isNaN(nominal) && !isNaN(certP) && nominal > 0) {
                newData.certificate_allowance = Math.round(nominal * (certP / 100));
            } else {
                newData.certificate_allowance = 0;
            }
        }

        if (key === 'transport_allowance') {
            newData.transport_allowance = Number(value) || 0;
        }

        if (key === 'risk_percentage' || key === 'nominal_salary') {
            const nominal = parseFloat(String(newData.nominal_salary || '0').replace(/[^0-9.]/g, '') || '0');
            const riskP = parseFloat(String(newData.risk_percentage || '0') || '0');
            if (!isNaN(nominal) && !isNaN(riskP)) {
                newData.risk_allowance = Math.round(nominal * (riskP / 100));
            } else {
                newData.risk_allowance = 0;
            }
        }

        setFinancialData(newData);
    };

    const isFieldReadOnly = (columnName: string) => {
        if (isHistorical) return true;
        if (isDeveloperLevel(currentUser?.admin_role)) return false;

        if (columnName === 'tab_requests') {
            const hasExplicitPermission = Boolean(currentUser?.can_view_requests);
            const isAllowedRole =
                currentUser?.admin_role === 'hr' ||
                currentUser?.full_name?.includes('مسلم عقيل') ||
                currentUser?.full_name?.includes('مسلم قيل') ||
                currentUser?.full_name?.includes('تجريبي 2') ||
                currentUser?.full_name?.includes('مستخدم تجريبي') ||
                currentUser?.username?.includes('تجريبي 2') ||
                currentUser?.username?.includes('مستخدم تجريبي') ||
                currentUser?.username === 'test2' ||
                currentUser?.username === 'test';
            return !(isAllowedRole || hasExplicitPermission);
        }

        if (currentUser?.admin_role === 'general' || currentUser?.admin_role === 'director' || currentUser?.full_name?.includes('مسلم عقيل') || currentUser?.full_name?.includes('مسلم قيل')) {
            return false;
        }

        const perm = fieldPermissions.find(p => p.column_name === columnName);
        
        let currentUserLevel = 4;
        switch (currentUser?.admin_role) {
            case 'finance': currentUserLevel = 1; break;
            case 'hr': currentUserLevel = 2; break;
            case 'media': currentUserLevel = 3; break;
            case 'director':
            case 'general': default: currentUserLevel = 4; break;
        }

        if (perm && Array.isArray(perm.permission_levels)) {
            return !perm.permission_levels.includes(currentUserLevel);
        } else if (perm && perm.permission_level) {
            return currentUserLevel !== perm.permission_level;
        }

        return true; // Default to read-only if not defined
    };

    return {
        loading, setLoading,
        formData, setFormData,
        searchJobNumber, setSearchJobNumber,
        suggestions, setSuggestions,
        showSuggestions, setShowSuggestions,
        searchExpanded, setSearchExpanded,
        selectedEmployee, setSelectedEmployee,
        financialData, setFinancialData,
        adminData, setAdminData,
        yearlyData, setYearlyData,
        activeFiveYearLeave, setActiveFiveYearLeave,
        showFiveYearLeaveModal, setShowFiveYearLeaveModal,
        showFiveYearLeaveHistoryModal, setShowFiveYearLeaveHistoryModal,
        newFiveYearLeave, setNewFiveYearLeave,
        selectedAdminYear, setSelectedAdminYear,
        adminRecords, setAdminRecords,
        fieldPermissions, fetchFieldPermissions,
        financialFields, 
        showProfileUpdater, setShowProfileUpdater,
        
        loadEmployeeData, refreshSelectedEmployee, handleSearch, handleUpdateEmployee, handleSaveEmployee, handleDeleteEmployee,
        handleCreateFiveYearLeave, handleNewFiveYearLeaveChange, handleFiveYearLeaveChange,
        fetchAdminRecords, handleSaveRecord, handleDeleteRecord, handleFinancialChange, isFieldReadOnly
    };
};
