-- D275 (BE-CORE-04): المحادثات والمكالمات والإشعار الفوري. الخادم وحده يحدد المرسل والمستلم والنص.
begin;

-- ═══ 1) المحادثات ═══
alter table public.conversations add column if not exists kind text;
create index if not exists idx_messages_sender_created on public.messages (sender_id, created_at desc);

create or replace function public.chat_is_staff(p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists(select from public.profiles where id = p_user and role in ('admin','user') and is_retired is not true)
$$;

create or replace function public.chat_is_member(p_conversation uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists(select from public.conversations where id = p_conversation and participants @> to_jsonb(auth.uid()::text))
$$;

-- من يحق له فتح هذه المحادثة بهؤلاء الأعضاء؟
create or replace function public.chat_can_create(p_members jsonb, p_group boolean, p_name text) returns boolean
language plpgsql stable security definer set search_path = pg_catalog as $$
declare me public.profiles; ids uuid[]; n int;
begin
  select * into me from public.profiles where id = auth.uid();
  if me.id is null or not public.chat_is_staff(me.id) or jsonb_typeof(p_members) is distinct from 'array' then return false; end if;
  n := jsonb_array_length(p_members);
  if n < 2 or n > 200 or not p_members @> to_jsonb(me.id::text) then return false; end if;
  if exists(select from jsonb_array_elements(p_members) e
            where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then return false; end if;
  select array_agg(distinct x::uuid) into ids from jsonb_array_elements_text(p_members) x;
  if cardinality(ids) <> n then return false; end if;
  if coalesce(p_group, false) then
    -- اسم مجموعة المشرفين محجوز: ينشئها الخادم حصراً
    if length(btrim(coalesce(p_name, ''))) not between 1 and 100
       or regexp_replace(replace(p_name, 'ـ', ''), '[^ء-ي]', '', 'g') in ('مجموعةالمشرفين','المشرفين','المشرفون') then return false; end if;
  elsif n <> 2 or p_name is not null then return false;
  end if;
  return (select count(*) from public.profiles p where p.id = any(ids) and p.role in ('admin','user') and p.is_retired is not true
            and (p.governorate = me.governorate or me.admin_role in ('developer','general'))) = n;
end $$;

-- تعمل بصلاحية المُدرِج: كتابة المتصفح تُضبط، ودوال الخادم لا تتأثر
create or replace function public.chat_guard_conversation() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if current_user in ('authenticated','anon') then
    new.last_message_at := now(); new.updated_at := now();
  end if;
  return new;
end $$;

create or replace function public.chat_guard_message() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare me text := auth.uid()::text; f text;
begin
  if current_user not in ('authenticated','anon') then return new; end if;
  if tg_op = 'UPDATE' then
    -- الوحيد المسموح: تكرار تنبيه عاجل من مرسله
    if old.text is distinct from '🚨 تنبيه عاجل 🚨' then raise exception 'لا يمكن تعديل الرسالة' using errcode = '42501'; end if;
    new.buzz_count := coalesce(old.buzz_count, 1) + 1; new.created_at := now();
    return new;
  end if;
  if length(btrim(new.text)) = 0 or length(new.text) > 4000 then raise exception 'نص الرسالة فارغ أو طويل' using errcode = '22023'; end if;
  if num_nonnulls(new.audio_url, new.image_url, new.file_url) > 1 then raise exception 'مرفق واحد لكل رسالة' using errcode = '22023'; end if;
  -- المرفق من مجلد المرسل نفسه في مخزن التطبيق حصراً: لا رابط خارجي، ولا ملف زميل
  f := coalesce(new.audio_url, new.image_url, new.file_url);
  if f is not null and (f !~ ('^https?://(khr-itpc\.egov\.iq|10\.56\.3\.3)/storage/v1/object/public/'
       || case when new.audio_url is not null then 'voice-messages' when new.image_url is not null then 'image-message' else 'chat-files' end
       || '/' || me || '/[^/?#\\]{1,200}$') or f ~* '%2f|%5c|\.\.') then
    raise exception 'مرفق غير صالح' using errcode = '22023';
  end if;
  if length(new.file_name) > 255 or new.file_size < 0 then raise exception 'مرفق غير صالح' using errcode = '22023'; end if;
  if (select count(*) from (select from public.messages where sender_id = auth.uid() and created_at > now() - interval '1 minute' limit 40) x) >= 40 then
    raise exception 'رسائل كثيرة خلال دقيقة، انتظر قليلاً' using errcode = '54000';
  end if;
  new.created_at := now(); new.is_read := false; new.read_by := '{}'; new.deleted_by := '{}'; new.reactions := '{}'; new.buzz_count := 1;
  return new;
end $$;

-- آخر رسالة وإحياء المحادثة: من الخادم، لا من المتصفح
create or replace function public.chat_touch_conversation() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.conversations set last_message = left(new.text, 200), last_message_at = now(), updated_at = now(), deleted_by = '{}'
  where id = new.conversation_id;
  return null;
end $$;

drop trigger if exists chat_guard on public.conversations;
create trigger chat_guard before insert on public.conversations for each row execute function public.chat_guard_conversation();
drop trigger if exists chat_guard on public.messages;
create trigger chat_guard before insert or update on public.messages for each row execute function public.chat_guard_message();
drop trigger if exists chat_touch on public.messages;
create trigger chat_touch after insert or update of buzz_count on public.messages for each row execute function public.chat_touch_conversation();

drop policy if exists "Auth users can insert conversations" on public.conversations;
drop policy if exists "Users can update conversations they are part of" on public.conversations;
drop policy if exists "Users can view conversations they are part of" on public.conversations;
drop policy if exists chat_create on public.conversations;
create policy chat_create on public.conversations for insert to authenticated
  with check (public.chat_can_create(participants, is_group, name));
revoke all on public.conversations from public, anon, authenticated;
grant select, insert (id, is_group, name, participants, updated_at, last_message_at) on public.conversations to authenticated;

drop policy if exists "Users can insert messages in their conversations" on public.messages;
drop policy if exists "Users can view messages in their conversations" on public.messages;
drop policy if exists "Users can update their own buzz messages" on public.messages;
drop policy if exists "Users can delete their own messages" on public.messages;
drop policy if exists chat_send on public.messages;
drop policy if exists chat_rebuzz on public.messages;
drop policy if exists chat_delete_own on public.messages;
create policy chat_send on public.messages for insert to authenticated
  with check (sender_id = auth.uid() and public.chat_is_staff(auth.uid()) and public.chat_is_member(conversation_id));
create policy chat_rebuzz on public.messages for update to authenticated
  using (sender_id = auth.uid() and public.chat_is_member(conversation_id)) with check (sender_id = auth.uid());
create policy chat_delete_own on public.messages for delete to authenticated using (sender_id = auth.uid());
revoke all on public.messages from public, anon, authenticated;
grant select, delete, update (buzz_count, created_at),
  insert (id, conversation_id, sender_id, text, audio_url, image_url, file_url, file_name, file_size, buzz_count, mentions)
  on public.messages to authenticated;

create or replace function public.mark_chat_read(p_conversation_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not public.chat_is_member(p_conversation_id) then raise exception 'غير مصرح' using errcode = '42501'; end if;
  update public.messages set read_by = array_append(coalesce(read_by, '{}'), auth.uid()), is_read = true
  where conversation_id = p_conversation_id and sender_id <> auth.uid() and not (auth.uid() = any(coalesce(read_by, '{}')));
end $$;

create or replace function public.rpc_toggle_message_reaction(p_message_id uuid, p_emoji text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare me text := auth.uid()::text; m public.messages;
begin
  select * into m from public.messages where id = p_message_id for update;
  if m.id is null or not public.chat_is_member(m.conversation_id) then raise exception 'غير مصرح' using errcode = '42501'; end if;
  if length(coalesce(p_emoji, '')) not between 1 and 16 or p_emoji ~ '[<>&"[:alnum:]]' then raise exception 'تفاعل غير صالح' using errcode = '22023'; end if;
  update public.messages set reactions = case when m.reactions ->> me = p_emoji then coalesce(m.reactions, '{}') - me
    else coalesce(m.reactions, '{}') || jsonb_build_object(me, p_emoji) end where id = m.id;
end $$;

-- كانت تبحث عن المجموعة باسمها: من ينشئ مجموعة بالاسم نفسه يدخل إليه المشرفون
create or replace function public.get_or_create_supervisors_chat() returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare g uuid; me text := auth.uid()::text;
begin
  if not public.is_privileged_user() then raise exception 'غير مصرح: هذه المجموعة مخصصة للمشرفين فقط.' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('supervisors_chat'));
  select id into g from public.conversations where kind = 'supervisors' limit 1;
  if g is null then
    insert into public.conversations (name, is_group, participants, kind) values ('مجموعة المشرفين', true, jsonb_build_array(me), 'supervisors') returning id into g;
  else
    update public.conversations set participants = participants || to_jsonb(me) where id = g and not participants @> to_jsonb(me);
  end if;
  return jsonb_build_object('id', g);
end $$;

-- ═══ 2) المكالمات ═══
create index if not exists idx_hr_audio_calls_sender on public.hr_audio_calls (sender_id, created_at desc);
drop policy if exists "Users can insert audio calls" on public.hr_audio_calls;
drop policy if exists "Users can update their audio calls" on public.hr_audio_calls;
revoke all on public.hr_audio_calls from public, anon, authenticated;
grant select on public.hr_audio_calls to authenticated;
-- جداول النظام القديم: فارغة ولا يستعملها التطبيق
revoke all on public.calls, public.call_candidates from public, anon, authenticated;
drop policy if exists "Authenticated users can view calls" on public.calls;
revoke all on public.meeting_participants, public.meetings from anon;

-- الطرف الآخر يُستخرج من المحادثة الثنائية، ولا يرسله المتصفح
create or replace function public.call_start(p_conversation uuid, p_video boolean default false) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare me uuid := auth.uid(); peer uuid; r uuid;
begin
  select x::uuid into peer from public.conversations c, jsonb_array_elements_text(c.participants) x
  where c.id = p_conversation and c.is_group is not true and jsonb_array_length(c.participants) = 2
    and c.participants @> to_jsonb(me::text) and x <> me::text;
  if peer is null or not public.chat_is_staff(me) or not public.chat_is_staff(peer) then raise exception 'غير مصرح' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('call:' || me));
  if (select count(*) from public.hr_audio_calls where sender_id = me and created_at > now() - interval '5 minutes') >= 6 then
    raise exception 'محاولات اتصال كثيرة، انتظر قليلاً' using errcode = '54000';
  end if;
  update public.hr_audio_calls set status = 'missed', ended_at = now(), updated_at = now() where sender_id = me and status = 'calling';
  insert into public.hr_audio_calls (sender_id, recipient_id, conversation_id, status, metadata)
  values (me, peer, p_conversation, 'calling', jsonb_build_object('is_video', coalesce(p_video, false))) returning id into r;
  return r;
end $$;

create or replace function public.call_answer(p_call uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.hr_audio_calls set status = 'active', updated_at = now()
  where id = p_call and recipient_id = auth.uid() and status = 'calling' and created_at > now() - interval '2 minutes';
  return found;
end $$;

create or replace function public.call_end(p_call uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.hr_audio_calls set ended_at = now(), updated_at = now(),
    status = case when status = 'active' then 'ended' when recipient_id = auth.uid() then 'rejected' else 'missed' end
  where id = p_call and auth.uid() in (sender_id, recipient_id) and status in ('calling','active');
  return found;
end $$;

-- لدالة livekit-token وحدها: هل المستخدم طرف في مكالمة قائمة؟
create or replace function public.call_ticket(p_user uuid, p_call uuid) returns text
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(p.full_name, 'موظف') from public.hr_audio_calls c join public.profiles p on p.id = p_user
  where c.id = p_call and public.chat_is_staff(p_user) and p_user in (c.sender_id, c.recipient_id)
    and ((c.status = 'calling' and p_user = c.sender_id and c.created_at > now() - interval '2 minutes')
      or (c.status = 'active' and c.created_at > now() - interval '4 hours'))
$$;

-- ═══ 3) الإشعار الفوري ═══
-- من أطلق الإشعار: يملؤها الخادم من الجلسة حتى داخل دوال SECURITY DEFINER
alter table public.system_notifications add column if not exists actor_id uuid;
alter table public.system_notifications alter column actor_id set default auth.uid();
create index if not exists idx_system_notifications_actor on public.system_notifications (actor_id, created_at desc) where actor_id is not null;

create table if not exists public.push_log (
  kind text not null, ref text not null, recipient_id uuid not null, actor_id uuid not null,
  created_at timestamptz not null default now(), sent_at timestamptz,
  title text, body text, primary key (kind, ref, recipient_id));
create index if not exists idx_push_log_actor on public.push_log (actor_id, created_at desc);
alter table public.push_log enable row level security;
revoke all on public.push_log from public, anon, authenticated;
grant all on public.push_log to service_role;

-- قرارات الإجازة لا تنشئ بطاقة إشعار، فيُسجَّل حدثها هنا ليُرسل فورياً
create or replace function public.push_on_leave() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare me uuid := auth.uid(); v text;
begin
  if me is null then return null; end if;
  v := case when new.status is distinct from old.status then new.status
            when new.cancellation_status is distinct from old.cancellation_status then new.cancellation_status
            when new.cut_status is distinct from old.cut_status then new.cut_status end;
  if v in ('approved','rejected') and me <> new.user_id then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    values ('leave', new.id || ':' || v || ':' || txid_current(), new.user_id, me, 'تحديث على طلبك',
      case v when 'approved' then 'تمت الموافقة على طلبك. افتح التطبيق للاطلاع.' else 'رُفض طلبك. افتح التطبيق للاطلاع.' end)
    on conflict do nothing;
  end if;
  if me <> new.user_id and ((new.cancellation_status = 'approved' and old.cancellation_status is distinct from 'approved')
      or (new.cut_status = 'approved' and old.cut_status is distinct from 'approved')) then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    select 'leave', new.id || ':hr:' || txid_current(), h.id, me, 'إلغاء أو قطع إجازة', 'اعتُمد إلغاء أو قطع إجازة موظف. افتح التطبيق للاطلاع.'
    from public.profiles h join public.profiles o on o.id = new.user_id
    where (h.role = 'admin' or h.admin_role = 'hr_supervisor') and h.governorate = o.governorate and h.id not in (me, new.user_id) and h.is_retired is not true
    on conflict do nothing;
  end if;
  if new.status = 'pending' and new.supervisor_id is distinct from old.supervisor_id and new.supervisor_id is not null and new.supervisor_id <> me then
    insert into public.push_log (kind, ref, recipient_id, actor_id, title, body)
    values ('leave', new.id || ':next:' || txid_current(), new.supervisor_id, me, 'طلبات الموظفين', 'لديك طلب يتطلب موافقتك. افتح التطبيق للاطلاع.')
    on conflict do nothing;
  end if;
  return null;
exception when others then
  raise warning 'push_on_leave: %', sqlerrm; return null; -- الإشعار لا يعطل الطلب
end $$;
drop trigger if exists zz_push_on_leave on public.leave_requests;
create trigger zz_push_on_leave after update of status, cancellation_status, cut_status, supervisor_id on public.leave_requests
  for each row execute function public.push_on_leave();

-- لدالة send-notification وحدها: ما أحدثه المستخدم خلال دقيقتين ولم يُرسل بعد. كل عنصر مرة واحدة.
create or replace function public.push_flush(p_actor uuid, p_test boolean default false)
returns table (recipient_id uuid, kind text, title text, body text, path text, ref text)
language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare me public.profiles; since timestamptz := now() - interval '2 minutes';
begin
  select * into me from public.profiles where id = p_actor;
  if me.id is null or not public.chat_is_staff(me.id) then return; end if;
  delete from public.push_log where actor_id = p_actor and created_at < now() - interval '2 days';
  if p_test then
    return query insert into public.push_log as l (kind, ref, recipient_id, actor_id, sent_at)
      values ('test', floor(extract(epoch from now()) / 15)::text, me.id, me.id, now()) on conflict do nothing
      returning l.recipient_id, l.kind, 'تجربة الإشعارات'::text, 'اختبار وصول الإشعار الفوري بنغمة النظام'::text, '/'::text, l.ref;
    return;
  end if;
  -- سقف لكل مستخدم في الدقيقة
  if (select count(distinct (l.kind, l.ref)) from public.push_log l where l.actor_id = p_actor and l.sent_at > now() - interval '1 minute') >= 60 then return; end if;
  return query
  with cand as (
    select case when m.text = '🚨 تنبيه عاجل 🚨' then 'buzz' else 'chat' end k, m.id || ':' || coalesce(m.buzz_count, 1) r, x::uuid rid,
      case when x::uuid = any(coalesce(m.mentions, '{}')) then '🔔 أشار إليك ' else '' end || coalesce(me.full_name, 'زميل') t,
      case when m.audio_url is not null then '🎤 رسالة صوتية' when m.image_url is not null then '📷 صورة' when m.file_url is not null then '📄 ملف جديد' else left(m.text, 200) end b,
      '/chat/' || c.id p, m.id::text grp
    from public.messages m join public.conversations c on c.id = m.conversation_id, jsonb_array_elements_text(c.participants) x
    where m.sender_id = p_actor and m.created_at > since and x <> p_actor::text
    union all
    select 'call', a.id::text, a.recipient_id, 'مكالمة واردة 📞', coalesce(me.full_name, 'زميل') || ' يتصل بك...', '/chat/' || a.conversation_id, a.id::text
    from public.hr_audio_calls a where a.sender_id = p_actor and a.status = 'calling' and a.created_at > now() - interval '45 seconds'
    union all
    -- نص البطاقة يظهر على شاشة القفل لأحداث البصمة فقط، وما عداها عبارة عامة
    select 'inbox', n.id::text, n.recipient_id,
      case when n.metadata ? 'request_id' and not n.metadata ? 'sent_by' then 'طلبات الموظفين' else coalesce(nullif(left(n.title, 120), ''), 'تنبيه جديد') end,
      case when n.metadata ? 'sent_by' then left(n.content, 500) else 'لديك إشعار جديد. افتح التطبيق للاطلاع على التفاصيل.' end,
      '/', coalesce(n.metadata ->> 'request_id', n.id::text)
    from public.system_notifications n where n.actor_id = p_actor and n.created_at > since and n.is_read is not true
    union all
    select l.kind, l.ref, l.recipient_id, l.title, l.body, '/requests', split_part(l.ref, ':', 1)
    from public.push_log l where l.kind = 'leave' and l.actor_id = p_actor and l.sent_at is null and l.created_at > since
      and not attendance_private.silent_employee(array[l.recipient_id], null)
  ), ok as (
    select c.* from cand c join public.profiles p on p.id = c.rid
    where p.role in ('admin','user') and p.is_retired is not true
      and (p.governorate is not distinct from me.governorate or me.admin_role in ('developer','general') or c.k in ('inbox','leave'))
  ), put as (
    insert into public.push_log as l (kind, ref, recipient_id, actor_id, sent_at)
    select o.k, o.r, o.rid, p_actor, now() from ok o
    on conflict (kind, ref, recipient_id) do update set sent_at = now() where l.sent_at is null
    returning l.kind, l.ref, l.recipient_id
  )
  -- الطلب الواحد إشعار واحد للشخص، ولو نشأ عنه بطاقة وقرار
  select distinct on (o.rid, o.grp) o.rid, o.k, o.t, o.b, o.p, o.r
  from ok o join put u on u.kind = o.k and u.ref = o.r and u.recipient_id = o.rid
  order by o.rid, o.grp, (o.k = 'leave') desc;
end $$;

-- ═══ الصلاحيات ═══
do $$ declare f text; begin
  foreach f in array array['chat_is_staff(uuid)','chat_is_member(uuid)','chat_can_create(jsonb,boolean,text)','chat_guard_conversation()','chat_guard_message()','chat_touch_conversation()',
    'mark_chat_read(uuid)','rpc_toggle_message_reaction(uuid,text)','get_or_create_supervisors_chat()','call_start(uuid,boolean)','call_answer(uuid)','call_end(uuid)',
    'call_ticket(uuid,uuid)','push_on_leave()','push_flush(uuid,boolean)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['chat_is_staff(uuid)','chat_is_member(uuid)','chat_can_create(jsonb,boolean,text)','mark_chat_read(uuid)','rpc_toggle_message_reaction(uuid,text)',
    'get_or_create_supervisors_chat()','call_start(uuid,boolean)','call_answer(uuid)','call_end(uuid)'] loop
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
  execute 'grant execute on function public.call_ticket(uuid,uuid), public.push_flush(uuid,boolean) to service_role';
  -- الدوال القديمة المستبدلة مملوكة لـpostgres وتنادي هذه
  execute 'grant execute on function public.chat_is_staff(uuid), public.chat_is_member(uuid) to postgres';
  if has_table_privilege('authenticated','public.conversations','update') or has_table_privilege('authenticated','public.hr_audio_calls','insert')
     or has_column_privilege('authenticated','public.messages','text','update') or has_table_privilege('anon','public.messages','select') then
    raise exception 'D275: chat tables still open'; end if;
end $$;
commit;
