-- D219: Restore anon EXECUTE on PostgREST pgrst.db_pre_request hook (public.password_request_guard)
-- Root cause: D216 catalog allowlist revoked anon EXECUTE on public.password_request_guard(),
-- causing PostgREST HTTP pre-request hook to fail with 42501 on all unauthenticated (anon) REST calls
-- (including get_login_profile during fresh sign-in), while existing authenticated JWT sessions continued working.
-- Security property: password_request_guard() immediately returns void on line 1 when role != 'authenticated',
-- exposing zero data and performing zero mutations for anon.

BEGIN;

REVOKE ALL ON FUNCTION public.password_request_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.password_request_guard() TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';

COMMIT;
