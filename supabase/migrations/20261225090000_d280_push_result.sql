-- D280: سبب عدم تسليم الإشعار الفوري. رمز ثابت لكل حدث في سجله، بلا نص الإشعار ولا رد الخدمة الخارجية.
begin;
alter table public.push_log add column if not exists result text;
comment on column public.push_log.result is
  'accepted | accepted_some | not_subscribed | unknown_user | rejected | timeout | network | http_NNN. accepted = قبلته OneSignal، لا ظهوره على الشاشة';

create or replace function public.push_result(p_actor uuid, p_rows jsonb)
returns integer language sql security definer set search_path to 'pg_catalog' as $$
  with r as (
    select x.kind, x.ref, x.recipient_id, x.result
    from jsonb_to_recordset(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]' end) as x(kind text, ref text, recipient_id uuid, result text)
    where x.result ~ '^[a-z_0-9]{1,20}$'
  ), u as (
    update public.push_log l set result = r.result from r
    where l.actor_id = p_actor and l.kind = r.kind and l.ref = r.ref and l.recipient_id = r.recipient_id and l.sent_at is not null
    returning 1
  ) select count(*)::integer from u
$$;
revoke all on function public.push_result(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.push_result(uuid, jsonb) to service_role;
commit;
