import { useState } from "react";
import { Shield, ScanFace, ScanSearch } from "lucide-react";
import { AccordionSection } from "../ui/AccordionSection";
import { AndroidPackageCard } from "./AndroidPackageCard";
import { SupervisorPermissions } from "./SupervisorPermissions";
import { CustomAudit } from "./CustomAudit";
import { FacePasswordCard } from "./FacePasswordCard";
import { cn } from "../../lib/utils";

interface SupervisorsHubProps {
    theme: 'light' | 'dark';
    currentUser: any;
}

export const SupervisorsHub = ({ theme, currentUser }: SupervisorsHubProps) => {
    const [expandedSections, setExpandedSections] = useState({
        sup_permissions: true,
        sup_face_password: false,
        sup_custom_audit: false
    });

    const toggleSection = (sectionId: 'sup_permissions' | 'sup_face_password' | 'sup_custom_audit') => {
        setExpandedSections(prev => ({
            ...prev,
            [sectionId]: !prev[sectionId]
        }));
    };

    return (
        <div className="space-y-4 animate-in fade-in slide-in-from-right-5 duration-300 font-tajawal max-w-5xl mx-auto px-1 sm:px-2">
            {/* بطاقة الهيدر الترحيبية للإشراف */}
            <div className={cn(
                "rounded-2xl p-5 border shadow-sm",
                theme === 'light'
                    ? "bg-gradient-to-br from-amber-50 to-orange-50 border-amber-200/60 shadow-amber-200/30"
                    : "bg-gradient-to-br from-amber-950/30 to-orange-950/20 border-amber-500/10"
            )}>
                <div className="flex items-center gap-3">
                    <div className={cn(
                        "w-11 h-11 rounded-xl flex items-center justify-center shrink-0 shadow-sm",
                        theme === 'light'
                            ? "bg-amber-500/10 text-amber-600 border border-amber-500/20"
                            : "bg-amber-500/20 text-amber-400 border border-amber-500/30"
                    )}>
                        <Shield className="w-6 h-6" />
                    </div>
                    <div>
                        <h2 className={cn("text-base sm:text-lg font-bold", theme === 'light' ? "text-amber-950" : "text-amber-300")}>
                            لوحة المشرفين والرقابة
                        </h2>
                        <p className={cn("text-xs mt-0.5", theme === 'light' ? "text-amber-800/80" : "text-amber-400/70")}>
                            إدارة رتب المشرفين، الرقابة المالية والإدارية، وتفويض الوصول للأنظمة
                        </p>
                    </div>
                </div>
            </div>

            {/* حزمة تطبيق أندرويد الحصرية للمهندس مسلم عقيل */}
            <AndroidPackageCard theme={theme} currentUser={currentUser} />

            {/* قسم صلاحيات المشرفين */}
            <AccordionSection
                id="sup_permissions"
                title="صلاحيات المشرفين والأدوار الإدارية"
                icon={Shield}
                isOpen={expandedSections.sup_permissions}
                color="from-amber-600 to-yellow-500"
                onToggle={() => toggleSection('sup_permissions')}
            >
                <div className="p-1 sm:p-2">
                    <SupervisorPermissions theme={theme} />
                </div>
            </AccordionSection>

            {['developer', 'general'].includes(currentUser?.admin_role) && (
                <AccordionSection
                    id="sup_face_password"
                    title="كلمة مرور تسجيل الوجه"
                    icon={ScanFace}
                    isOpen={expandedSections.sup_face_password}
                    color="from-blue-600 to-indigo-500"
                    onToggle={() => toggleSection('sup_face_password')}
                >
                    <div className="p-2 sm:p-4">
                        <FacePasswordCard />
                    </div>
                </AccordionSection>
            )}

            {/* قسم التدقيق المخصص */}
            <AccordionSection
                id="sup_custom_audit"
                title="تدقيق مخصص للعمليات والبيانات"
                icon={ScanSearch}
                isOpen={expandedSections.sup_custom_audit}
                color="from-cyan-600 to-teal-500"
                onToggle={() => toggleSection('sup_custom_audit')}
            >
                <div className="p-2 sm:p-4">
                    <CustomAudit onClose={() => toggleSection('sup_custom_audit')} />
                </div>
            </AccordionSection>
        </div>
    );
};
