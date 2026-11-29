import xlsx from 'xlsx';
import path from 'path';

const folder = 'C:/Users/SAM-Tech/.gemini/antigravity/brain/35f66daf-2184-44f6-b058-3ed59e4fa777/.user_uploaded';
const files = [
    "media_1795976762920_a37ace53.xlsx",
    "media_1795976762923_0ffd1893.xlsx",
    "media_1795976762923_b108c6ac.xlsx",
    "media_1795976762924_99892d87.xlsx",
    "media_1795976762925_eb6864a6.xlsx"
];

files.forEach((fname, idx) => {
    const fpath = path.join(folder, fname);
    const wb = xlsx.readFile(fpath);
    const sheetName = wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];
    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1 });
    console.log(`\n=== File ${idx+1}: ${fname} | Sheet: ${sheetName} | Total rows: ${rows.length} ===`);
    console.log("Header (first 10 cols):", rows[0]?.slice(0, 10));
    console.log("Column names:", rows[0]);
    // find Ali Abbas (102484102) and Bashir (103130837) and Muslim (103130486)
    for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        const job = String(row[2] || '').trim();
        if (job === '103130486' || job === '102484102' || job === '103130837') {
            console.log(`Row ${r}: Name: ${row[1]}, Job: ${job}, TotalPoints: ${row[15]}, Net: ${row[25]}`);
        }
    }
});
