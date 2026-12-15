-- Optional RPC-only write mode. Requires migration of ALL direct writes first.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$
DECLARE t regclass; cols text;
BEGIN
 FOREACH t IN ARRAY ARRAY['public.profiles'::regclass,'public.leave_requests'::regclass] LOOP
  SELECT string_agg(quote_ident(attname),',') INTO STRICT cols FROM pg_attribute
   WHERE attrelid=t AND attnum>0 AND NOT attisdropped;
  EXECUTE format('REVOKE INSERT, UPDATE ON %s FROM PUBLIC,anon,authenticated',t);
  EXECUTE format('REVOKE INSERT (%1$s), UPDATE (%1$s) ON %2$s FROM PUBLIC,anon,authenticated',cols,t);
  IF has_any_column_privilege('authenticated',t,'INSERT,UPDATE') OR
     has_any_column_privilege('anon',t,'SELECT,INSERT,UPDATE') THEN
   RAISE EXCEPTION 'Inherited or residual grant on %',t;
  END IF;
 END LOOP;
END $$;
COMMIT;
