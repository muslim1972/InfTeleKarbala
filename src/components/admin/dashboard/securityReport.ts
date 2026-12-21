import { formatDateTime } from '../../../utils/formatDate';
export type SecurityRow = { name: string | null; job: string | null };

// Render Arabic with the browser's text shaping and keep employee data on-device.
export async function securityReport(title: string, scope: string, rows: SecurityRow[], note: string) {
  const [{ jsPDF }] = await Promise.all([import('jspdf'), document.fonts.ready]);
  const pdf = new jsPDF({ format: 'a4', compress: true });
  const canvas = document.createElement('canvas');
  canvas.width = 1240;
  canvas.height = 1754;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const date = formatDateTime(new Date(), true);
  for (let page = 0; page < pages; page++) {
    if (page) pdf.addPage();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 1240, 1754);
    ctx.textAlign = 'right';
    ctx.direction = 'rtl';
    ctx.fillStyle = '#144339';
    ctx.font = 'bold 36px sans-serif';
    ctx.fillText(title, 1160, 86);
    ctx.font = '26px sans-serif';
    ctx.fillText(scope + '  •  العدد ' + rows.length + '  •  ' + date, 1160, 140);
    ctx.fillText(note, 1160, 188);
    function line(i: number, n: string, name: string, job: string) {
      const y = 222 + i * 54;
      ctx!.fillStyle = i === 0 ? '#144339' : i % 2 ? '#eef6f4' : '#ffffff';
      ctx!.fillRect(80, y, 1080, 54);
      ctx!.fillStyle = i ? '#172b39' : '#ffffff';
      ctx!.fillText(n, 1138, y + 36, 80);
      ctx!.fillText(name, 1030, y + 36, 630);
      ctx!.fillText(job, 370, y + 36, 270);
    }
    line(0, 'ت', 'اسم الموظف', 'الرقم الوظيفي');
    rows.slice(page * 25, page * 25 + 25).forEach((row, i) =>
      line(i + 1, String(page * 25 + i + 1), row.name || '—', String(row.job ?? '—')));
    ctx.fillText('للاستخدام الإداري فقط', 1160, 1694);
    ctx.fillText('صفحة ' + (page + 1) + ' من ' + pages, 280, 1694);
    pdf.addImage(canvas.toDataURL('image/jpeg', .93), 'JPEG', 0, 0, 210, 297);
  }
  return new File([pdf.output('blob')], title + '.pdf', { type: 'application/pdf' });
}
