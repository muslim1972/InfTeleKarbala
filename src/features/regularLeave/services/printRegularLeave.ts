import { governorateName } from '../../../constants/governorates';
import { formatDate } from '../../../utils/formatDate';
import { printContinuityDocument } from '../../hr/utils/continuityPdf';
import { ITPC_HEADER_BASE64, ITPC_WATERMARK_BASE64 } from '../../hr/utils/continuityPrintAssets';
import { daysText } from '../policy/regularLeavePolicy';

export interface RegularLeavePrintData {
  id: string;
  governorate: string;
  employee: {
    full_name: string | null; job_number: string | null; position: string | null; department: string | null;
    dept_text: string | null; section_text: string | null; unit_text: string | null;
  };
  start_date: string;
  end_date: string;
  days: number;
  unpaid_days: number;
  reason: string | null;
  requested_at: string | null;
  shifts: string | null;
  ends_at: string | null;
  substitute: string | null;
  approved_by: string | null;
  approved_position: string | null;
  approved_at: string | null;
  cut_at: string | null;
  original_days: number | null;
  balance: number | null;
  finance_by: string | null;
  finance_at: string | null;
}

const esc = (v: unknown) => String(v ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const moment = (iso: string | null) => {
  if (!iso) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso));
  return parts.replace(',', ' ');
};

const row = (label: string, value: string, label2?: string, value2?: string) => label2
  ? `<tr><th>${label}</th><td>${value}</td><th>${label2}</th><td>${value2}</td></tr>`
  : `<tr><th>${label}</th><td colspan="3">${value}</td></tr>`;

/** استمارة إجازة اعتيادية (A4) تُحفظ في الإضبارة. كل قيمة مُهرَّبة قبل دخولها القالب. */
export function buildRegularLeaveForm(d: RegularLeavePrintData): string {
  const e = d.employee;
  const directorate = d.governorate === 'itpc_hq' ? 'مقر الشركة' : `مديرية اتصالات ومعلوماتية ${governorateName(d.governorate)}`;
  const units = [e.department || e.dept_text, e.section_text, e.unit_text]
    .map(v => v?.trim()).filter((v, i, all): v is string => Boolean(v) && all.indexOf(v) === i);
  const paid = Math.max(0, d.days - d.unpaid_days);
  const pay = d.unpaid_days === 0 ? 'براتب' : paid === 0 ? 'بدون راتب' : `${daysText(paid)} براتب، و${daysText(d.unpaid_days)} بدون راتب`;
  const period = d.shifts
    ? row('تاريخ المناوبة', esc(formatDate(d.start_date)), 'الشفت المجاز', esc(d.shifts))
    : row('من تاريخ', esc(formatDate(d.start_date)), 'إلى تاريخ (شامل)', esc(formatDate(d.end_date)));

  return `
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  .page-container { position: relative; direction: rtl; text-align: right; width: 100%; max-width: 182mm; min-height: 268mm; max-height: 274mm; margin: 0 auto;
    display: flex; flex-direction: column; overflow: hidden; background: #fff; color: #0f172a; font-family: 'Tajawal','Cairo','Segoe UI',sans-serif; page-break-inside: avoid; }
  .mark { position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%); width: 320px; opacity: .08; }
  .head { position: relative; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px; padding-bottom: 8px; border-bottom: 4px double #0f172a; }
  .head div { text-align: center; font-size: 11.5px; font-weight: 800; line-height: 1.55; }
  .head img { width: 145px; max-height: 95px; object-fit: contain; display: block; }
  .title { position: relative; text-align: center; font-size: 20px; font-weight: 900; margin: 14px 0 3px; }
  .sub { position: relative; text-align: center; font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 12px; }
  .body-paragraph { position: relative; }
  h4 { font-size: 13px; font-weight: 900; margin: 11px 0 4px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #475569; padding: 7px 9px; font-size: 13px; line-height: 1.5; vertical-align: middle; overflow-wrap: anywhere; }
  th { width: 19%; background: #eef2f7; font-weight: 800; text-align: right; }
  td { font-weight: 700; }
  .reason { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .sign { position: relative; display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: auto; padding-top: 16px; }
  .box { border: 1px solid #475569; min-height: 118px; padding: 9px; text-align: center; font-size: 12.5px; font-weight: 800; line-height: 1.8; }
  .box span { display: block; font-weight: 600; color: #334155; }
  .foot { position: relative; margin-top: 12px; padding-top: 6px; border-top: 1px solid #475569; font-size: 10.5px; font-weight: 600; color: #334155; display: flex; justify-content: space-between; gap: 10px; }
</style>
<div class="page-container" dir="rtl">
  <img class="mark" src="${ITPC_WATERMARK_BASE64}" alt="">
  <div class="head">
    <div>وزارة الاتصالات<br>الشركة العامة للاتصالات والمعلوماتية<br>${esc(directorate)}<br>القسم المالي والإداري</div>
    <img src="${ITPC_HEADER_BASE64}" alt="">
    <div>العدد: ....................<br>التاريخ: &nbsp;&nbsp;/&nbsp;&nbsp;&nbsp;/&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</div>
  </div>
  <div class="title">استمارة إجازة اعتيادية</div>
  <div class="sub">إجازة منفّذة لا تتجاوز 9 أيام — تُحفظ في الإضبارة الشخصية</div>
  <div class="body-paragraph">
    <h4>أولاً: بيانات المنتسب</h4>
    <table>
      ${row('الاسم الكامل', esc(e.full_name || '—'), 'الرقم الوظيفي', esc(e.job_number || '—'))}
      ${row('العنوان الوظيفي', esc(e.position || '—'), 'التشكيل', esc(units.join(' / ') || '—'))}
    </table>
    <h4>ثانياً: تفاصيل الإجازة</h4>
    <table>
      ${period}
      ${row('المدة المحتسبة', esc(daysText(d.days)), 'من حيث الراتب', esc(pay))}
      ${row('سبب الإجازة', `<div class="reason">${esc(d.reason || '—')}</div>`)}
      ${row('الموظف البديل', esc(d.substitute || 'لم يُحدد'), 'تاريخ تقديم الطلب', esc(moment(d.requested_at)))}
      ${d.cut_at ? row('قطع الإجازة', esc(`باشر المنتسب دوامه بتاريخ ${moment(d.cut_at)}، فقُلّصت المدة من ${daysText(d.original_days ?? d.days)} إلى ${daysText(d.days)}`)) : ''}
      ${row('الرصيد عند الطباعة', d.balance === null ? '—' : esc(daysText(d.balance)))}
    </table>
    <h4>ثالثاً: الموافقات الإلكترونية</h4>
    <table>
      ${row(d.approved_position ? 'وافق على الإجازة' : 'الاعتماد', esc([d.approved_by, d.approved_position].filter(Boolean).join(' — ') || '—'), d.approved_position ? 'وقت الموافقة' : 'وقت الاعتماد', esc(moment(d.approved_at)))}
      ${row('دقّقها للإضبارة', esc(d.finance_by || '—'), 'وقت التدقيق', esc(moment(d.finance_at)))}
    </table>
  </div>
  <div class="sign">
    <div class="box">توقيع صاحب الإجازة<span>${esc(e.full_name || '')}</span></div>
    <div class="box">مدير القسم المالي والإداري<span>الاسم والتوقيع والختم</span></div>
  </div>
  <div class="foot"><span>رقم الطلب الإلكتروني: ${esc(d.id.slice(0, 8).toUpperCase())}</span><span>صدرت من النظام الإلكتروني بعد انتهاء الإجازة</span></div>
</div>`;
}

export const printRegularLeaveForm = (data: RegularLeavePrintData, confirmReceipt: boolean): Promise<boolean> =>
  printContinuityDocument(buildRegularLeaveForm(data), confirmReceipt, 'استمارة إجازة');
