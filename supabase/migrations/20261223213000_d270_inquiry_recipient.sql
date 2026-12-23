-- D270. Assignment only. Existing department RLS controls writes.
begin;
set local lock_timeout = '3s';
create unique index profiles_recipient_scope on public.profiles(id, governorate);
alter table public.departments
  add column inquiry_recipient_id uuid,
  add constraint recipient_requires_scope check (inquiry_recipient_id is null or governorate is not null),
  add constraint department_recipient_fk foreign key (inquiry_recipient_id, governorate)
    references public.profiles(id, governorate) on delete set null (inquiry_recipient_id);
create index departments_recipient_idx on public.departments(inquiry_recipient_id)
  where inquiry_recipient_id is not null;

-- Release assignments before transfers so the composite FK cannot block a move.
create function public.guard_inquiry_recipient() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'profiles' then
    if new.governorate is distinct from old.governorate or new.is_retired is true then
      update public.departments set inquiry_recipient_id = null, updated_at = now()
       where inquiry_recipient_id = old.id;
    end if;
  elsif new.inquiry_recipient_id is not null then
    perform 1 from public.profiles where id = new.inquiry_recipient_id
      and governorate = new.governorate and is_retired is not true for share;
    if not found then
      raise exception 'Invalid inquiry recipient' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_inquiry_recipient() from public, anon, authenticated;
create trigger release_inquiry_recipient before update of governorate, is_retired on public.profiles
  for each row execute function public.guard_inquiry_recipient();
create trigger validate_inquiry_recipient before insert or update of inquiry_recipient_id, governorate on public.departments
  for each row execute function public.guard_inquiry_recipient();
notify pgrst, 'reload schema';
commit;
