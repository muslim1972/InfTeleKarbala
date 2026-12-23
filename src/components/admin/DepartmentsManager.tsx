import { getTripartiteName } from '../../utils/tripartiteName';
import { reportingDepartment } from '../../utils/reportingHierarchy';
import React, { useState, useEffect } from "react";
import { supabase } from "../../lib/supabase";
import { toast } from "react-hot-toast";
import { Loader2, Plus, Edit, Trash2, Save, Network, Check, X, Edit2, Search, ChevronUp, ChevronDown } from "lucide-react";
import { normalizeForComparison } from "../../utils/profileUtils";
import { smoothScrollToId } from "../../hooks/useSmoothScroll";
import { useGovernorate } from "../../context/GovernorateContext";
import { InquiryRecipient } from './InquiryRecipient';
import { EmployeeSearch } from "../shared/EmployeeSearch";

const searchKey = (name: string) => (name || '').replace(/[إأآ]/g, 'ا').replace(/[\s\u064B-\u065F]/g, '').toLowerCase();

interface Department {
    id: string;
    name: string;
    level: number;
    parent_id: string | null;
    manager_id: string | null;
    inquiry_recipient_id?: string | null;
    deputy_manager_id?: string | null;
    manager_name?: string; // Fetched from profiles
    deputy_manager_name?: string;
}

interface UserProfile {
    id: string;
    full_name: string;
    department_id?: string | null;
    dept_text?: string | null;
    section_text?: string | null;
    unit_text?: string | null;
}

interface DepartmentsManagerProps {
    theme: string;
}

export const DepartmentsManager: React.FC<DepartmentsManagerProps> = ({ theme }) => {
    const { activeGovernorate } = useGovernorate();
    return <DepartmentTree key={activeGovernorate} theme={theme} />;
};

const DepartmentTree: React.FC<DepartmentsManagerProps> = ({ theme }) => {
    const [directory, setDirectory] = useState(false);
    const [filter, setFilter] = useState('');
    const [departments, setDepartments] = useState<Department[]>([]);
    const [users, setUsers] = useState<UserProfile[]>([]);
    const toolbar = React.useRef<HTMLDivElement>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const { activeGovernorate } = useGovernorate();

    // Inline Manager Editing State
    const [editingManagerNodeId, setEditingManagerNodeId] = useState<string | null>(null);

    // Inline Deputy Manager Editing State
    const [editingDeputyNodeId, setEditingDeputyNodeId] = useState<string | null>(null);

    // Inline Name Editing State
    const [editingNameNodeId, setEditingNameNodeId] = useState<string | null>(null);
    const [tempNodeName, setTempNodeName] = useState("");

    // Form State for Adding/Editing
    const [isEditing, setIsEditing] = useState(false);
    const [currentDept, setCurrentDept] = useState<Partial<Department>>({
        name: "",
        level: 3,
        parent_id: null,
        manager_id: null,
    });

    // Expanded Nodes State
    const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());

    const toggleNodeExpand = (nodeId: string) => {
        setExpandedNodeIds(prev => {
            const newSet = new Set(prev);
            if (newSet.has(nodeId)) {
                newSet.delete(nodeId);
            } else {
                newSet.add(nodeId);
            }
            return newSet;
        });
    };

    interface SearchMatch {
        domId: string;
        deptId: string;
        deptName: string;
        role: 'manager' | 'deputy' | 'recipient' | 'member';
        roleLabel: string;
    }

    // Global Search State (يدعم تعدد المواقع في الشجرة عند التكرار)
    const [globalSearchTerm, setGlobalSearchTerm] = useState("");
    const [highlightedEmpId, setHighlightedEmpId] = useState<string | null>(null);

    const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);
    const [searchedUserName, setSearchedUserName] = useState<string | null>(null);

    const employeesByDept = React.useMemo(() => {
        const byId = new Map(departments.map(d => [d.id, d]));
        const grouped: Record<string, UserProfile[]> = {};

        // تهيئة المصفوفات لكل الأقسام
        departments.forEach(dept => {
            grouped[dept.id] = [];
        });

        users.forEach(u => {
            const normUDept = u.dept_text ? normalizeForComparison(u.dept_text) : '';
            const normUSection = u.section_text ? normalizeForComparison(u.section_text) : '';
            const normUUnit = u.unit_text ? normalizeForComparison(u.unit_text) : '';

            // 1. الأولوية المطلقة للاختيار من الواجهة (department_id)
            let assignedDeptId: string | null = u.department_id || null;

            // 2. إذا لم يكن هناك ارتباط صريح، نبحث في النصوص (أعمق عقدة أولاً)
            if (!assignedDeptId && normUUnit) {
                const match = departments.find(d => normalizeForComparison(d.name) === normUUnit);
                if (match) assignedDeptId = match.id;
            }

            if (!assignedDeptId && normUSection) {
                const match = departments.find(d => normalizeForComparison(d.name) === normUSection);
                if (match) assignedDeptId = match.id;
            }

            if (!assignedDeptId && normUDept) {
                const match = departments.find(d => normalizeForComparison(d.name) === normUDept);
                if (match) assignedDeptId = match.id;
            }

            if (assignedDeptId) {
                const reporting = reportingDepartment(byId, assignedDeptId, u.id);
                if (reporting) grouped[reporting.id].push(u);
            }
        });
        return grouped;
    }, [departments, users]);

    const findEmployeeMatchesInTree = (targetUserId: string): SearchMatch[] => {
        const matches: SearchMatch[] = [];
        departments.forEach(d => {
            if (d.manager_id === targetUserId) {
                matches.push({
                    domId: `emp-mgr-${d.id}-${targetUserId}`,
                    deptId: d.id,
                    deptName: d.name,
                    role: 'manager',
                    roleLabel: 'مسؤول'
                });
            }
            if (d.deputy_manager_id === targetUserId) {
                matches.push({
                    domId: `emp-dep-${d.id}-${targetUserId}`,
                    deptId: d.id,
                    deptName: d.name,
                    role: 'deputy',
                    roleLabel: 'بديل مسؤول'
                });
            }
            if (d.inquiry_recipient_id === targetUserId) {
                matches.push({
                    domId: `emp-rec-${d.id}-${targetUserId}`, deptId: d.id, deptName: d.name,
                    role: 'recipient', roleLabel: 'إداري'
                });
            }
            const deptEmps = employeesByDept[d.id] || [];
            if (deptEmps.some(e => e.id === targetUserId)) {
                matches.push({
                    domId: `emp-mem-${d.id}-${targetUserId}`,
                    deptId: d.id,
                    deptName: d.name,
                    role: 'member',
                    roleLabel: 'منتسب'
                });
            }
        });
        return matches;
    };

    const searchMatches = highlightedEmpId ? findEmployeeMatchesInTree(highlightedEmpId) : [];
    const currentIndex = activeMatchIndex < searchMatches.length ? activeMatchIndex : 0;
    const activeMatch = searchMatches[currentIndex] || null;
    const clearSearchHighlight = () => {
        setHighlightedEmpId(null);

        setActiveMatchIndex(0);
        setSearchedUserName(null);
    };

    const jumpToMatch = (index: number, matchesList: SearchMatch[] = searchMatches) => {
        if (matchesList.length === 0) return;
        const normalizedIndex = ((index % matchesList.length) + matchesList.length) % matchesList.length;
        const target = matchesList[normalizedIndex];
        setActiveMatchIndex(normalizedIndex);

        const path = getDeptPathToRoot(target.deptId);
        setExpandedNodeIds(prev => {
            const newSet = new Set(prev);
            path.forEach(id => newSet.add(id));
            return newSet;
        });

        requestAnimationFrame(() => {
            smoothScrollToId(target.domId, (document.querySelector('header.sticky')?.getBoundingClientRect().height ?? 0) + (toolbar.current?.offsetHeight ?? 0) + 16);
        });
    };

    // Helper to get the path of a department node back to the root
    const getDeptPathToRoot = (deptId: string): string[] => {
        const path: string[] = [];
        let currentId: string | null = deptId;
        const visited = new Set<string>();

        while (currentId && !visited.has(currentId)) {
            path.push(currentId);
            visited.add(currentId);
            const dept = departments.find(d => d.id === currentId);
            currentId = dept?.parent_id || null;
        }
        return path;
    };

    const handleSearchSelect = (selectedUser: UserProfile) => {
        setGlobalSearchTerm("");
        const matches = findEmployeeMatchesInTree(selectedUser.id);

        if (matches.length > 0) {
            setHighlightedEmpId(selectedUser.id);
            setSearchedUserName(selectedUser.full_name);
            jumpToMatch(0, matches);
        } else {
            clearSearchHighlight();
            toast.error("لم يتم العثور على الموظف في أي تشكيل إداري");
        }
    };

    const fetchDepartments = async () => {
        setLoading(true);
        try {
            let { data, error } = await supabase
                .rpc('get_departments_bypass_rls')
                .select('*')
                .eq('governorate', activeGovernorate)
                .order('level', { ascending: true })
                .order('name', { ascending: true });

            if (!error && data && data.length === 0 && activeGovernorate && activeGovernorate !== 'karbala') {
                // Auto-clone the tree from Karbala for this new governorate!
                await supabase.rpc('clone_departments_tree', { target_gov: activeGovernorate });
                
                // Fetch again after cloning
                const retry = await supabase
                    .rpc('get_departments_bypass_rls')
                    .select('*')
                    .eq('governorate', activeGovernorate)
                    .order('level', { ascending: true })
                    .order('name', { ascending: true });
                
                data = retry.data;
                error = retry.error;
            }

            if (error) {
                console.error("Supabase error fetching departments:", error);
                toast.error("خطأ تقني في جلب الهيكلية: " + error.message);
                throw error;
            }

            setDepartments(data || []);
        } catch (error: any) {
            console.error("Error fetching departments:", error);
        } finally {
            setLoading(false);
        }
    };

    const fetchUsers = async () => {
        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('id, full_name, department_id, dept_text, section_text, unit_text')
                .eq('governorate', activeGovernorate)
                .order('full_name');

            if (error) throw error;

            const fetchedUsers = data || [];
            setUsers(fetchedUsers);
        } catch (error) {
            console.error("Error fetching users:", error);
        }
    };

    useEffect(() => {
        fetchDepartments();
        fetchUsers();
    }, []);

    const handleSave = async () => {
        if (!currentDept.name) {
            toast.error("يرجى إدخال اسم التشكيل");
            return;
        }

        setSaving(true);
        try {
            let error;
            if (currentDept.id) {
                // Update
                const res = await supabase
                    .from('departments')
                    .update({
                        name: currentDept.name,
                        level: currentDept.level,
                        parent_id: currentDept.parent_id,
                        manager_id: currentDept.manager_id,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', currentDept.id);
                error = res.error;
            } else {
                // Insert
                const res = await supabase
                    .from('departments')
                    .insert([{
                        name: currentDept.name,
                        level: currentDept.level,
                        parent_id: currentDept.parent_id,
                        manager_id: currentDept.manager_id,
                        governorate: activeGovernorate
                    }]);
                error = res.error;
            }

            if (error) throw error;

            toast.success(currentDept.id ? "تم التعديل بنجاح" : "تمت الإضافة بنجاح");
            setIsEditing(false);
            setCurrentDept({ name: "", level: 3, parent_id: null, manager_id: null });
            fetchDepartments();
        } catch (error: any) {
            console.error("Save error:", error);
            toast.error("فشل في الحفظ: " + error.message);
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (id: string) => {
        if (!window.confirm("هل أنت متأكد من حذف هذا التشكيل؟ قد تفقد ارتباطات الموظفين به.")) return;

        try {
            setLoading(true);
            const { error } = await supabase.from('departments').delete().eq('id', id);
            if (error) throw error;
            toast.success("تم الحذف بنجاح");
            fetchDepartments();
        } catch (error: any) {
            console.error("Delete error:", error);
            toast.error("فشل الحذف، قد يكون التشكيل مرتبطاً بأقسام أو موظفين آخرين.");
        } finally {
            setLoading(false);
        }
    };

    const saveInlineManager = async (deptId: string, newManagerId: string | null) => {
        setSaving(true);
        try {
            const { data, error } = await supabase
                .from('departments')
                .update({ manager_id: newManagerId, updated_at: new Date().toISOString() })
                .eq('id', deptId)
                .select(); // Verify it actually updated

            if (error) throw error;
            if (!data || data.length === 0) {
                throw new Error("لم يتم التحديث في قاعدة البيانات (قد يكون بسبب صلاحيات الوصول RLS).");
            }

            toast.success("تم تحديث المسؤول بنجاح");

            // Update local state
            setDepartments(prev => prev.map(d => d.id === deptId ? { ...d, manager_id: newManagerId } : d));
            setEditingManagerNodeId(null);

            await fetchUsers();
            
        } catch (error: any) {
            console.error("Inline manager save error:", error);
            toast.error("فشل تحديث المسؤول: " + error.message);
        } finally {
            setSaving(false);
        }
    };

    const saveInlineDeputyManager = async (deptId: string, newDeputyId: string | null) => {
        setSaving(true);
        try {
            const { data, error } = await supabase
                .from('departments')
                .update({ deputy_manager_id: newDeputyId, updated_at: new Date().toISOString() })
                .eq('id', deptId)
                .select();

            if (error) throw error;
            if (!data || data.length === 0) {
                throw new Error("لم يتم التحديث في قاعدة البيانات (قد يكون بسبب صلاحيات الوصول RLS).");
            }

            toast.success("تم تحديث البديل بنجاح");

            // Update local state
            setDepartments(prev => prev.map(d => d.id === deptId ? { ...d, deputy_manager_id: newDeputyId } : d));
            setEditingDeputyNodeId(null);

            await fetchUsers();
        } catch (error: any) {
            console.error("Inline deputy save error:", error);
            toast.error("فشل تحديث البديل: " + error.message);
        } finally {
            setSaving(false);
        }
    };

    const saveInlineName = async (deptId: string, newName: string) => {
        if (!newName.trim()) {
            toast.error("لا يمكن ترك اسم التشكيل فارغاً");
            return;
        }
        setSaving(true);
        try {
            const { error } = await supabase
                .from('departments')
                .update({ name: newName.trim(), updated_at: new Date().toISOString() })
                .eq('id', deptId);

            if (error) throw error;
            toast.success("تم تغيير الاسم بنجاح");

            // Update local state without refetching immediately
            setDepartments(prev => prev.map(d => d.id === deptId ? { ...d, name: newName.trim() } : d));
            setEditingNameNodeId(null);
        } catch (error: any) {
            console.error("Inline name save error:", error);
            toast.error("فشل تغيير الاسم: " + error.message);
        } finally {
            setSaving(false);
        }
    };


    const cancelEdit = () => {
        setIsEditing(false);
        setCurrentDept({ name: "", level: 3, parent_id: null, manager_id: null });
    };

    const names = React.useMemo(() => new Map(users.map(u => [u.id, u.full_name])), [users]);
    const recipient = (dept: Department) => (
        <InquiryRecipient department={dept} name={names.get(dept.inquiry_recipient_id || '')}
            governorate={activeGovernorate}
            highlighted={activeMatch?.role === 'recipient' && activeMatch.deptId === dept.id}
            onSaved={id => setDepartments(prev => prev.map(d => d.id === dept.id
                ? { ...d, inquiry_recipient_id: id } : d))} />
    );

    // Recursive function to render the tree
    const renderNode = (dept: Department, allDepts: Department[]) => {
        const children = allDepts.filter(d => d.parent_id === dept.id);
        const deptEmployees = employeesByDept[dept.id] || [];
        const isExpanded = expandedNodeIds.has(dept.id);

        return (
            <div key={dept.id} className={`w-full relative ${editingManagerNodeId === dept.id || editingDeputyNodeId === dept.id ? 'z-50' : 'z-10'}`}>
                <div className={`p-3 border border-gray-100 dark:border-white/10 rounded-xl shadow-sm transition-all hover:shadow-md backdrop-blur-sm ${theme === 'light' ? 'bg-white/70' : 'bg-slate-800/60'}`}>
                    {/* السطر الأول: الأيقونة، الاسم، المستوى، وأزرار التعديل والحذف في سطر واحد */}
                    <div className="flex items-center justify-between gap-2 w-full">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${theme === 'light' ? 'bg-brand-green/10 text-brand-green' : 'bg-brand-green/20 text-brand-green'}`}>
                                <Network className="w-4 h-4" />
                            </div>
                            {editingNameNodeId === dept.id ? (
                                <div className="flex items-center gap-2 w-full max-w-sm">
                                    <input
                                        type="text"
                                        value={tempNodeName}
                                        onChange={(e) => setTempNodeName(e.target.value)}
                                        className={`flex-1 px-2 py-1 text-xs font-bold rounded border outline-none ${theme === 'light' ? 'bg-white border-brand-green/50 focus:ring-2 focus:ring-brand-green/30' : 'bg-slate-900 border-brand-green/50 focus:ring-2 focus:ring-brand-green/30 text-white'}`}
                                        autoFocus
                                        onKeyDown={(e) => { if (e.key === 'Enter') saveInlineName(dept.id, tempNodeName); if (e.key === 'Escape') setEditingNameNodeId(null); }}
                                    />
                                    <button onClick={() => saveInlineName(dept.id, tempNodeName)} className="p-1 text-white bg-brand-green hover:bg-brand-green/90 rounded shrink-0 transition-colors" title="حفظ الاسم"><Check className="w-3.5 h-3.5" /></button>
                                    <button onClick={() => setEditingNameNodeId(null)} className="p-1 text-gray-600 bg-gray-200 dark:bg-gray-700 dark:text-gray-300 hover:bg-gray-300 rounded shrink-0 transition-colors" title="إلغاء"><X className="w-3.5 h-3.5" /></button>
                                </div>
                            ) : (
                                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                                    <span className={`font-bold text-sm truncate ${theme === 'light' ? 'text-gray-800' : 'text-gray-100'}`} title={dept.name}>
                                        {dept.name}
                                    </span>
                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${theme === 'light' ? 'bg-brand-green/10 text-brand-green' : 'bg-brand-green/20 text-brand-green'}`}>
                                        مستوى {dept.level}
                                    </span>
                                </div>
                            )}
                        </div>

                        {/* أزرار التعديل والحذف مرفوعة هنا بجانب العنوان */}
                        <div className="flex items-center gap-1.5 shrink-0">
                            <button
                                onClick={() => {
                                    setEditingNameNodeId(dept.id);
                                    setTempNodeName(dept.name);
                                }}
                                className={`p-1.5 rounded-lg transition-colors ${theme === 'light' ? 'text-blue-600 bg-blue-50 hover:bg-blue-100' : 'text-blue-400 bg-blue-900/20 hover:bg-blue-900/40'}`}
                                title="تعديل اسم التشكيل"
                            >
                                <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                                onClick={() => handleDelete(dept.id)}
                                className={`p-1.5 rounded-lg transition-colors ${theme === 'light' ? 'text-red-600 bg-red-50 hover:bg-red-100' : 'text-red-400 bg-red-900/20 hover:bg-red-900/40'}`}
                                title="حذف التشكيل"
                            >
                                <Trash2 className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>

                    {/* السطر الثاني: المسؤول والبديل متجاوران في سطر واحد */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2 pt-2 border-t border-gray-100 dark:border-white/5 w-full">
                        {/* عمود المسؤول */}
                        <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`text-[11px] font-bold shrink-0 ${theme === 'light' ? 'text-gray-500' : 'text-gray-400'}`}>
                                المسؤول:
                            </span>
                            {editingManagerNodeId === dept.id ? (
                                <div className="w-full relative z-[999]">
                                    <div className={`flex flex-col gap-1 w-full p-2 rounded-lg border shadow-lg ${theme === 'light' ? 'bg-white border-gray-200' : 'bg-slate-900 border-white/20'}`}>
                                        <EmployeeSearch
                                            onSelect={(u) => saveInlineManager(dept.id, u.id)}
                                            placeholder="البحث باسم المسؤول..."
                                            autoFocus
                                            clearOnSelect
                                            showIcon={false}
                                            inputClassName="py-1 text-xs bg-white dark:bg-slate-800"
                                        />
                                        <div className="flex gap-1.5 w-full mt-1">
                                            <button onClick={() => saveInlineManager(dept.id, null)} className="flex-1 py-1 text-[10px] font-bold rounded bg-red-50 text-red-600 dark:bg-red-900/30 dark:text-red-400 hover:bg-red-100">إزالة المسؤول</button>
                                            <button onClick={() => setEditingManagerNodeId(null)} className="flex-1 py-1 text-[10px] font-bold rounded bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-gray-200 hover:bg-gray-300">إلغاء</button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div
                                    className="flex items-center gap-1.5 group/manager cursor-pointer min-w-0 flex-1 hover:opacity-80 transition-opacity"
                                    onClick={() => {
                                        setEditingDeputyNodeId(null);
                                        setEditingManagerNodeId(dept.id);
                                    }}
                                    title="انقر لتعيين أو تغيير المسؤول"
                                >
                                    <span 
                                        id={`emp-mgr-${dept.id}-${dept.manager_id || 'none'}`}
                                        className={`text-[11px] font-semibold truncate rounded px-1 ${
                                            activeMatch?.domId === `emp-mgr-${dept.id}-${dept.manager_id}`
                                                ? 'ring-2 ring-brand-green bg-brand-green/20 animate-pulse'
                                                : highlightedEmpId && highlightedEmpId === dept.manager_id
                                                ? 'ring-1 ring-amber-400 bg-amber-500/15'
                                                : ''
                                        } ${theme === 'light' ? 'text-gray-800' : 'text-gray-200'} ${!dept.manager_id && 'text-red-500/80 font-normal italic'}`}
                                    >
                                        {users.find(u => u.id === dept.manager_id)?.full_name || 'لا يوجد مسؤول'}
                                    </span>
                                    <Edit2 className="w-3 h-3 shrink-0 text-brand-green opacity-70 group-hover/manager:opacity-100" />
                                </div>
                            )}
                        </div>

                        {/* عمود البديل */}
                        <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`text-[11px] font-bold shrink-0 ${theme === 'light' ? 'text-gray-500' : 'text-gray-400'}`}>
                                البديل:
                            </span>
                            {editingDeputyNodeId === dept.id ? (
                                <div className="w-full relative z-[999]">
                                    <div className={`flex flex-col gap-1 w-full p-2 rounded-lg border shadow-lg ${theme === 'light' ? 'bg-white border-gray-200' : 'bg-slate-900 border-white/20'}`}>
                                        <EmployeeSearch
                                            onSelect={(u) => saveInlineDeputyManager(dept.id, u.id)}
                                            placeholder="البحث باسم البديل..."
                                            autoFocus
                                            clearOnSelect
                                            showIcon={false}
                                            inputClassName="py-1 text-xs bg-white dark:bg-slate-800"
                                        />
                                        <div className="flex gap-1.5 w-full mt-1">
                                            <button onClick={() => saveInlineDeputyManager(dept.id, null)} className="flex-1 py-1 text-[10px] font-bold rounded bg-red-50 text-red-600 dark:bg-red-900/30 dark:text-red-400 hover:bg-red-100">إزالة البديل</button>
                                            <button onClick={() => setEditingDeputyNodeId(null)} className="flex-1 py-1 text-[10px] font-bold rounded bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-gray-200 hover:bg-gray-300">إلغاء</button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div
                                    className="flex items-center gap-1.5 group/deputy cursor-pointer min-w-0 flex-1 hover:opacity-80 transition-opacity"
                                    onClick={() => {
                                        setEditingManagerNodeId(null);
                                        setEditingDeputyNodeId(dept.id);
                                    }}
                                    title="انقر لتعيين أو تغيير البديل"
                                >
                                    <span 
                                        id={`emp-dep-${dept.id}-${dept.deputy_manager_id || 'none'}`}
                                        className={`text-[11px] font-semibold truncate rounded px-1 ${
                                            activeMatch?.domId === `emp-dep-${dept.id}-${dept.deputy_manager_id}`
                                                ? 'ring-2 ring-blue-500 bg-blue-500/20 animate-pulse'
                                                : highlightedEmpId && highlightedEmpId === dept.deputy_manager_id
                                                ? 'ring-1 ring-amber-400 bg-amber-500/15'
                                                : ''
                                        } ${theme === 'light' ? 'text-gray-800' : 'text-gray-200'} ${!dept.deputy_manager_id && 'text-slate-400 font-normal italic'}`}
                                    >
                                        {users.find(u => u.id === dept.deputy_manager_id)?.full_name || 'لا يوجد بديل'}
                                    </span>
                                    <Edit2 className="w-3 h-3 shrink-0 text-blue-500 opacity-70 group-hover/deputy:opacity-100" />
                                </div>
                            )}
                        </div>
                        {recipient(dept)}
                    </div>
                </div>

                {/* Employees List Section */}
                <div className={`mt-2 pr-8 lg:pr-12`}>
                    <button
                        onClick={() => deptEmployees.length > 0 ? toggleNodeExpand(dept.id) : null}
                        className={`text-xs flex items-center gap-1 transition-colors ${deptEmployees.length === 0 ? 'text-gray-400 cursor-default' : (theme === 'light' ? 'text-brand-green hover:text-brand-green/80 font-bold' : 'text-brand-green hover:text-brand-green/80 font-bold')}`}
                        title={deptEmployees.length === 0 ? "لا يوجد موظفين في هذا التشكيل" : "عرض قائمة الموظفين"}
                    >
                        <span>الموظفين ({deptEmployees.length})</span>
                        {deptEmployees.length > 0 && (
                            <span className="text-[10px]">{isExpanded ? '▼' : '◀'}</span>
                        )}
                    </button>

                    {isExpanded && deptEmployees.length > 0 && (
                        <div className={`mt-2 flex flex-wrap gap-2 p-3 rounded-lg border ${theme === 'light' ? 'bg-gray-50 border-gray-100' : 'bg-white/5 border-white/5'}`}>
                            {deptEmployees.map(emp => (
                                <div 
                                    key={emp.id} 
                                    id={`emp-mem-${dept.id}-${emp.id}`}
                                    className={`text-xs px-2 py-1 rounded-md transition-all duration-300 ${
                                        activeMatch?.domId === `emp-mem-${dept.id}-${emp.id}`
                                            ? 'ring-2 ring-brand-green bg-brand-green/20 animate-pulse scale-105'
                                            : highlightedEmpId === emp.id
                                            ? 'ring-1 ring-amber-400 bg-amber-500/15'
                                            : ''
                                    } ${theme === 'light' ? 'bg-white text-gray-700 shadow-sm border border-gray-100' : 'bg-slate-800 text-gray-300 border border-white/10'}`}
                                >
                                    {emp.full_name}
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Render Children with Vertical & Horizontal Tree Lines */}
                {children.length > 0 && (
                    <div className="flex flex-col w-full pr-4 md:pr-8 relative mt-3 mr-1 md:mr-4">
                        {children.map((child, index) => {
                            const isLast = index === children.length - 1;
                            return (
                                <div key={child.id} className="relative w-full mb-3">
                                    {/* Vertical Line */}
                                    <div
                                        className={`absolute right-[-12px] md:right-[-24px] top-[-12px] w-[2px] ${isLast ? 'h-[2.5rem]' : 'h-[calc(100%+12px)]'} ${theme === 'light' ? 'bg-gray-200' : 'bg-gray-700/60'}`}
                                    />

                                    {/* Horizontal Line */}
                                    <div
                                        className={`absolute right-[-12px] md:right-[-24px] top-[1.5rem] w-3 md:w-6 h-[2px] ${theme === 'light' ? 'bg-gray-200' : 'bg-gray-700/60'}`}
                                    />

                                    {renderNode(child, allDepts)}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    // Find top-level nodes (no parent) and render them first
    const rootNodes = departments.filter(d => !d.parent_id);

    if (directory) {
        const assigned = departments.filter(d => d.inquiry_recipient_id).length;
        const results = departments.filter(d =>
            searchKey(d.name + (names.get(d.inquiry_recipient_id || '') || '')).includes(searchKey(filter)));
        return (
            <section className="mx-auto max-w-3xl p-3 space-y-3">
                <div className="flex items-center justify-between">
                    <h2 className="font-bold">إداري</h2>
                    <button type="button" className="text-sm text-emerald-600 py-2" onClick={() => setDirectory(false)}>العودة إلى الهيكلية</button>
                </div>
                <p className="text-sm">مستلمو الاستيضاحات · تم تعيين {assigned} من {departments.length}</p>
                <input className="w-full rounded-lg border p-2 bg-transparent text-sm" type="search"
                    aria-label="بحث في التكليفات" placeholder="ابحث باسم الجهة أو الإداري"
                    value={filter} onChange={e => setFilter(e.target.value)} />
                {loading ? <Loader2 className="animate-spin" /> : results.map(d => (
                    <article key={d.id} className="rounded-xl border border-slate-300/50 p-3">
                        <h3 className="font-bold text-sm">{d.name}</h3>
                        {recipient(d)}
                    </article>
                ))}
                {!loading && !results.length && <p>لا توجد نتائج</p>}
            </section>
        );
    }

    return (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500 w-full px-2 md:container md:mx-auto items-start">

            {/* Tree Section (Main View) */}
            <div className={`lg:col-span-2 min-w-0 rounded-2xl border shadow-sm backdrop-blur-md ${theme === 'light' ? 'bg-white/60 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                <div ref={toolbar} data-tree-toolbar className={`sticky top-[var(--app-header-height,0px)] z-[55] rounded-t-2xl shadow-sm ${theme === 'light' ? 'bg-white' : 'bg-slate-950'}`}>
                <div className={`p-2 md:p-3 border-b flex flex-col md:flex-row md:items-center justify-between gap-2 ${theme === 'light' ? 'bg-gray-50/50 border-gray-200' : 'bg-white/5 border-white/10'}`}>
                    <div className="hidden md:block flex-1">
                        <h3 className={`font-bold text-lg ${theme === 'light' ? 'text-gray-800' : 'text-white'}`}>شجرة الهيكلية الإدارية</h3>
                        <p className={`text-xs mt-1 ${theme === 'light' ? 'text-gray-500' : 'text-gray-400'}`}>
                            استعراض الأقسام، المجمعات، والشعب
                        </p>
                    </div>
                    <button type="button" onClick={() => setDirectory(true)}
                        className="rounded-lg bg-violet-100 text-violet-800 px-4 py-2 text-xs font-bold">إداري</button>
                    {/* Search Bar */}
                    <div className="relative w-full md:max-w-xs">
                        <Search className="w-4 h-4 text-gray-400 absolute right-3 top-2.5" />
                        <input
                            type="text"
                            placeholder="بحث عن موظف في الهيكلية..."
                            value={globalSearchTerm}
                            onChange={e => setGlobalSearchTerm(e.target.value)}
                            className={`w-full pr-9 pl-3 py-2 text-sm rounded-lg border transition-colors ${theme === 'light' ? 'bg-white border-gray-300 focus:border-brand-green outline-none' : 'bg-slate-800 border-white/20 text-white focus:border-brand-green outline-none'}`}
                        />
                        {globalSearchTerm && (
                            <div className={`absolute z-30 w-full mt-1 max-h-60 overflow-y-auto rounded-lg shadow-xl border ${theme === 'light' ? 'bg-white border-gray-200' : 'bg-slate-800 border-white/10'}`}>
                                {users
                                    .filter(u => searchKey(u.full_name).includes(searchKey(globalSearchTerm)))
                                    .sort((a, b) => {
                                        const aStarts = a.full_name.startsWith(globalSearchTerm);
                                        const bStarts = b.full_name.startsWith(globalSearchTerm);
                                        if (aStarts && !bStarts) return -1;
                                        if (!aStarts && bStarts) return 1;
                                        return 0;
                                    })
                                    .slice(0, 30)
                                    .map(u => {
                                        const matchCount = findEmployeeMatchesInTree(u.id).length;
                                        return (
                                            <div
                                                key={u.id}
                                                onClick={() => handleSearchSelect(u)}
                                                className={`p-3 text-sm cursor-pointer border-b last:border-0 transition-colors ${theme === 'light' ? 'hover:bg-brand-green/10 border-gray-100 text-gray-800' : 'hover:bg-brand-green/20 border-white/5 text-gray-200'}`}
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="font-bold">{u.full_name}</span>
                                                    {matchCount > 1 && (
                                                        <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                                            {matchCount} مواقع
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="text-[10px] opacity-70 mt-0.5">{u.dept_text || u.section_text || u.unit_text || 'غير محدد'}</div>
                                            </div>
                                        );
                                    })}
                                {users.filter(u => u.full_name.includes(globalSearchTerm)).length === 0 && (
                                    <div className="p-3 text-sm text-gray-500 text-center">لا يوجد موظف بهذا الاسم</div>
                                )}
                            </div>
                        )}
                    </div>
                </div>

                {/* شريط التنقّل المدمج عند ظهور الموظف في أكثر من موقع (أو لتثبيت الموقع الحالي) */}
                {searchMatches.length > 0 && activeMatch && (
                    <div className={`px-2 py-2 border-b flex flex-nowrap whitespace-nowrap items-center justify-between gap-1 text-xs ${
                        searchMatches.length > 1
                            ? (theme === 'light' ? 'bg-amber-50/90 border-amber-200 text-amber-900' : 'bg-amber-950/40 border-amber-700/40 text-amber-200')
                            : (theme === 'light' ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900' : 'bg-emerald-950/30 border-emerald-700/40 text-emerald-200')
                    }`}>
                        <div className="flex min-w-0 items-center gap-1">
                            <span title={searchedUserName ?? undefined} className="font-bold truncate">{getTripartiteName(searchedUserName, "words")}</span>
                            <span className="px-2 py-0.5 rounded-full font-bold bg-white/80 dark:bg-slate-800/80 border border-current/20">
                                {searchMatches.length > 1
                                    ? `الموقع ${currentIndex + 1} من ${searchMatches.length}`
                                    : 'موقع واحد'}
                            </span>

                        </div>
                        <div className="flex items-center gap-1.5">
                            {searchMatches.length > 1 && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => jumpToMatch(currentIndex - 1)}
                                        className="flex items-center gap-1 px-2.5 py-1 rounded-md font-bold bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors"
                                        title="الانتقال إلى الموقع السابق"
                                    >
                                        <ChevronUp className="w-3.5 h-3.5" />
                                        <span className="hidden sm:inline">السابق</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => jumpToMatch(currentIndex + 1)}
                                        className="flex items-center gap-1 px-2.5 py-1 rounded-md font-bold bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors"
                                        title="الانتقال إلى الموقع التالي"
                                    >
                                        <ChevronDown className="w-3.5 h-3.5" />
                                        <span className="hidden sm:inline">التالي</span>
                                    </button>
                                </>
                            )}
                            <button
                                type="button"
                                onClick={clearSearchHighlight}
                                className="p-1 rounded-md hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                                title="إلغاء التمييز"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                    </div>
                )}

                </div>
                <div className="flex flex-col overflow-x-auto">
                    {loading ? (
                        <div className="p-8 flex justify-center w-full">
                            <Loader2 className="w-6 h-6 animate-spin text-brand-green" />
                        </div>
                    ) : rootNodes.length > 0 ? (
                        <div className="min-w-fit w-full pb-4">
                            {rootNodes.map(node => renderNode(node, departments))}
                        </div>
                    ) : (
                        <div className={`p-8 text-center ${theme === 'light' ? 'text-gray-500' : 'text-gray-400'}`}>
                            لا توجد أي أقسام أو شعب مضافة حتى الآن.
                        </div>
                    )}
                </div>
            </div>

            {/* Form Section (Sidebar) */}
            <div className={`lg:col-span-1 lg:sticky lg:top-6 p-6 rounded-2xl border shadow-sm backdrop-blur-md ${theme === 'light' ? 'bg-white/60 border-gray-200' : 'bg-slate-950/60 border-white/10'}`}>
                <div className="flex items-center gap-3 mb-6">
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${theme === 'light' ? 'bg-brand-green/10 text-brand-green' : 'bg-brand-green/20 text-brand-green'}`}>
                        <Network className="w-5 h-5" />
                    </div>
                    <div>
                        <h2 className={`font-bold text-lg ${theme === 'light' ? 'text-gray-900' : 'text-white'}`}>
                            {isEditing ? 'تعديل التشكيل الإداري' : 'إضافة تشكيل جديد'}
                        </h2>
                    </div>
                </div>

                <div className="grid grid-cols-1 gap-4 mb-4">
                    <div className="space-y-1.5">
                        <label className={`text-sm font-semibold ${theme === 'light' ? 'text-gray-700' : 'text-gray-300'}`}>اسم التشكيل</label>
                        <input
                            type="text"
                            value={currentDept.name}
                            onChange={(e) => setCurrentDept({ ...currentDept, name: e.target.value })}
                            placeholder="مثال: قسم الشبكات"
                            className={`w-full p-2.5 rounded-lg border focus:outline-none focus:ring-2 ${theme === 'light' ? 'bg-white border-gray-300 text-gray-900 focus:ring-brand-green/50' : 'bg-slate-800 border-white/10 text-white focus:ring-brand-green/50'}`}
                        />
                    </div>

                    <div className="space-y-1.5">
                        <label className={`text-sm font-semibold ${theme === 'light' ? 'text-gray-700' : 'text-gray-300'}`}>المستوى الإداري</label>
                        <select
                            value={currentDept.level}
                            onChange={(e) => setCurrentDept({ ...currentDept, level: parseInt(e.target.value) })}
                            className={`w-full p-2.5 rounded-lg border focus:outline-none focus:ring-2 ${theme === 'light' ? 'bg-white border-gray-300 text-gray-900 focus:ring-brand-green/50' : 'bg-slate-800 border-white/10 text-white focus:ring-brand-green/50'}`}
                        >
                            <option value={1}>مستوى 1 (المدير)</option>
                            <option value={2}>مستوى 2 (المعاون)</option>
                            <option value={3}>مستوى 3 (أقسام / مجمعات رئيسية)</option>
                            <option value={4}>مستوى 4 (شعب فرعية)</option>
                            <option value={5}>مستوى 5 (وحدات)</option>
                        </select>
                    </div>

                    <div className="space-y-1.5">
                        <label className={`text-sm font-semibold ${theme === 'light' ? 'text-gray-700' : 'text-gray-300'}`}>المرجع الأعلى (الارتباط)</label>
                        <select
                            value={currentDept.parent_id || ""}
                            onChange={(e) => setCurrentDept({ ...currentDept, parent_id: e.target.value || null })}
                            className={`w-full p-2.5 rounded-lg border focus:outline-none focus:ring-2 ${theme === 'light' ? 'bg-white border-gray-300 text-gray-900 focus:ring-brand-green/50' : 'bg-slate-800 border-white/10 text-white focus:ring-brand-green/50'}`}
                        >
                            <option value="">-- كجهة رئيسية عليا --</option>
                            {departments.filter(d => d.id !== currentDept.id).map(d => (
                                <option key={d.id} value={d.id}>{d.name} (مستوى {d.level})</option>
                            ))}
                        </select>
                    </div>

                    <div className="space-y-1.5">
                        <label className={`text-sm font-semibold ${theme === 'light' ? 'text-gray-700' : 'text-gray-300'}`}>المسؤول (المدير/مسؤول الشعبة)</label>
                        <select
                            value={currentDept.manager_id || ""}
                            onChange={(e) => setCurrentDept({ ...currentDept, manager_id: e.target.value || null })}
                            className={`w-full p-2.5 rounded-lg border focus:outline-none focus:ring-2 ${theme === 'light' ? 'bg-white border-gray-300 text-gray-900 focus:ring-brand-green/50' : 'bg-slate-800 border-white/10 text-white focus:ring-brand-green/50'}`}
                        >
                            <option value="">-- بدون مسؤول حالياً --</option>
                            {users.map(u => (
                                <option key={u.id} value={u.id}>{u.full_name}</option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className="flex flex-col gap-3 mt-6">
                    <button
                        onClick={handleSave}
                        disabled={saving}
                        className="w-full py-3 bg-brand-green hover:bg-brand-green/90 text-white rounded-lg font-bold flex items-center justify-center gap-2 shadow-lg disabled:opacity-50"
                    >
                        {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : (isEditing ? <Save className="w-5 h-5" /> : <Plus className="w-5 h-5" />)}
                        {isEditing ? 'حفظ التغييرات' : 'إضافة للهيكلية'}
                    </button>
                    {isEditing && (
                        <button
                            onClick={cancelEdit}
                            className={`w-full py-2.5 rounded-lg font-bold transition-colors ${theme === 'light' ? 'bg-gray-200 text-gray-700 hover:bg-gray-300' : 'bg-white/10 text-white hover:bg-white/20'}`}
                        >
                            إلغاء التعديل
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};
