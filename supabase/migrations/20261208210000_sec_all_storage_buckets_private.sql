-- المرحلة C: تحويل جميع حاويات التخزين العشر إلى خاصة (public = false) لإغلاق SEC-03 نهائياً
BEGIN;

UPDATE storage.buckets
SET public = false
WHERE public = true;

COMMIT;
