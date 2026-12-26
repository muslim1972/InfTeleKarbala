-- بيانات وهمية للحزمة المعزولة فقط
update auth.users set email='d285-1@inftele.com', encrypted_password=extensions.crypt('D286test@1a',extensions.gen_salt('bf',6)) where id='d2850000-0000-4000-8000-000000000001';
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values ('voice-messages','voice-messages',false,15728640,'{audio/webm,audio/ogg,audio/mpeg,audio/mp4,audio/wav,audio/aac,audio/x-m4a,video/webm}'),('image-message','image-message',false,10485760,'{image/jpeg,image/png,image/webp,image/gif}') on conflict do nothing;
insert into public.governorate_cards(id,name,is_active) values ('karbala','كربلاء المقدسة',true) on conflict do nothing;
delete from attendance_private.face_attempts; delete from auth.mfa_factors; delete from public.messages;
select attendance_private.set_face_password('karbala','Test-Pass-9',true); select attendance_private.set_face_password('babil','Test-Pass-9',true);
delete from public.system_notifications; delete from attendance_private.face_requests; delete from public.mfa_trusted_sessions;
-- 2 مطور و3 مشرف عام، ولكل منهما عامل تحقق بسر معلوم لهذا الاختبار وحده
update auth.users set email='d285-'||right(id::text,1)||'@inftele.com', encrypted_password=extensions.crypt('D286test@1a',extensions.gen_salt('bf',6)) where right(id::text,1) in ('2','3');
update public.profiles set role='admin', governorate='karbala', admin_role=case right(id::text,1) when '2' then 'developer' else 'general' end where right(id::text,1) in ('2','3');
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at,secret) select gen_random_uuid(),id,'t','totp','verified',now(),now(),'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' from auth.users where right(id::text,1) in ('2','3');
delete from public.password_assessments where right(user_id::text,1) in ('2','3');
delete from public.password_assessments where user_id='d2850000-0000-4000-8000-000000000001';
delete from public.api_rate_limits;

set session_replication_role=replica; update public.profiles set face_descriptor=null, primary_device_id=null; reset session_replication_role;
