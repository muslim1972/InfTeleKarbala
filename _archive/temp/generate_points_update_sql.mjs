import xlsx from 'xlsx';
import path from 'path';
import fs from 'fs';

const folder = 'C:/Users/SAM-Tech/.gemini/antigravity/brain/35f66daf-2184-44f6-b058-3ed59e4fa777/.user_uploaded';

const monthFileMap = {
    6: "media_1795976762924_99892d87.xlsx",  // حزيران
    7: "media_1795976762923_0ffd1893.xlsx",  // تموز
    8: "media_1795976762923_b108c6ac.xlsx",  // آب
    9: "media_1795976762925_eb6864a6.xlsx",  // أيلول
    10: "media_1795976762920_a37ace53.xlsx"  // تشرين 1
};

const sqlStatements = [
    "-- إضافة عمود مجموع النقاط إلى جدول الحوافز المعتمدة للصرف",
    "ALTER TABLE public.official_incentive_payouts ADD COLUMN IF NOT EXISTS total_points NUMERIC(10, 2);"
];

let totalUpdates = 0;

for (const [monthStr, fname] of Object.entries(monthFileMap)) {
    const month = parseInt(monthStr);
    const fpath = path.join(folder, fname);
    const wb = xlsx.readFile(fpath);
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1 });
    
    console.log(`Processing Month ${month} from ${fname} (${rows.length} rows)...`);
    
    let countMonth = 0;
    for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || row.length === 0) continue;
        
        const rawJob = row[2];
        if (!rawJob || String(row[0]).trim() === 'الإجمالي') continue;
        
        const job = String(rawJob).trim().replace(/[^0-9]/g, '');
        if (!job) continue;
        
        const rawPoints = row[15];
        const points = parseFloat(rawPoints);
        if (isNaN(points)) {
            console.warn(`Warning: NaN points for job ${job} at row ${r}: ${rawPoints}`);
            continue;
        }
        
        sqlStatements.push(`UPDATE public.official_incentive_payouts SET total_points = ${points.toFixed(2)} WHERE job_number = '${job}' AND year = 2026 AND month = ${month};`);
        countMonth++;
    }
    console.log(`Month ${month}: generated ${countMonth} UPDATE statements.`);
    totalUpdates += countMonth;
}

const outSqlPath = 'd:/InfTeleKarbala/_archive/temp/update_incentive_points.sql';
fs.writeFileSync(outSqlPath, sqlStatements.join('\n'), 'utf8');
console.log(`\nDone! Total updates generated: ${totalUpdates}. Saved to ${outSqlPath}`);
