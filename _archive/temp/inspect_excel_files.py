# -*- coding: utf-8 -*-
import openpyxl
import os

folder = r"C:\Users\SAM-Tech\.gemini\antigravity\brain\35f66daf-2184-44f6-b058-3ed59e4fa777\.user_uploaded"
files = [
    "media_1795976762920_a37ace53.xlsx",
    "media_1795976762923_0ffd1893.xlsx",
    "media_1795976762923_b108c6ac.xlsx",
    "media_1795976762924_99892d87.xlsx",
    "media_1795976762925_eb6864a6.xlsx"
]

for idx, fname in enumerate(files):
    fpath = os.path.join(folder, fname)
    wb = openpyxl.load_workbook(fpath, data_only=True)
    sheet = wb.active
    print(f"\n=== File {idx+1}: {fname} | Sheet: {sheet.title} ===")
    headers = [sheet.cell(1, c).value for c in range(1, 25)]
    print("Headers:", [h for h in headers if h])
    
    # check first 3 rows
    for r in range(2, 5):
        row_vals = [sheet.cell(r, c).value for c in range(1, 20)]
        print(f"Row {r}:", row_vals[:5], "مجموع النقاط:", sheet.cell(r, 16).value, "الصافي:", sheet.cell(r, 26).value)
