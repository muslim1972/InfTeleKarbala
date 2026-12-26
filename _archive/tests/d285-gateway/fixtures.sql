-- ثلاثة موظفين وهميين. لا صف حقيقي في هذه القاعدة
begin; set local session_replication_role=replica;
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at,raw_app_meta_data,raw_user_meta_data,confirmation_token,recovery_token,email_change,email_change_token_new)
 select '00000000-0000-0000-0000-000000000000',('d2850000-0000-4000-8000-00000000000'||n)::uuid,'authenticated','authenticated','d285-'||n||'@test.invalid',extensions.crypt((select p from d285.tp),extensions.gen_salt('bf',6)),now(),now(),now(),'{"provider":"email","providers":["email"]}','{}','','','','' from generate_series(1,3) n;
insert into auth.identities(id,provider_id,user_id,identity_data,provider,created_at,updated_at)
 select gen_random_uuid(),u.id::text,u.id,jsonb_build_object('sub',u.id::text,'email',u.email),'email',now(),now() from auth.users u;
insert into public.profiles(id,job_number,governorate,full_name,role) select ('d2850000-0000-4000-8000-00000000000'||n)::uuid,'d285-'||n,'karbala','اختبار '||n,'user' from generate_series(1,3) n;
insert into public.conversations(id,participants,is_group) values ('d2850000-0000-4000-a000-000000000001','["d2850000-0000-4000-8000-000000000001","d2850000-0000-4000-8000-000000000002"]',false);
insert into storage.buckets(id,name,public,file_size_limit) values ('chat-files','chat-files',false,52428800),('avatar-images','avatar-images',false,5242880),('attendance-snapshots','attendance-snapshots',false,5242880);
insert into public.password_assessments select ('d2850000-0000-4000-8000-00000000000'||n)::uuid,true from generate_series(1,3) n on conflict do nothing;
insert into auth.sessions(id,user_id,created_at,updated_at,aal) select ('d2850000-0000-4000-9000-00000000000'||n)::uuid,('d2850000-0000-4000-8000-00000000000'||n)::uuid,now()-interval '1 hour',now(),'aal2' from generate_series(1,3) n;
commit; drop schema d285 cascade;
