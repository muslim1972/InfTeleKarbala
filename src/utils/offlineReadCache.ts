import { enrollmentDeadline, isSupervisor } from '../components/auth/supervision';
import localForage from 'localforage';
import type { AppUser } from '../context/AuthContext';

const OFFLINE_TTL_MS = 12 * 60 * 60 * 1000; // 12 ساعة كحد أقصى للقراءة بدون اتصال

export interface OfflineProfileSnapshot {
    user: AppUser;
    cachedAt: number;
    trustedUntil: number;
}

const offlineStore = localForage.createInstance({
    name: 'inftele_karbala',
    storeName: 'offline_read_snapshot',
    description: 'لقطة القراءة المؤقتة للموظف عند انقطاع الاتصال',
});

const SNAPSHOT_KEY = 'last_employee_snapshot';

function isEligibleForOfflineCache(user: AppUser | null | undefined): boolean {
    if (!user || !user.id) return false;
    if (Date.now() >= enrollmentDeadline && isSupervisor(user)) return false;
    if (user.id === 'visitor-id') return false;
    if (user.role === 'kiosk' || user.admin_role === 'kiosk') return false;
    return true;
}

/**
 * يحفظ لقطة قراءة آمنة للملف الشخصي للموظف الحالي فقط (بدون واصف الوجه أو أي أسرار).
 */
export async function saveOfflineProfileSnapshot(user: AppUser, trustedUntil: number): Promise<void> {
    if (!isEligibleForOfflineCache(user)) return;
    try {
        const sanitizedUser: AppUser = {
            ...user,
            face_descriptor: null,
        };
        const payload: OfflineProfileSnapshot = {
            user: sanitizedUser,
            cachedAt: Date.now(),
            trustedUntil,
        };
        await offlineStore.setItem(SNAPSHOT_KEY, payload);
    } catch {
        // تجاهل أخطاء التخزين الصامتة
    }
}

/**
 * يسترجع لقطة القراءة المؤقتة عند انقطاع الإنترنت إن لم تنتهِ صلاحيتها (12 ساعة).
 */
export async function getOfflineProfileSnapshot(): Promise<OfflineProfileSnapshot | null> {
    try {
        const payload = await offlineStore.getItem<OfflineProfileSnapshot>(SNAPSHOT_KEY);
        if (!payload || !payload.user || !payload.cachedAt) return null;
        if (!Number.isFinite(payload.trustedUntil) || payload.trustedUntil <= Date.now() || !isEligibleForOfflineCache(payload.user) || Date.now() - payload.cachedAt > OFFLINE_TTL_MS) {
            await offlineStore.removeItem(SNAPSHOT_KEY);
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}

/**
 * يمسح لقطة القراءة المؤقتة فوراً عند تسجيل الخروج أو إلغاء الجلسة من الخادم.
 */
export async function clearOfflineProfileSnapshot(): Promise<void> {
    try {
        await offlineStore.removeItem(SNAPSHOT_KEY);
    } catch {
        // تجاهل
    }
}
