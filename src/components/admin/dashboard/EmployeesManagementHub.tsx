import {AccountFollowup} from './AccountFollowup';
import {EmployeeTabStrip} from './EmployeeTabStrip';
import { EmployeeAudit } from "./EmployeeAudit";
import { useState, useRef, useEffect } from "react";
import { useGovernorate } from "../../../context/GovernorateContext";
import { useAuth } from "../../../context/AuthContext";
import { useTheme } from "../../../context/ThemeContext";
import { useEmployeeManager } from "../../../hooks/useEmployeeManager";
import { TabManageEmployees } from "./TabManageEmployees";
import { EmployeeSearch } from "../../shared/EmployeeSearch";
import { isDeveloperLevel } from "../../../utils/permissions";
import { Button } from "../../ui/Button";
import { User, Wallet, FileText, Search, Save, Loader2, ShieldCheck, Lock, RotateCcw } from "lucide-react";
import { cn } from "../../../lib/utils";
import { useSnapshots } from "../../../context/SnapshotContext";
import { FiveYearLeaveDetailsModal } from "../FiveYearLeaveDetailsModal";
import { FiveYearLeaveHistoryModal } from "../FiveYearLeaveHistoryModal";

export const EmployeesManagementHub = () => {
    const { user: currentUser } = useAuth();
    const { theme } = useTheme();
    const detailsRef = useRef<HTMLDivElement>(null);

    const isRoleEditable = Boolean(
        isDeveloperLevel(currentUser?.admin_role) ||
        currentUser?.admin_role === 'general' || currentUser?.admin_role === 'director' ||
        currentUser?.full_name?.includes('مسلم عقيل') ||
        currentUser?.full_name?.includes('مسلم قيل')
    );

    const {
        loading, formData, setFormData, searchJobNumber: _searchJobNumber, setSearchJobNumber: _setSearchJobNumber,
        suggestions: _suggestions, showSuggestions: _showSuggestions, setShowSuggestions: _setShowSuggestions,
        searchExpanded: _searchExpanded, setSearchExpanded: _setSearchExpanded,
        selectedEmployee, setSelectedEmployee, financialData, setFinancialData,
        yearlyData,
        activeFiveYearLeave, showFiveYearLeaveModal, setShowFiveYearLeaveModal,
        showFiveYearLeaveHistoryModal, setShowFiveYearLeaveHistoryModal, newFiveYearLeave,
        selectedAdminYear, setSelectedAdminYear, adminRecords,
        fetchFieldPermissions, financialFields,
        showProfileUpdater, setShowProfileUpdater,
        loadEmployeeData, refreshSelectedEmployee: _refreshSelectedEmployee, handleSearch: _handleSearch, handleUpdateEmployee, handleSaveEmployee, handleDeleteEmployee: _handleDeleteEmployee,
        handleCreateFiveYearLeave, handleNewFiveYearLeaveChange, handleFiveYearLeaveChange,
        fetchAdminRecords, handleSaveRecord, handleDeleteRecord, handleFinancialChange, isFieldReadOnly
    } = useEmployeeManager(currentUser, undefined, detailsRef as any);

    const { isHistorical, historicalSnapshot, exitHistoricalView } = useSnapshots();

    const { activeGovernorate } = useGovernorate();
    const [panel,setPanel] = useState<'edit'|'audit'|'login'>('edit');
    const [search,setSearch] = useState('');
    useEffect(()=>{if(selectedEmployee) setSearch(selectedEmployee.full_name);},[selectedEmployee?.id]);
    const canFollow = !isHistorical && currentUser?.role==='admin' && ['general','director','developer','it_supervisor'].includes(currentUser.admin_role||'');
    const following = canFollow && panel==='login' && !!selectedEmployee;
    const canAudit = currentUser?.role === "admin" && (currentUser.admin_role === "developer" || currentUser.admin_role === "general" || currentUser.admin_role === "director") && !isHistorical;
    const auditing = canAudit && panel==='audit' && !!selectedEmployee;
    const [activeManageSubTab, setActiveManageSubTab] = useState<'main_info' | 'allowances_deductions' | 'admin_records'>('main_info');
    const [openRecordSection, setOpenRecordSection] = useState<string | null>(null);

    const [showSmartUpdater, setShowSmartUpdater] = useState(false);
    const [showFieldPermissionsModal, setShowFieldPermissionsModal] = useState(false);
    const [showRequestsPermissionsModal, setShowRequestsPermissionsModal] = useState(false);
    const [showFixBalanceModal, setShowFixBalanceModal] = useState(false);
    const [showFinancialUpdater, setShowFinancialUpdater] = useState(false);

    // تحديث السجلات الإدارية عند التبديل لتبويبة السجلات
    useEffect(() => {
        if (selectedEmployee && !following && !auditing && activeManageSubTab === 'admin_records') {
            fetchAdminRecords();
        }
    }, [selectedEmployee?.id, selectedAdminYear, activeManageSubTab, auditing, following]);

    // الاستماع لحدث اختيار الموظف من زر البحث العائم (المكبرة)
    useEffect(() => {
        const handleAdminSelect = (e: any) => {
            if (e.detail?.id) {
                loadEmployeeData(e.detail.id);
            }
        };
        window.addEventListener('admin_select_employee', handleAdminSelect);
        return () => window.removeEventListener('admin_select_employee', handleAdminSelect);
    }, [loadEmployeeData]);

    const handleToggleRecordSection = (section: string) => {
        setOpenRecordSection(prev => prev === section ? null : section);
    };

    return (
        <div className="w-full space-y-4 font-tajawal animate-in fade-in duration-300">
            {/* شريط البحث واختيار الموظف العلوي */}
            <div className={cn(
                "p-3 sm:p-4 rounded-2xl border transition-all duration-300 shadow-sm",
                theme === 'light'
                    ? "bg-white/95 border-gray-200/90 shadow-gray-200/50"
                    : "bg-slate-900/90 border-white/10"
            )}>

                <div className="flex items-center justify-between gap-1 mb-2">
                    <h3 className="text-[13px] sm:text-sm font-bold whitespace-nowrap">إدارة بيانات الموظفين</h3>
                    {selectedEmployee && <div>{isHistorical ? (
                                <div className="flex items-center gap-1.5">
                                    <div className="py-1 px-2.5 rounded-lg text-xs font-bold flex items-center gap-1 bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                        <Lock className="w-3.5 h-3.5" />
                                        <span>أرشيف «{historicalSnapshot?.name}»</span>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={exitHistoricalView}
                                        className="h-8 gap-1 text-xs font-bold"
                                    >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        <span>العودة للحالي</span>
                                    </Button>
                                </div>
                            ) : (auditing || following) ? null : (
                                <Button
                                    size="sm"
                                    onClick={handleUpdateEmployee}
                                    disabled={loading}
                                    className="shrink-0 px-2 bg-brand-green hover:bg-brand-green/90 text-white gap-1.5 h-8 font-bold text-xs shadow-md shadow-brand-green/20"
                                >
                                    {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                                    <span>حفظ<span className="hidden sm:inline"> التعديلات</span></span>
                                </Button>
                            )}</div>}
                </div>
                <EmployeeSearch value={search} onChange={value=>{
                    if(selectedEmployee && value!==selectedEmployee.full_name) {setSelectedEmployee(null);setPanel('edit');}
                    setSearch(value);
                }} onSelect={async emp=>{await loadEmployeeData(emp)}} placeholder="ابحث باسم الموظف أو رقمه الوظيفي..." showIcon/>
                {selectedEmployee && <EmployeeTabStrip>
                    <button
                                type="button"
                                onClick={() => { setPanel('edit'); setActiveManageSubTab('main_info'); }}
                                className={cn(
                                    "flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all",
                                    !following && !auditing && activeManageSubTab === 'main_info'
                                        ? "bg-teal-600 text-white shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                <User className="w-3.5 h-3.5" />
                                <span>معلومات أساسية</span>
                            </button>

                            <button
                                type="button"
                                onClick={() => { setPanel('edit'); setActiveManageSubTab('allowances_deductions'); }}
                                className={cn(
                                    "flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all",
                                    !following && !auditing && activeManageSubTab === 'allowances_deductions'
                                        ? "bg-emerald-600 text-white shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                <Wallet className="w-3.5 h-3.5" />
                                <span>المخصصات والاستقطاعات</span>
                            </button>

                            <button
                                type="button"
                                onClick={() => { setPanel('edit'); setActiveManageSubTab('admin_records'); }}
                                className={cn(
                                    "flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all",
                                    !following && !auditing && activeManageSubTab === 'admin_records'
                                        ? "bg-blue-600 text-white shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                <FileText className="w-3.5 h-3.5" />
                                <span>إدارة السجلات</span>
                            </button>
                            {canAudit && <button type="button" aria-pressed={auditing} onClick={()=>setPanel('audit')}
                                className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg",auditing ? "bg-indigo-700 text-white" : "text-muted-foreground hover:text-foreground")}>
                                <Search size={14}/>تدقيق الموظف
                            </button>}

                    {canFollow && <button type="button" aria-pressed={following} onClick={()=>setPanel('login')}
                      className={cn("flex items-center gap-1.5 px-3 py-1.5 rounded-lg",following?"bg-teal-700 text-white":"text-muted-foreground hover:text-foreground")}>
                      <ShieldCheck size={15}/>متابعة الدخول
                    </button>}
                </EmployeeTabStrip>}
            </div>

            {following && selectedEmployee ? <AccountFollowup key={selectedEmployee.id} employee={selectedEmployee.id} gov={selectedEmployee.governorate || activeGovernorate} theme={theme}/> : auditing && selectedEmployee ? <EmployeeAudit key={[currentUser?.id,activeGovernorate,selectedEmployee.id].join(":")} governorate={activeGovernorate} employee={selectedEmployee.id} name={selectedEmployee.full_name}/> : <TabManageEmployees
                selectedEmployee={selectedEmployee}
                setSelectedEmployee={setSelectedEmployee}
                detailsRef={detailsRef}
                activeManageSubTab={activeManageSubTab}
                financialData={financialData}
                setFinancialData={setFinancialData}
                isFieldReadOnly={isFieldReadOnly}
                isRoleEditable={isRoleEditable}
                theme={theme}
                financialFields={financialFields}
                handleFinancialChange={handleFinancialChange}
                currentUser={currentUser}
                showSmartUpdater={showSmartUpdater}
                setShowSmartUpdater={setShowSmartUpdater}
                showProfileUpdater={showProfileUpdater}
                setShowProfileUpdater={setShowProfileUpdater}
                showFieldPermissionsModal={showFieldPermissionsModal}
                setShowFieldPermissionsModal={setShowFieldPermissionsModal}
                showRequestsPermissionsModal={showRequestsPermissionsModal}
                setShowRequestsPermissionsModal={setShowRequestsPermissionsModal}
                showFixBalanceModal={showFixBalanceModal}
                setShowFixBalanceModal={setShowFixBalanceModal}
                showFinancialUpdater={showFinancialUpdater}
                setShowFinancialUpdater={setShowFinancialUpdater}
                fetchFieldPermissions={fetchFieldPermissions}
                yearlyData={yearlyData}
                selectedAdminYear={selectedAdminYear}
                setSelectedAdminYear={setSelectedAdminYear}
                adminRecords={adminRecords}
                handleSaveRecord={handleSaveRecord}
                handleDeleteRecord={handleDeleteRecord}
                openRecordSection={openRecordSection}
                handleToggleRecordSection={handleToggleRecordSection}
                activeFiveYearLeave={activeFiveYearLeave}
                setShowFiveYearLeaveModal={setShowFiveYearLeaveModal}
                setShowFiveYearLeaveHistoryModal={setShowFiveYearLeaveHistoryModal}
                handleFiveYearLeaveChange={handleFiveYearLeaveChange}
                newFiveYearLeave={newFiveYearLeave}
                handleNewFiveYearLeaveChange={handleNewFiveYearLeaveChange}
                handleCreateFiveYearLeave={handleCreateFiveYearLeave}
                loading={loading}
                formData={formData}
                setFormData={setFormData}
                handleSaveEmployee={handleSaveEmployee}
            />}

            {/* نوافذ إجازة الـ 5 سنوات */}
            <FiveYearLeaveDetailsModal
                isOpen={showFiveYearLeaveModal}
                onClose={() => setShowFiveYearLeaveModal(false)}
                leave={activeFiveYearLeave}
                financialData={financialData}
                currentUser={currentUser}
                onRefresh={() => {
                    if (selectedEmployee) loadEmployeeData(selectedEmployee);
                }}
            />

            <FiveYearLeaveHistoryModal
                isOpen={showFiveYearLeaveHistoryModal}
                onClose={() => setShowFiveYearLeaveHistoryModal(false)}
                leave={activeFiveYearLeave}
            />
        </div>
    );
};
