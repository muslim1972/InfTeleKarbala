import { useState } from "react";
import { UserPolls } from "./UserPolls";
import { MediaSupervisionPanel } from "../admin/MediaSupervisionPanel";
import { isDeveloperLevel } from "../../utils/permissions";
import { useAuth } from "../../context/AuthContext";
import { Newspaper, SlidersHorizontal } from "lucide-react";
import { cn } from "../../lib/utils";

export const MediaTabContent = () => {
    const { user } = useAuth();

    // التحقق من صلاحية إشراف الإعلام (مطور، مشرف عام، أو مشرف إعلام)
    const canAccessMediaAdmin = Boolean(
        user?.admin_role === 'media' ||
        user?.admin_role === 'general' || user?.admin_role === 'director' ||
        isDeveloperLevel(user?.admin_role)
    );

    const [subTab, setSubTab] = useState<'posts' | 'supervision'>('posts');

    // إذا لم يكن المستخدم مطوراً أو عاماً أو مشرف إعلام: تظهر المنشورات مباشرة دون أي شريط تبويبات فرعي
    if (!canAccessMediaAdmin) {
        return <UserPolls />;
    }

    return (
        <div className="space-y-3 w-full">
            {/* شريط التبويبات الفرعية للإعلام (يظهر حصراً للمطور والمشرف العام ومشرف الإعلام) */}
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-muted/50 dark:bg-slate-900/60 rounded-xl border border-input/60 shadow-inner w-full max-w-md mx-auto select-none">
                {/* 1. الزر الأيمن: المنشورات */}
                <button
                    type="button"
                    onClick={() => setSubTab('posts')}
                    className={cn(
                        "flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-all duration-200 active:scale-95 truncate",
                        subTab === 'posts'
                            ? "bg-brand-green text-white shadow-md shadow-brand-green/30 font-extrabold"
                            : "text-slate-700 dark:text-slate-300 hover:bg-muted/80 hover:text-foreground"
                    )}
                >
                    <Newspaper className="w-4 h-4 shrink-0" />
                    <span>المنشورات</span>
                </button>

                {/* 2. الزر الأيسر: الإشراف */}
                <button
                    type="button"
                    onClick={() => setSubTab('supervision')}
                    className={cn(
                        "flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs sm:text-sm font-bold transition-all duration-200 active:scale-95 truncate",
                        subTab === 'supervision'
                            ? "bg-teal-600 text-white shadow-md shadow-teal-600/30 font-extrabold"
                            : "text-slate-700 dark:text-slate-300 hover:bg-muted/80 hover:text-foreground"
                    )}
                >
                    <SlidersHorizontal className="w-4 h-4 shrink-0" />
                    <span>الإشراف</span>
                </button>
            </div>

            {/* المحتوى المعروض بناءً على التبويب المختار */}
            <div className="w-full mt-2 animate-in fade-in duration-200">
                {subTab === 'posts' ? (
                    <UserPolls />
                ) : (
                    <div className="max-w-4xl mx-auto">
                        <MediaSupervisionPanel />
                    </div>
                )}
            </div>
        </div>
    );
};
