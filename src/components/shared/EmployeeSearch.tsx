import { useRef, useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Search, Loader2, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext';
import { useEmployeeSearch } from '../../hooks/useEmployeeSearch';
import { useGovernorate } from '../../context/GovernorateContext';
import { formatAdministrativeStatusBadge } from '../../utils/employeeStatusHelpers';

interface EmployeeSearchProps {
    onSelect: (employee: any) => void;
    placeholder?: string;
    className?: string;
    inputClassName?: string;
    includeFinancialRecords?: boolean;
    includeRole?: boolean;
    limit?: number;
    searchUsername?: boolean;
    disabled?: boolean;
    value?: string; // For controlled input (displaying selected name)
    onChange?: (val: string) => void; // When user types
    autoFocus?: boolean;
    showIcon?: boolean;
    /** مسح حقل البحث وإغلاقه فور اختيار الموظف */
    clearOnSelect?: boolean;
    /** أصناف إضافية لمنفذ القائمة المنسدلة (مثلاً رفع z-index داخل نوافذ مودال أعلى) */
    portalClassName?: string;
    /** تحديد المحافظة (افتراضياً تؤخذ من الجلسة النشطة) */
    governorate?: string;
}

export function EmployeeSearch({
    onSelect,
    placeholder = "البحث عن موظف (الاسم، الرقم الوظيفي)...",
    className,
    inputClassName,
    includeFinancialRecords = false,
    includeRole = false,
    searchUsername = false,
    limit = 10,
    disabled = false,
    value,
    onChange,
    autoFocus = false,
    showIcon = true,
    clearOnSelect = false,
    portalClassName,
    governorate
}: EmployeeSearchProps) {
    const { theme } = useTheme();
    const searchRef = useRef<HTMLDivElement>(null);
    const [show, setShow] = useState(false);
    const { activeGovernorate } = useGovernorate();

    const activeGov = governorate !== undefined ? governorate : (activeGovernorate || undefined);

    const {
        query: internalQuery,
        setQuery: setInternalQuery,
        results: suggestions,
        isSearching
    } = useEmployeeSearch({
        includeFinancialRecords,
        includeRole,
        searchUsername,
        limit,
        enabled: !disabled,
        governorate: activeGov
    });

    // Controlled vs uncontrolled query
    const query = value !== undefined ? value : internalQuery;
    const handleQueryChange = (val: string) => {
        if (onChange) onChange(val);
        else setInternalQuery(val);
        setShow(true);
    };

    // Sync controlled value into the hook for search
    useEffect(() => {
        if (value !== undefined) {
            setInternalQuery(value);
        }
    }, [value, setInternalQuery]);

    const showSuggestions = show && suggestions.length > 0 && query.trim().length > 0;
    const [portalInfo, setPortalInfo] = useState<{ style: CSSProperties; openUp: boolean } | null>(null);

    useLayoutEffect(() => {
        if (!showSuggestions || !searchRef.current) {
            setPortalInfo(null);
            return;
        }
        const rect = searchRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        const spaceAbove = rect.top;
        const openUp = spaceBelow < 300 && spaceAbove > spaceBelow;
        const maxHeight = Math.max(140, Math.min(350, (openUp ? spaceAbove : spaceBelow) - 12));
        setPortalInfo({
            openUp,
            style: {
                left: `${rect.left}px`,
                width: `${rect.width}px`,
                maxHeight: `${maxHeight}px`,
                ...(openUp
                    ? { bottom: `${window.innerHeight - rect.top + 4}px` }
                    : { top: `${rect.bottom + 4}px` })
            }
        });
    }, [showSuggestions, suggestions, query]);

    useEffect(() => {
        if (!showSuggestions) return;
        const handleResize = () => {
            if (!searchRef.current) return;
            const rect = searchRef.current.getBoundingClientRect();
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            const openUp = spaceBelow < 300 && spaceAbove > spaceBelow;
            const maxHeight = Math.max(140, Math.min(350, (openUp ? spaceAbove : spaceBelow) - 12));
            setPortalInfo({
                openUp,
                style: {
                    left: `${rect.left}px`,
                    width: `${rect.width}px`,
                    maxHeight: `${maxHeight}px`,
                    ...(openUp
                        ? { bottom: `${window.innerHeight - rect.top + 4}px` }
                        : { top: `${rect.bottom + 4}px` })
                }
            });
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, [showSuggestions]);
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            // Ignore if click is inside the search portal or inside input container
            if (e.target instanceof Element && e.target.closest('.employee-search-portal')) return;

            if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
                setShow(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [onChange, setInternalQuery]);

    const handleSelect = (user: any) => {
        if (clearOnSelect) {
            setInternalQuery('');
            if (onChange) onChange('');
        } else {
            if (onChange) onChange(user.full_name);
            else setInternalQuery(user.full_name);
        }

        setShow(false);
        onSelect(user);
    };

    const labelClr = theme === 'light' ? 'text-gray-600' : 'text-white/60';
    const textClr = theme === 'light' ? 'text-gray-900' : 'text-white';
    const inputBg = theme === 'light' ? 'bg-gray-50 border-gray-200 text-gray-900' : 'bg-black/40 border-white/10 text-white';

    return (
        <div className={cn("relative w-full", className)} ref={searchRef}>
            <div className="relative">
                <input
                    type="text"
                    placeholder={placeholder}
                    value={query}
                    onChange={e => handleQueryChange(e.target.value)}
                    onFocus={() => {
                        if (query.trim().length > 0) setShow(true);
                    }}
                    autoFocus={autoFocus}
                    disabled={disabled}
                    className={cn(
                        "w-full rounded-lg px-3 py-2.5 text-sm border focus:outline-none focus:border-brand-green/50 transition-colors",
                        showIcon && "pr-9",
                        inputBg,
                        disabled && "opacity-50 cursor-not-allowed",
                        inputClassName
                    )}
                />
                
                {showIcon && (
                    <Search className={cn("absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4", labelClr)} />
                )}
                
                <div className="absolute left-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
                    {isSearching && <Loader2 className="w-4 h-4 animate-spin text-brand-green/50" />}
                    {query && !disabled && (
                        <button 
                            type="button"
                            onClick={() => {
                                setInternalQuery('');
                                if (onChange) onChange('');
                                setShow(false);
                            }}
                            aria-label="مسح البحث"
                            className={cn("p-1 hover:bg-black/5 dark:hover:bg-white/10 rounded-full transition-colors", labelClr)}
                        >
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>

            {/* Suggestions Portal to avoid clipping issues */}
            {showSuggestions && portalInfo && createPortal(
                <div
                    className={cn(
                        "employee-search-portal fixed backdrop-blur-xl border rounded-lg shadow-2xl overflow-hidden z-[9999] overflow-y-auto animate-in fade-in duration-200",
                        portalInfo.openUp ? "slide-in-from-bottom-2" : "slide-in-from-top-2",
                        theme === 'light' ? 'bg-white border-gray-200' : 'bg-slate-900/95 border-white/10',
                        portalClassName
                    )}
                    style={portalInfo.style}
                >
                    {suggestions.map((user, idx) => {
                        const statusBadge = formatAdministrativeStatusBadge(user);
                        return (
                        <button
                            key={user.id || idx}
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => handleSelect(user)}
                            className={cn(
                                "w-full text-right px-4 py-3 border-b last:border-0 flex flex-col transition-colors",
                                theme === 'light' ? 'hover:bg-gray-50 border-gray-100' : 'hover:bg-white/10 border-white/5'
                            )}
                        >
                            <div className="flex items-center justify-between gap-2 w-full mb-1">
                                <span className={cn("text-sm font-bold truncate", textClr)}>{user.full_name}</span>
                                <span className={cn("text-xs font-mono shrink-0", labelClr)}>{user.job_number || 'بدون رقم'}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 w-full">
                                {user.username && (
                                    <span className={cn("text-[10px]", labelClr)}>@{user.username}</span>
                                )}
                                {statusBadge && (
                                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                                        {statusBadge}
                                    </span>
                                )}
                            </div>
                        </button>
                        );
                    })}
                </div>,
                document.body
            )}
        </div>
    );
}
