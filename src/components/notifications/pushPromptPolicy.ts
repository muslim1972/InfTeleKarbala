/** قواعد بطاقة «فعّل الإشعارات» (D281). دوال خالصة: لا شبكة ولا مكتبة، فتُحسم الحالة قبل أول رسم */
export type PromptView = 'ask' | 'finish' | 'blocked' | 'install' | 'done';
type Platform = 'ios' | 'android' | 'desktop';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const LATER_MS = 7 * 24 * 60 * 60 * 1000;
const laterKey = (user: string) => `push_later:${user}`;
const incompleteKey = (user: string) => `push_incomplete:${user}`;

export const viewFor = (
  { permission, incomplete, platform, standalone }:
  { permission: NotificationPermission | null; incomplete: boolean; platform: Platform; standalone: boolean },
): PromptView | null => {
  // آيفون لا يعطي الإشعارات إلا لتطبيق مضاف إلى الشاشة الرئيسية
  if (permission === null) return platform === 'ios' && !standalone ? 'install' : null;
  if (permission === 'default') return 'ask';
  if (permission === 'denied') return 'blocked';
  return incomplete ? 'finish' : null;
};

/** «لاحقاً» تخفي البطاقة أسبوعاً لهذا الحساب على هذا الجهاز */
export const isSnoozed = (store: Store, user: string, now: number) => {
  const until = Number(store.getItem(laterKey(user)));
  return until > now && until <= now + LATER_MS; // ساعة هاتف أُرجعت لا تخفيها إلى الأبد
};
export const snooze = (store: Store, user: string, now: number) => store.setItem(laterKey(user), String(now + LATER_MS));

export const wasIncomplete = (store: Store, user: string) => store.getItem(incompleteKey(user)) === '1';
export const rememberIncomplete = (store: Store, user: string, incomplete: boolean) =>
  incomplete ? store.setItem(incompleteKey(user), '1') : store.removeItem(incompleteKey(user));

export const stepsFor = (view: 'blocked' | 'install', platform: Platform, standalone: boolean): string[] => {
  if (view === 'install') return ['افتح هذه الصفحة في Safari واضغط زر المشاركة', 'اختر «إضافة إلى الشاشة الرئيسية»', 'افتح التطبيق من أيقونته الجديدة، ثم فعّل الإشعارات'];
  if (platform === 'ios') return ['افتح إعدادات الآيفون ثم «الإشعارات»', 'اختر التطبيق من القائمة', 'شغّل «السماح بالإشعارات» ثم أعد فتح التطبيق'];
  if (platform === 'android' && standalone) return ['اضغط مطولاً على أيقونة التطبيق ثم «معلومات التطبيق»', 'افتح «الإشعارات»', 'شغّل السماح بالإشعارات ثم أعد فتح التطبيق'];
  return ['اضغط الرمز المجاور لعنوان الموقع في أعلى المتصفح', 'افتح «الأذونات» ثم «الإشعارات»', 'اختر «سماح» ثم أعد فتح التطبيق'];
};
