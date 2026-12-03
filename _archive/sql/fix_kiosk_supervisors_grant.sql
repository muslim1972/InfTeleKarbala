GRANT EXECUTE ON FUNCTION public.kiosk_get_authorized_supervisors(text) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
SELECT proname, proacl FROM pg_proc WHERE proname = 'kiosk_get_authorized_supervisors';
