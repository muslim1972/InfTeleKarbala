import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { generateLeavePDF } from '../../utils/pdfGenerator';
import { LeavePrintTemplate } from './LeavePrintTemplate';
import { LEGACY_PRINT_QUEUE_FILTER } from '../../features/regularLeave';
import { PendingCutApprovalsCard } from './PendingCutApprovalsCard';
import { ApprovedRequestsCard } from './ApprovedRequestsCard';
import { CanceledRequestsCard } from './CanceledRequestsCard';
import { AdminLeaveArchive } from './AdminLeaveArchive';
import { smoothScrollToId } from '../../hooks/useSmoothScroll';

interface AdminLeaveRequestsProps {
    employeeId?: string;
    employeeName?: string;
    highlightRequestId?: string | null;
}

export interface LeaveRecord {
    id: string;
    user_id: string;
    start_date: string;
    end_date: string;
    status: string;
    days_count: number;
    reason: string;
    supervisor_id: string;
    created_at: string;
    employee_name?: string;
    employee_job_number?: string;
    employee_job_title?: string;
    employee_department?: string;
    employee_balance?: number;
    cut_status?: string;
    hr_cut_status?: string;
    is_archived?: boolean;
    cut_date?: string;
    supervisor: {
        full_name: string;
        job_title?: string;
        engineering_allowance?: number;
    } | null;
    unpaid_days?: number;
    cancellation_status?: string;
    leave_type?: string;
    destination?: string;
    time_duration_minutes?: number;
    time_off_subtype?: string;
    is_mandatory?: boolean;
    hr_status?: string;
    admin_order_number?: string;
    admin_order_date?: string;
    admin_order_image_url?: string;
    clearance_letter_number?: string;
    clearance_letter_date?: string;
    clearance_letter_image_url?: string;
    hospital_referral_letter_number?: string;
    hospital_referral_letter_date?: string;
    hospital_referral_letter_image_url?: string;
    hospital_response_letter_number?: string;
    hospital_response_letter_date?: string;
    hospital_response_letter_image_url?: string;
    hospital_response_letter_days?: number | string;
    dispatch_order_number?: string;
    dispatch_order_date?: string;
    dispatch_order_image_url?: string;
    dispatch_end_letter_number?: string;
    dispatch_end_letter_date?: string;
    dispatch_end_letter_image_url?: string;
    dispatch_end_letter_days?: number | string;
    duty_paper_image_url?: string;
    resumption_letter_number?: string;
    resumption_letter_date?: string;
    resumption_letter_image_url?: string;
    separation_letter_number?: string;
    separation_letter_date?: string;
    separation_letter_image_url?: string;
}

export const AdminLeaveRequests = ({ employeeId, employeeName, highlightRequestId }: AdminLeaveRequestsProps) => {


    // Internal employee search state (mirrors top search bar)
    const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);

    // Accordion state
    const [expandedSection, setExpandedSection] = useState<'cut' | 'approved' | 'canceled' | 'archive' | null>(null);

    // Approved requests state (all employees)
    const [isLoadingApproved, setIsLoadingApproved] = useState(true);
    const [approvedRecords, setApprovedRecords] = useState<LeaveRecord[]>([]);

    // HR Cut requests state
    const [isLoadingCutApprovals, setIsLoadingCutApprovals] = useState(true);
    const [cutApprovalRecords, setCutApprovalRecords] = useState<LeaveRecord[]>([]);

    // Canceled requests state
    const [isLoadingCanceled, setIsLoadingCanceled] = useState(true);
    const [canceledRecords, setCanceledRecords] = useState<LeaveRecord[]>([]);

    // Print state
    // @ts-ignore
    const [printingRecord, setPrintingRecord] = useState<LeaveRecord | null>(null);
    const [directorateManager, setDirectorateManager] = useState<{ full_name: string, job_title: string } | null>(null);
    const [isPrintingPdf, setIsPrintingPdf] = useState(false);

    // Fetch all approved requests for all employees
    useEffect(() => {
        fetchAllApprovedRequests();
        fetchPendingCutApprovals();
        fetchCanceledRequests();
    }, []);



    // Refresh data when a new highlight is requested
    useEffect(() => {
        if (highlightRequestId) {
            fetchAllApprovedRequests();
            fetchPendingCutApprovals();
            fetchCanceledRequests();
        }
    }, [highlightRequestId]);

    // Highlight and Scroll effect logic - robust version
    useEffect(() => {
        let timeoutId: any;
        let clearId: any;

        if (highlightRequestId && !isLoadingApproved && !isLoadingCutApprovals) {
            setActiveHighlightId(highlightRequestId);
            
            // Give the DOM a moment to render the new records
            smoothScrollToId(`request-${highlightRequestId}`, 0);
            
            // Clear the highlight after 5 seconds of visibility
            clearId = setTimeout(() => {
                setActiveHighlightId(null);
            }, 5000);
        }

        return () => {
            if (timeoutId) clearTimeout(timeoutId);
            if (clearId) clearTimeout(clearId);
        };
    }, [highlightRequestId, isLoadingApproved, isLoadingCutApprovals, isLoadingCanceled, approvedRecords, cutApprovalRecords, canceledRecords]);




    const fetchAllApprovedRequests = async () => {
        setIsLoadingApproved(true);
        try {
            const { data } = await supabase
                .from('leave_requests')
                .select('id, user_id, start_date, end_date, status, days_count, reason, supervisor_id, created_at, is_archived, unpaid_days, cancellation_status, leave_type, destination, time_duration_minutes, time_off_subtype, is_mandatory')
                .eq('status', 'approved')
                .eq('is_archived', false) // Only fetch unarchived for the pending queue
                .or(LEGACY_PRINT_QUEUE_FILTER)
                .order('created_at', { ascending: false });

            if (data && data.length > 0) {
                const userIds = [...new Set(data.map(r => r.user_id).filter(Boolean))];
                const supervisorIds = [...new Set(data.map(r => r.supervisor_id).filter(Boolean))];
                const allIds = [...new Set([...userIds, ...supervisorIds])];

                const profileMap: Record<string, { full_name: string; job_title?: string; job_number?: string; department_id?: string; engineering_allowance?: number }> = {};
                const deptMap: Record<string, string> = {};
                const engMap: Record<string, number> = {};

                if (allIds.length > 0) {
                    const { data: profiles } = await supabase
                        .from('profiles')
                        .select('id, full_name, job_number, department_id')
                        .in('id', allIds);

                    const { data: finData } = await supabase
                        .from('financial_records')
                        .select('user_id, engineering_allowance')
                        .in('user_id', allIds);
                    if (finData) {
                        finData.forEach(f => {
                            engMap[f.user_id] = f.engineering_allowance || 0;
                        });
                    }
                    if (profiles) {
                        profiles.forEach(p => { profileMap[p.id] = p; });
                        const deptIds = [...new Set(profiles.map(p => p.department_id).filter(Boolean))];
                        if (deptIds.length > 0) {
                            const { data: depts } = await supabase.rpc('get_departments_bypass_rls').select('id, name').in('id', deptIds);
                            if (depts) (depts as any[]).forEach((d: any) => { deptMap[d.id] = d.name; });
                        }
                    }
                }

                const formatted = data.map(item => ({
                    ...item,
                    employee_name: profileMap[item.user_id]?.full_name || 'غير معروف',
                    employee_job_number: profileMap[item.user_id]?.job_number || '',
                    employee_job_title: profileMap[item.user_id]?.job_title || '',
                    employee_department: profileMap[item.user_id]?.department_id
                        ? deptMap[profileMap[item.user_id].department_id!] || ''
                        : '',
                    supervisor: item.supervisor_id && profileMap[item.supervisor_id]
                        ? {
                            full_name: profileMap[item.supervisor_id].full_name,
                            job_title: '',
                            engineering_allowance: engMap[item.supervisor_id] || 0
                        }
                        : null
                })) as LeaveRecord[];

                setApprovedRecords(formatted);
            } else {
                setApprovedRecords([]);
            }
        } catch (err) {
            console.error("Error fetching approved requests", err);
        } finally {
            setIsLoadingApproved(false);
        }
    };

    const fetchCanceledRequests = async () => {
        setIsLoadingCanceled(true);
        try {
            const { data } = await supabase
                .from('leave_requests')
                .select('id, user_id, start_date, end_date, status, days_count, reason, supervisor_id, created_at, is_archived, unpaid_days, cancellation_status, leave_type, destination, time_duration_minutes, time_off_subtype, is_mandatory')
                .eq('cancellation_status', 'approved')
                .eq('is_archived', false) // Only fetch unarchived
                .order('created_at', { ascending: false });

            if (data && data.length > 0) {
                const userIds = [...new Set(data.map(r => r.user_id).filter(Boolean))];
                const supervisorIds = [...new Set(data.map(r => r.supervisor_id).filter(Boolean))];
                const allIds = [...new Set([...userIds, ...supervisorIds])];

                const profileMap: Record<string, { full_name: string; job_title?: string; job_number?: string; department_id?: string; engineering_allowance?: number }> = {};
                const deptMap: Record<string, string> = {};

                if (allIds.length > 0) {
                    const { data: profiles } = await supabase
                        .from('profiles')
                        .select('id, full_name, job_number, department_id')
                        .in('id', allIds);

                    if (profiles) {
                        profiles.forEach(p => { profileMap[p.id] = p; });
                        const deptIds = [...new Set(profiles.map(p => p.department_id).filter(Boolean))];
                        if (deptIds.length > 0) {
                            const { data: depts } = await supabase.rpc('get_departments_bypass_rls').select('id, name').in('id', deptIds);
                            if (depts) (depts as any[]).forEach((d: any) => { deptMap[d.id] = d.name; });
                        }
                    }
                }

                const formatted = data.map(item => ({
                    ...item,
                    employee_name: profileMap[item.user_id]?.full_name || 'غير معروف',
                    employee_job_number: profileMap[item.user_id]?.job_number || '',
                    employee_job_title: profileMap[item.user_id]?.job_title || '',
                    employee_department: deptMap[profileMap[item.user_id]?.department_id || ''] || 'غير محدد',
                    supervisor: profileMap[item.supervisor_id] ? {
                        full_name: profileMap[item.supervisor_id].full_name,
                        job_title: profileMap[item.supervisor_id].job_title
                    } : null
                }));
                setCanceledRecords(formatted);
            } else {
                setCanceledRecords([]);
            }
        } catch (e) {
            console.error('Error fetching canceled requests:', e);
        } finally {
            setIsLoadingCanceled(false);
        }
    };

    const fetchPendingCutApprovals = async () => {
        setIsLoadingCutApprovals(true);
        try {
            const { data } = await supabase
                .from('leave_requests')
                .select('id, user_id, start_date, end_date, status, days_count, reason, supervisor_id, created_at, cut_status, hr_cut_status, cut_date, leave_type, destination, time_duration_minutes, unpaid_days, time_off_subtype, is_mandatory')
                .eq('cut_status', 'approved')
                .eq('hr_cut_status', 'pending')
                .order('created_at', { ascending: false });

            if (data && data.length > 0) {
                const userIds = [...new Set(data.map(r => r.user_id).filter(Boolean))];
                const supervisorIds = [...new Set(data.map(r => r.supervisor_id).filter(Boolean))];
                const allIds = [...new Set([...userIds, ...supervisorIds])];

                const profileMap: Record<string, any> = {};
                const engMap: Record<string, number> = {};

                if (allIds.length > 0) {
                    const { data: profiles } = await supabase.from('available_profiles').select('id, full_name, job_number').in('id', allIds);
                    const { data: finData } = await supabase.from('financial_records').select('user_id, engineering_allowance').in('user_id', allIds);
                    if (finData) finData.forEach(f => { engMap[f.user_id] = f.engineering_allowance || 0; });
                    if (profiles) profiles.forEach(p => { profileMap[p.id] = p; });
                }

                const formatted = data.map(item => ({
                    ...item,
                    employee_name: profileMap[item.user_id]?.full_name || 'غير معروف',
                    employee_job_number: profileMap[item.user_id]?.job_number || '',
                    supervisor: item.supervisor_id && profileMap[item.supervisor_id]
                        ? {
                            full_name: profileMap[item.supervisor_id].full_name,
                            job_title: '',
                            engineering_allowance: engMap[item.supervisor_id] || 0
                        }
                        : null
                })) as LeaveRecord[];

                setCutApprovalRecords(formatted);
            } else {
                setCutApprovalRecords([]);
            }
        } catch (err) {
            console.error("Error fetching HR cut approvals", err);
        } finally {
            setIsLoadingCutApprovals(false);
        }
    };

    // Resolve directorate manager for print
    const resolveDirectorateManager = async (userId: string) => {
        try {
            const { data: profile } = await supabase.from('available_profiles').select('department_id').eq('id', userId).single();
            if (!profile?.department_id) return 'علي عباس جاسم الصباغ';

            let currentDeptId = profile.department_id;
            let lastManagerId: string | null = null;

            const visitedDepts = new Set<string>();
            while (currentDeptId && !visitedDepts.has(currentDeptId)) {
                visitedDepts.add(currentDeptId);
                const { data: deptData } = await supabase.rpc('get_departments_bypass_rls').select('*').eq('id', currentDeptId).single(); const dept = deptData as any;
                if (!dept) break;
                if (dept.manager_id) lastManagerId = dept.manager_id;
                if (!dept.parent_id) break;
                currentDeptId = dept.parent_id;
            }

            if (lastManagerId) {
                const { data: mgrProfile } = await supabase.from('available_profiles').select('full_name').eq('id', lastManagerId).single();
                if (mgrProfile) {
                    setDirectorateManager({
                        full_name: mgrProfile.full_name,
                        job_title: 'مدير المديرية'
                    });
                    return mgrProfile.full_name;
                }
            }
        } catch (err) {
            console.error("Error resolving directorate manager", err);
        }
        return 'علي عباس جاسم الصباغ';
    };



    const handlePrint = async (record: LeaveRecord) => {
        setIsPrintingPdf(true);

        try {
            // Real-time guard: Check if the leave was cancelled by the employee right before printing
            const { data: latestRecord, error: checkError } = await supabase
                .from('leave_requests')
                .select('cancellation_status, created_at')
                .eq('id', record.id)
                .single();

            if (checkError) {
                console.error("Error checking latest status:", checkError);
                throw new Error("فشل في التحقق من حالة الإجازة");
            }

            if (latestRecord && latestRecord.cancellation_status === 'approved') {
                if (record.cancellation_status !== 'approved') {
                    alert('لقد تم الغاء الاجازة من قبل الموظف واعتمدها المسؤول');
                    setIsPrintingPdf(false);
                    fetchAllApprovedRequests(); // Refresh the list
                    return; // Stop printing
                }
            }

            const defaultManagerName = await resolveDirectorateManager(record.user_id) || 'علي عباس جاسم الصباغ';

            let balance = 0;
            // 1. Try to fetch the balance exactly at the time the leave was approved
            const { data: historyData, error: historyError } = await supabase
                .from('leave_history')
                .select('new_balance')
                .eq('leave_request_id', record.id)
                .eq('action_type', 'leave_approved')
                .order('created_at', { ascending: false })
                .limit(1)
                .single();

            if (!historyError && historyData && historyData.new_balance !== null) {
                balance = historyData.new_balance;
            } else {
                // 2. Fallback to current live balance for very old records
                const { data: finData } = await supabase
                    .from('financial_records')
                    .select('remaining_leaves_balance, sick_leaves_balance')
                    .eq('user_id', record.user_id)
                    .single();
                if (finData) {
                    if (record.leave_type === 'sick' || record.leave_type === 'long_sick') {
                        balance = finData.sick_leaves_balance || 0;
                    } else if (record.leave_type !== 'dispatch' && record.leave_type !== 'duty' && record.leave_type !== 'time_off') {
                        balance = finData.remaining_leaves_balance || 0;
                    }
                }
            }

            const formData = {
                full_name: record.employee_name || '',
                id: record.id,
                balance: balance,
                reason: record.reason || '-',
                start_date: record.start_date,
                days: record.days_count,
                approval_date: new Date(record.created_at).toLocaleDateString('en-GB'),
                manager_name: record.supervisor?.full_name || defaultManagerName,
                supervisor_name: record.supervisor?.full_name || ''
            };

            const url = await generateLeavePDF({
                ...formData,
                unpaid_days: record.unpaid_days || 0,
                is_canceled: record.cancellation_status === 'approved',
                cancellation_date: record.cancellation_status === 'approved' ? new Date(latestRecord?.created_at || Date.now()).toLocaleDateString('en-GB') : undefined
            } as any);

            window.open(url, '_blank');
            setIsPrintingPdf(false);

        } catch (error) {
            console.error("Error in print flow:", error);
            setIsPrintingPdf(false);
            alert('حدث خطأ أثناء تحضير ملف الإجازة.');
        }
    };

    return (
        <div className="space-y-6">
            <LeavePrintTemplate printingRecord={printingRecord as any} directorateManager={directorateManager} />

            {/* 1. Pending HR Cut Approvals */}
            <PendingCutApprovalsCard
                records={cutApprovalRecords}
                isLoading={isLoadingCutApprovals}
                onRefresh={() => {
                    fetchPendingCutApprovals();
                    fetchAllApprovedRequests();
                }}
                activeHighlightId={activeHighlightId}
                isExpanded={expandedSection === 'cut'}
                onToggle={() => setExpandedSection(prev => prev === 'cut' ? null : 'cut')}
            />

            {/* 2. Approved Requests — All Employees */}
            <ApprovedRequestsCard
                records={approvedRecords}
                isLoading={isLoadingApproved}
                onRefresh={fetchAllApprovedRequests}
                activeHighlightId={activeHighlightId}
                onPrint={handlePrint}
                isExpanded={expandedSection === 'approved'}
                onToggle={() => setExpandedSection(prev => prev === 'approved' ? null : 'approved')}
            />

            {/* 3. Canceled Requests */}
            <CanceledRequestsCard
                records={canceledRecords}
                isLoading={isLoadingCanceled}
                onRefresh={fetchCanceledRequests}
                activeHighlightId={activeHighlightId}
                onPrint={handlePrint}
                isExpanded={expandedSection === 'canceled'}
                onToggle={() => setExpandedSection(prev => prev === 'canceled' ? null : 'canceled')}
            />

            {/* 4. Archive / Search Section (Collapsible) */}
            <AdminLeaveArchive
                employeeId={employeeId}
                employeeName={employeeName}
                onPrint={handlePrint}
                isExpanded={expandedSection === 'archive'}
                onToggle={() => setExpandedSection(prev => prev === 'archive' ? null : 'archive')}
            />

            {/* Modal for PDF Generation overlay */}
            {isPrintingPdf && (
                <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-[1000] flex items-center justify-center p-4 pb-28 md:pb-32 overflow-y-auto">
                    <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden text-center flex flex-col items-center justify-center p-8">
                        <div className="w-16 h-16 border-4 border-slate-200 border-t-brand-600 rounded-full animate-spin mb-6"></div>
                        <h3 className="text-xl font-bold text-slate-800 mb-2">جاري تحضير الاستمارة...</h3>
                        <p className="text-slate-500">يرجى الانتظار بينما نقوم بإنشاء ملف الـ PDF.</p>
                    </div>
                </div>
            )}
        </div >
    );
}
