SELECT schemaname, tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE qual ILIKE '%kiosk%' OR with_check ILIKE '%kiosk%' OR policyname ILIKE '%kiosk%';
