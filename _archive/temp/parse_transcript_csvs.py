# -*- coding: utf-8 -*-
import json
import re

transcript_path = r"C:\Users\SAM-Tech\.gemini\antigravity\brain\35f66daf-2184-44f6-b058-3ed59e4fa777\.system_generated\logs\transcript_full.jsonl"

last_user_content = None
with open(transcript_path, 'r', encoding='utf-8') as f:
    for line in f:
        try:
            entry = json.loads(line)
            if entry.get('source') == 'USER_EXPLICIT':
                content = entry.get('content') or ''
                if 'مجموع النقاط' in content:
                    last_user_content = content
        except Exception:
            pass

if not last_user_content:
    print("Could not find user message with 'مجموع النقاط'")
else:
    print(f"Found user message, length: {len(last_user_content)}")
    header_pattern = r'ت,اسم الموظف,الرقم الوظيفي,التشكيل'
    parts = re.split(header_pattern, last_user_content)
    print(f"Number of CSV parts found: {len(parts) - 1}")
    
    # Save each CSV part
    for i, part in enumerate(parts[1:], 1):
        csv_text = 'ت,اسم الموظف,الرقم الوظيفي,التشكيل' + part
        out_file = rf"d:\InfTeleKarbala\_archive\temp\incentives_month_{i+5}.csv"
        with open(out_file, 'w', encoding='utf-8') as out_f:
            out_f.write(csv_text.strip())
        lines = [l for l in csv_text.strip().split('\n') if l.strip()]
        print(f"Saved month {i+5} ({len(lines)} lines) to {out_file}")
