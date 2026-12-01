ALTER TABLE polls ADD COLUMN IF NOT EXISTS allow_general_comment BOOLEAN NOT NULL DEFAULT true;
NOTIFY pgrst, 'reload schema';
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'polls' AND column_name = 'allow_general_comment';
