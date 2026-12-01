DELETE FROM polls WHERE id = '6520a964-2cf1-4f58-9243-78fcdcabfac4';
SELECT id, title, is_active, is_deleted FROM polls ORDER BY created_at DESC;
