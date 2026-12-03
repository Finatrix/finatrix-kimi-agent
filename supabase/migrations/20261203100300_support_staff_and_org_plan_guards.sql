-- Close two columns that signed-in users could set on themselves
-- (2.0.1 audit m85, m86).
--
-- m85: support_ticket_messages_insert lets a ticket's owner insert any row on
-- their ticket, so a user could post a reply with is_staff = true (shown as a
-- staff answer) or under someone else's author_id.
-- m86: organizations_update lets an organisation's owner update any column,
-- including plan_id, so the admin dashboard showed whatever plan they typed.
--
-- RLS policies cannot compare a new value with the old one, so these are
-- BEFORE triggers. They are SECURITY INVOKER on purpose: the exemption for the
-- service role and migrations reads `current_user`, and under SECURITY DEFINER
-- `current_user` is the function owner, so every caller would be exempt and
-- the guard would block nothing. Platform admins (is_platform_admin) keep full
-- control. Idempotent: safe to run twice.

create or replace function public.guard_support_message_author()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.author_id is distinct from auth.uid() then
      raise exception 'support_message_author_mismatch' using errcode = '42501',
        hint = 'A support message is always posted as the signed-in user.';
    end if;
    if new.is_staff and not public.is_platform_admin(auth.uid()) then
      raise exception 'support_staff_reply_forbidden' using errcode = '42501',
        hint = 'Only FinatriX staff can post a staff reply.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists support_ticket_messages_guard on public.support_ticket_messages;
create trigger support_ticket_messages_guard
  before insert or update on public.support_ticket_messages
  for each row execute function public.guard_support_message_author();

create or replace function public.guard_organization_plan()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_platform_admin(auth.uid()) then
    if (tg_op = 'INSERT' and new.plan_id is distinct from 'free')
       or (tg_op = 'UPDATE' and new.plan_id is distinct from old.plan_id) then
      raise exception 'organization_plan_admin_only' using errcode = '42501',
        hint = 'An organisation''s plan is set by FinatriX, not by its owner.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists organizations_plan_guard on public.organizations;
create trigger organizations_plan_guard
  before insert or update on public.organizations
  for each row execute function public.guard_organization_plan();

revoke execute on function public.guard_support_message_author() from public, anon, authenticated;
revoke execute on function public.guard_organization_plan() from public, anon, authenticated;
