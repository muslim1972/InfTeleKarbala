-- جدول الحوافز المصروفة / المعتمدة رسمياً (مبالغ شهرية رقمية)
CREATE TABLE IF NOT EXISTS public.official_incentive_payouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    job_number TEXT NOT NULL,
    employee_name TEXT NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    month_label TEXT NOT NULL,
    amount NUMERIC(12, 3) NOT NULL DEFAULT 0,
    governorate TEXT NOT NULL DEFAULT 'karbala',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (job_number, year, month)
);

CREATE INDEX IF NOT EXISTS idx_official_incentive_payouts_user ON public.official_incentive_payouts(user_id, year, month);
CREATE INDEX IF NOT EXISTS idx_official_incentive_payouts_job ON public.official_incentive_payouts(job_number, year);

ALTER TABLE public.official_incentive_payouts ENABLE ROW LEVEL SECURITY;

-- سياسة قراءة محصّنة 100%: يرى الموظف صفوفه فقط، ويرى المشرف المالي/المطور صفوف محافظته فقط
DROP POLICY IF EXISTS "official_incentive_payouts_select" ON public.official_incentive_payouts;
CREATE POLICY "official_incentive_payouts_select"
ON public.official_incentive_payouts
FOR SELECT
TO authenticated
USING (
    user_id = auth.uid()
    OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND (
              p.admin_role IN ('developer', 'general')
              OR (p.admin_role IN ('finance', 'hr', 'it_supervisor') AND p.governorate = official_incentive_payouts.governorate)
          )
    )
);

-- منع الإدراج والتعديل والحذف من المستخدمين العاديين (محصور بـ service_role والإدارة المخولة)
DROP POLICY IF EXISTS "official_incentive_payouts_admin_write" ON public.official_incentive_payouts;
CREATE POLICY "official_incentive_payouts_admin_write"
ON public.official_incentive_payouts
FOR ALL
TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.admin_role IN ('developer', 'general', 'finance')
          AND p.governorate = official_incentive_payouts.governorate
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.admin_role IN ('developer', 'general', 'finance')
          AND p.governorate = official_incentive_payouts.governorate
    )
);

GRANT SELECT ON public.official_incentive_payouts TO authenticated;
REVOKE ALL ON public.official_incentive_payouts FROM anon;
