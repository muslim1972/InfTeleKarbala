-- جدول اللجان الشهرية المعتمدة لاحتساب الحوافز (حد أقصى 3 لجان لكل موظف شهرياً)
CREATE TABLE IF NOT EXISTS public.monthly_incentive_committees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
    job_number TEXT NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    committee_order INTEGER NOT NULL CHECK (committee_order BETWEEN 1 AND 3),
    committee_name TEXT NOT NULL,
    order_number TEXT DEFAULT '',
    order_date TEXT DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (job_number, year, month, committee_order)
);

CREATE INDEX IF NOT EXISTS idx_monthly_committees_user ON public.monthly_incentive_committees(user_id, year, month, committee_order);
CREATE INDEX IF NOT EXISTS idx_monthly_committees_job ON public.monthly_incentive_committees(job_number, year, month);

ALTER TABLE public.monthly_incentive_committees ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "monthly_committees_select" ON public.monthly_incentive_committees;
CREATE POLICY "monthly_committees_select"
ON public.monthly_incentive_committees
FOR SELECT
TO authenticated
USING (
    user_id = auth.uid()
    OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.admin_role IN ('developer', 'general', 'hr', 'finance', 'it_supervisor')
    )
);

DROP POLICY IF EXISTS "monthly_committees_admin_write" ON public.monthly_incentive_committees;
CREATE POLICY "monthly_committees_admin_write"
ON public.monthly_incentive_committees
FOR ALL
TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.admin_role IN ('developer', 'general', 'hr', 'finance')
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.admin_role IN ('developer', 'general', 'hr', 'finance')
    )
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.monthly_incentive_committees TO authenticated;
REVOKE ALL ON public.monthly_incentive_committees FROM anon;
