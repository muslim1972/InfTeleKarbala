export const administrativeStatusLabels = {
  secondment: 'منسب',
  five_year_leave: 'مجاز 5 سنوات',
  caregiver_leave: 'إجازة معيل',
  childbirth_leave: 'إجازة وضع',
  maternity_leave: 'إجازة أمومة',
} as const;

export type AdministrativeStatusType = keyof typeof administrativeStatusLabels;

export interface AdministrativeStatusRecord {
  administrative_status?: AdministrativeStatusType | string | null;
  admin_status_entity?: string | null;
  admin_status_order_number?: string | null;
  admin_status_order_date?: string | null;
  admin_status_detachment_date?: string | null;
}

export function getBaghdadTodayStr(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Baghdad',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * يتحقق مما إذا كان الموظف منفكاً حالياً (أو بتاريخ معين) بسبب:
 * تنسيب أو إجازة إدارية، اعتباراً من تاريخ الانفكاك فصاعداً.
 */
export function isEmployeeDetached(
  emp?: AdministrativeStatusRecord | null,
  dateStr?: string
): boolean {
  if (!getAdministrativeStatusLabel(emp?.administrative_status) || !emp) return false;
  const targetDate = dateStr || getBaghdadTodayStr();
  if (!emp.admin_status_detachment_date) return !isAttendanceOnlyLeave(emp.administrative_status);
  return targetDate >= emp.admin_status_detachment_date;
}

export function getAdministrativeStatusLabel(status?: string | null): string {
  return status && Object.prototype.hasOwnProperty.call(administrativeStatusLabels, status)
    ? administrativeStatusLabels[status as AdministrativeStatusType]
    : '';
}

export function isAttendanceOnlyLeave(status?: string | null): boolean {
  return status === 'childbirth_leave' || status === 'maternity_leave';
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
    parts.push(`انفكاك: ${emp.admin_status_detachment_date}`);
  }
  return parts.join(' • ');
}

export function getDetachedBlockMessage(emp?: AdministrativeStatusRecord | null): string {
  if (!emp?.administrative_status) return '';
  const detachStr = emp.admin_status_detachment_date
    ? ` اعتباراً من تاريخ الانفكاك (${emp.admin_status_detachment_date})`
    : '';
  const orderStr = emp.admin_status_order_number
    ? ` بموجب الأمر المرقم (${emp.admin_status_order_number})${emp.admin_status_order_date ? ` المؤرخ (${emp.admin_status_order_date})` : ''}`
    : '';

  if (emp.administrative_status === 'secondment') {
    const entity = emp.admin_status_entity ? ` إلى (${emp.admin_status_entity})` : '';
    return `عذراً، هذا الحساب منسب ويعمل حالياً في دائرة أخرى${entity}${orderStr}${detachStr}، ولا يُطالب بالبصمة ولا يمكنه تقديم أي طلب.`;
  }
  if (emp.administrative_status === 'five_year_leave') {
    return `عذراً، هذا الحساب في إجازة (5 سنوات)${orderStr}${detachStr}، ولا يُطالب بالبصمة ولا يمكنه تقديم أي طلب.`;
  }
  if (isAttendanceOnlyLeave(emp.administrative_status)) {
    return `الحساب في ${getAdministrativeStatusLabel(emp.administrative_status)}${orderStr}${detachStr}، ولا يُطالب بالبصمة.`;
  }
  if (emp.administrative_status === 'caregiver_leave') {
    return `عذراً، هذا الحساب في إجازة معيل${orderStr}${detachStr}، ولا يُطالب بالبصمة ولا يمكنه تقديم أي طلب.`;
  }
  return '';
}
