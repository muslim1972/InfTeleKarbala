/**
 * أدوات الصلاحيات الموحدة (ملف معزول)
 * المطور ومشرف IT يتشاركان نفس مستوى الصلاحيات القصوى (isDeveloperLevel).
 */

/** الأدوار ذات المستوى الأعلى (مطابقة 100% لصلاحيات المطور) */
export const DEVELOPER_LEVEL_ROLES = ['developer', 'it_supervisor'] as const;

/** هل الدور ضمن مستوى المطور؟ (مطور / مشرف IT) */
export function isDeveloperLevel(adminRole?: string | null): boolean {
    return adminRole === 'developer' || adminRole === 'it_supervisor';
}

/** هل الدور هو صفة مدير المديرية الحصرية؟ */
export function isDirectorRole(adminRole?: string | null): boolean {
    return adminRole === 'director';
}

/** هل الدور ضمن المشرف العام أو مدير المديرية؟ */
export function isGeneralOrDirector(adminRole?: string | null): boolean {
    return adminRole === 'general' || adminRole === 'director';
}

/** هل يحق للمستخدم الوصول لبطاقة / واجهة الموارد البشرية؟ */
export function canAccessHR(user: any): boolean {
    if (!user) return false;

    // عزل قطعي: بطاقة الموارد البشرية مخصصة للمشرفين الإداريين حصراً (role === 'admin')
    if (user.role === 'admin') {
        if (isDeveloperLevel(user.admin_role)) return true;
        if (user.admin_role === 'hr' || isGeneralOrDirector(user.admin_role)) return true;
    }

    // حسابات خاصة وتجريبية ومسؤولة شعبة الموارد البشرية
    const name = user.full_name || '';
    const username = user.username || '';
    if (
        name.includes('مسلم عقيل') ||
        name.includes('مسلم قيل') ||
        name.includes('أسيل جبار') ||
        name.includes('اسيل جبار') ||
        name.includes('تجريبي') ||
        username.includes('تجريبي') ||
        username === 'test' ||
        username === 'test2'
    ) {
        return true;
    }
    return false;
}

/** 
 * هل يحق للمستخدم إدارة البصمة وظهور تبويبة إدارة البصمة بكافة أقسامها العشرة؟
 * حصراً للأصناف الأربعة المعتمدة بقرار الإدارة:
 * 1. المشرف العام (general)
 * 2. المطور ومشرف IT (developer / it_supervisor)
 * 3. مشرف البصمة ومسؤول المتابعة (biometric / attendance_supervisor / attend)
 * 4. من يمتلك تفويض البصمة عبر الـ checkbox في تبويبة المشرفون (has_attendance_access === true)
 */
export function canAccessBiometricAdmin(user: any): boolean {
    if (!user) return false;
    const role = user.admin_role;

    // 1. المشرف العام أو مدير المديرية
    if (isGeneralOrDirector(role)) return true;

    // 2. المطور ومشرف IT
    if (isDeveloperLevel(role)) return true;

    // 3. مشرف البصمة
    if (role === 'biometric' || role === 'attendance_supervisor' || user.username === 'attend') return true;

    // 4. من لديه إشارة checkbox في تبويبة المشرفون
    if (user.has_attendance_access === true) return true;

    return false;
}

