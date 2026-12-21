import { formatDate } from './formatDate';

export const administrativeStatusLabels = {
  secondment: 'منسب',
  five_year_leave: 'مجاز 5 سنوات',
  caregiver_leave: 'إجازة معيل',
  study_leave: 'إجازة دراسية',
  special_exemption: 'إعفاءات خاصة',
  childbirth_leave: 'إجازة وضع',
  maternity_leave: 'إجازة أمومة',
  deceased: 'وفاة الموظف',
} as const;

export type AdministrativeStatusType = keyof typeof administrativeStatusLabels;

export interface ClosedAdministrativeStatus {
  administrative_status: string;
  admin_status_detachment_date: string | null;
  return_date: string;
}

export interface AdministrativeStatusRecord {
  admin_status_history?: ClosedAdministrativeStatus[] | null;
  administrative_status?: AdministrativeStatusType | string | null;
  admin_status_entity?: string | null;
  admin_status_order_number?: string | null;
  admin_status_order_date?: string | null;
  admin_status_detachment_date?: string | null;
}

const baghdadDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Baghdad',
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

export function getBaghdadTodayStr(): string {
  const parts = baghdadDate.formatToParts(new Date());
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)?.value).join('-');
}

/**
 * يتحقق مما إذا كان الموظف منفكاً حالياً (أو بتاريخ معين) بسبب:
 * تنسيب أو إجازة إدارية، اعتباراً من تاريخ الانفكاك فصاعداً.
 */
export function isEmployeeDetached(
  emp?: AdministrativeStatusRecord | null,
  dateStr?: string
): boolean {
  return Boolean(detachedStatusAt(emp, dateStr || getBaghdadTodayStr()));
}

// يوم الانفكاك مشمول ويوم المباشرة أول يوم يُطالب فيه الموظف بالبصمة.
export function detachedStatusAt(
  emp: AdministrativeStatusRecord | null | undefined,
  targetDate: string
): AdministrativeStatusRecord | undefined {
  if (!emp) return;
  if (getAdministrativeStatusLabel(emp.administrative_status) &&
      (emp.admin_status_detachment_date
        ? targetDate >= emp.admin_status_detachment_date
        : !isAttendanceOnlyLeave(emp.administrative_status) && emp.administrative_status !== 'study_leave')) return emp;

  if (!Array.isArray(emp.admin_status_history)) return;
  return emp.admin_status_history.find(period =>
    getAdministrativeStatusLabel(period?.administrative_status) &&
    (period.admin_status_detachment_date === null || period.admin_status_detachment_date <= targetDate) &&
    targetDate < period.return_date
  );
}

export function getAdministrativeStatusLabel(status?: string | null): string {
  return status && Object.prototype.hasOwnProperty.call(administrativeStatusLabels, status)
    ? administrativeStatusLabels[status as AdministrativeStatusType]
    : '';
}

export function isAttendanceOnlyLeave(status?: string | null): boolean {
  return isFemaleOnlyLeave(status) || status === 'special_exemption';
}

export function isFemaleOnlyLeave(status?: string | null): boolean {
  return status === 'childbirth_leave' || status === 'maternity_leave';
}

export function isEmployeeDeceased(emp?: AdministrativeStatusRecord | null): boolean {
  return emp?.administrative_status === 'deceased' && Boolean(emp.admin_status_detachment_date);
}

/** يتحقق هل التاريخ المحدد يقع في يوم الوفاة أو بعده */
export function isDeceasedOnOrBeforeDate(
  emp?: AdministrativeStatusRecord | null,
  dateStr?: string
): boolean {
  if (!isEmployeeDeceased(emp) || !emp?.admin_status_detachment_date) return false;
  const target = dateStr || getBaghdadTodayStr();
  return target >= emp.admin_status_detachment_date;
}

/** يتحقق هل شهر التقرير (year, month 1..12) يقع بالكامل بعد شهر الوفاة (فيختفي الموظف) */
export function isDeceasedBeforeMonth(
  emp?: AdministrativeStatusRecord | null,
  year?: number,
  month?: number
): boolean {
  if (!isEmployeeDeceased(emp) || !emp?.admin_status_detachment_date || !year || !month) return false;
  const deathYm = emp.admin_status_detachment_date.slice(0, 7); // YYYY-MM
  const reportYm = `${year}-${String(month).padStart(2, '0')}`;
  return reportYm > deathYm;
}

export function formatDeceasedAnnouncement(emp?: {
  full_name?: string | null;
  gender?: string | null;
  admin_status_detachment_date?: string | null;
} | null): string {
  const isFemale = emp?.gender === 'female';
  const verb = isFemale ? 'انتقلت إلى رحمة الله تعالى الموظفة' : 'انتقل إلى رحمة الله تعالى الموظف';
  const name = emp?.full_name || '';
  const datePart = emp?.admin_status_detachment_date ? ` بتاريخ ${formatDate(emp.admin_status_detachment_date)}` : '';
  return `${verb} (${name})${datePart}`;
}

export function formatAdministrativeStatusBadge(emp?: AdministrativeStatusRecord | null): string {
  if (!emp?.administrative_status) return '';
  const label = getAdministrativeStatusLabel(emp.administrative_status);
  if (!label) return '';

  const parts: string[] = [label];
  if (emp.administrative_status === 'secondment' && emp.admin_status_entity) {
    parts.push(`إلى: ${emp.admin_status_entity}`);
  }
  if (emp.admin_status_order_number) {
    parts.push(`أمر: ${emp.admin_status_order_number}`);
  }
  if (emp.admin_status_detachment_date) {
    parts.push(`انفكاك: ${formatDate(emp.admin_status_detachment_date)}`);
  }
  return parts.join(' • ');
}

export function getDetachedBlockMessage(emp?: AdministrativeStatusRecord | null): string {
  if (!emp?.administrative_status) return '';
  const detachStr = emp.admin_status_detachment_date
    ? ` اعتباراً من تاريخ الانفكاك (${formatDate(emp.admin_status_detachment_date)})`
    : '';
  const orderStr = emp.admin_status_order_number
    ? ` بموجب الأمر المرقم (${emp.admin_status_order_number})${emp.admin_status_order_date ? ` المؤرخ (${formatDate(emp.admin_status_order_date)})` : ''}`
    : '';

  const label = getAdministrativeStatusLabel(emp.administrative_status);
  if (!label || emp.administrative_status === 'deceased') return '';
  const entity = emp.administrative_status === 'secondment' && emp.admin_status_entity
    ? ` إلى (${emp.admin_status_entity})` : '';
  const scope = isAttendanceOnlyLeave(emp.administrative_status)
    ? 'يمكن تقديم طلب مباشرة من تبويب الطلبات.' : 'يتاح طلب المباشرة فقط من تبويب الطلبات.';
  return `الحالة الإدارية (${label})${entity}${orderStr}${detachStr}. أنت معفى من البصمة. ${scope}`;
}
