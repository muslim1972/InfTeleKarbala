/**
 * نفاذ الطلب عند صمت المدير (FE-LEV-04) — دوال نقية بلا شبكة.
 * الخادم (lvx_counts) هو المرجع؛ وهذه للتقارير والعرض.
 */
export interface ExecutableRequest {
  status: string;
  starts_at?: string | null;
  modification_type?: string | null;
  /** محتسب في التقرير وما زال بانتظار قرار المدير */
  awaiting?: boolean;
}

/** أعمدة يحتاجها كل استعلام يستعمل هذه الطبقة */
export const EXECUTION_FIELDS = 'starts_at, modification_type';

/** حلّ موعده ولم يُرفض ولم يُسحب */
export const isInForce = (r: ExecutableRequest, now = Date.now()): boolean =>
  r.status === 'pending' && r.modification_type !== 'canceled' && Boolean(r.starts_at) && Date.parse(r.starts_at!) <= now;

/** شرط PostgREST: المعتمد، والمعلق الذي حلّ موعده */
export const countedFilter = (now = new Date()): string =>
  `status.eq.approved,and(status.eq.pending,starts_at.lte."${now.toISOString()}",or(modification_type.is.null,modification_type.neq.canceled))`;

/** النافذ يعامله المحرك معاملة المعتمد، ويبقى موسوماً ليظهر «بانتظار الموافقة». غيره يعود كما هو. */
export const markInForce = <T extends ExecutableRequest>(rows: readonly T[]): T[] =>
  rows.map(r => (isInForce(r) ? { ...r, status: 'approved', awaiting: true } : r));

export const AWAITING = 'بانتظار الموافقة';
export const withAwaiting = (label: string, awaiting?: boolean): string => (awaiting ? `${label} ${AWAITING}` : label);
/** زمنية: مدتها وفترتها، وحالتها إن لم تُعتمد بعد */
export const timeOffLabel = (detail: string, awaiting?: boolean): string =>
  awaiting ? `زمنية ${AWAITING} (${detail})` : `إجازة زمنية (${detail})`;

/** وصل المدير طلبٌ له بديل: وافق البديل، أو انقضت مهلة 5 دقائق */
export const passedSubstitute = (r: { substitute_id?: string | null; substitute_status?: string | null }): boolean =>
  !r.substitute_id || r.substitute_status === 'approved' || r.substitute_status === 'silent';

/** حالة طلب الموظف نفسه بعبارة واحدة */
export function requestStage(r: ExecutableRequest & { substitute_status?: string | null }, now = Date.now()): string {
  if (r.status === 'approved') return 'معتمدة';
  if (isInForce(r, now)) return 'حلّ موعدها، بانتظار الموافقة';
  return r.substitute_status === 'pending' ? 'بانتظار البديل (5 دقائق)' : 'بانتظار مدير القسم أو بديله';
}
