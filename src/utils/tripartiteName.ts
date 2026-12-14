export const getTripartiteName = (fullName: string | undefined | null, mode: "compound" | "words" = "compound"): string => {
    if (!fullName) return '';
    const words = fullName.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '';

    const nameTokens: string[] = [];
    for (let i = 0; i < words.length; i++) {
        const current = words[i];
        // إذا كانت الكلمة هي "عبد" أو "أمة" وهناك كلمة تليها، تُدمجان كمقطع اسمي واحد مع الحفاظ على الفراغ الأصلي
        if (mode === "compound" && /^(عبد|أمة|امه)$/i.test(current) && i + 1 < words.length) {
            nameTokens.push(`${current} ${words[i + 1]}`);
            i++; // تخطي الكلمة التالية لأنها مضافة لمقطع عبد
        } else {
            nameTokens.push(current);
        }

        // التوقف عند اكتمال ثلاثة مقاطع اسمية (الاسم + اسم الأب + اسم الجد)
        if (nameTokens.length === 3) {
            break;
        }
    }

    return nameTokens.join(' ');
};
