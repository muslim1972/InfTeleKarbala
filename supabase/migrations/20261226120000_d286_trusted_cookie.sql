-- D286: رمز التجديد يبقى على الخادم مشفراً بمفتاح لا يكتمل إلا بقيمة الكوكي وسر الخادم معاً.
-- الكوكي نفسه مرجع قصير ثابت لا يتغير طوال 48 ساعة. الجدول محجوب عن anon وauthenticated كما كان.
ALTER TABLE public.mfa_trusted_sessions ADD COLUMN IF NOT EXISTS sealed text;
COMMENT ON COLUMN public.mfa_trusted_sessions.sealed IS 'D286 AES-GCM refresh token; the key needs the browser cookie and the server secret';
NOTIFY pgrst, 'reload schema';
