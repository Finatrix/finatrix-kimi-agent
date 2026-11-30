-- Push notifications for group activity: a new expense, split, settle-up or
-- goal saving tells the group's OTHER members on their phones (build step 3.9,
-- the part that was owed). Guide and switch-on steps: docs/PUSH.md.
--
--   push_devices   a phone that asked for notifications: its push token, the
--                  sign-in that registered it, and whether the person allows
--                  names and amounts in the text
--   push_outbox    activity waiting to be sent: ids only, never a name or a
--                  figure; kept for an hour at most
--
-- Everything here is dormant. Nothing is queued until someone else in a group
-- has a phone registered, nothing is registered until the app has Firebase or
-- Apple push configured and the `group-push` function reports ready, and
-- nothing is sent until supabase/push_schedule.sql is run (which also needs
-- two Vault secrets).
--
-- No client reads or writes these tables. The app calls register_push_device
-- and forget_push_device; the edge function, as the service role, calls
-- group_push_ready, claim_group_push and drop_push_tokens.
--
-- Signing out deletes the sign-in from auth.sessions, so a phone is only ever
-- sent to while the sign-in that registered it still exists. Deleting the
-- account removes its phones through the foreign key.
--
-- Builds on 20261124000100_groups.sql and 20261125000200_group_goals_children.sql.
-- Policy proof: supabase/probes/group_push_probe.sql. Idempotent: safe to run again.

-- The functions below read auth.sessions as their owner. If this project does
-- not allow that, stop here rather than install a feature that cannot tell a
-- signed-out phone from a signed-in one.
do $$
begin
  if not has_table_privilege(current_user, 'auth.sessions', 'select') then
    raise exception 'group push needs read access to auth.sessions';
  end if;
end $$;

-- ── Tables ───────────────────────────────────────────────────────────────

create table if not exists public.push_devices (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  -- The sign-in that registered this phone (auth.sessions.id, from the token).
  session_id    uuid not null,
  platform      text not null check (platform in ('android', 'ios')),
  token         text not null unique
                check (char_length(token) between 32 and 4096 and token !~ '[[:space:][:cntrl:]]'),
  -- False: the notification only says there is something new.
  show_details  boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- An Apple token goes into the request path, so it must be plain hex.
  constraint push_devices_ios_token check (platform <> 'ios' or token ~ '^[0-9A-Fa-f]{32,200}$')
);
create index if not exists push_devices_person_idx on public.push_devices (user_id);

create table if not exists public.push_outbox (
  id            bigint generated always as identity primary key,
  group_id      uuid not null references public.groups (id) on delete cascade,
  kind          text not null check (kind in ('expense', 'split', 'settlement', 'goal')),
  -- The expense, settlement or contribution. Looked up again when sending, so
  -- something deleted in the meantime is never announced.
  row_id        uuid not null,
  -- The member who did it; their own phones are not told.
  actor_member  uuid,
  created_at    timestamptz not null default now()
);

alter table public.push_devices enable row level security;
alter table public.push_outbox enable row level security;

-- No policies and no privileges: only the functions below (and the service
-- role) ever touch these rows.
revoke all on table public.push_devices, public.push_outbox from anon, authenticated;
grant all on table public.push_devices, public.push_outbox to service_role;

-- ── Registering a phone ──────────────────────────────────────────────────

-- The caller's phone asks for notifications, or changes its setting. A token
-- belongs to one account at a time: the account signed in on that phone now.
create or replace function public.register_push_device(
  p_token        text,
  p_platform     text,
  p_show_details boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := auth.uid();
  v_session uuid;
begin
  if v_uid is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  v_session := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  if v_session is null or not exists (
    select 1 from auth.sessions s where s.id = v_session and s.user_id = v_uid
  ) then
    raise exception 'session_ended' using errcode = '42501';
  end if;
  insert into public.push_devices as d (user_id, session_id, platform, token, show_details, updated_at)
  values (v_uid, v_session, p_platform, p_token, coalesce(p_show_details, false), clock_timestamp())
  on conflict (token) do update set
    user_id      = excluded.user_id,
    session_id   = excluded.session_id,
    platform     = excluded.platform,
    show_details = excluded.show_details,
    updated_at   = excluded.updated_at;
  -- At most 10 phones a person: this one, then the ones heard from last.
  delete from public.push_devices
  where user_id = v_uid and id not in (
    select id from public.push_devices where user_id = v_uid
    order by (token = p_token) desc, updated_at desc, id limit 10
  );
end $$;

-- Turn notifications off for this phone. Only ever the caller's own row.
create or replace function public.forget_push_device(p_token text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_devices where token = p_token and user_id = (select auth.uid())
$$;

-- ── Queueing activity ────────────────────────────────────────────────────

create or replace function public.group_push_enqueue()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
begin
  if v_kind = 'expense' and (to_jsonb(new) ->> 'split_rule') is not null then
    v_kind := 'split';
  end if;
  -- Only when someone else in the group has a phone registered, so the queue
  -- stays empty while push is switched off.
  if exists (
    select 1 from public.group_members m
    join public.push_devices d on d.user_id = m.user_id
    where m.group_id = new.group_id and m.left_at is null and m.id is distinct from new.created_by
  ) then
    insert into public.push_outbox (group_id, kind, row_id, actor_member)
    values (new.group_id, v_kind, new.id, new.created_by);
  end if;
  return null;
exception when others then
  -- A notification must never stop money records from saving.
  raise warning 'group push could not queue: %', sqlerrm;
  return null;
end $$;

-- New rows only: edits and deletes are not announced. An offline queue that
-- resends a row it already uploaded inserts nothing, so nothing is repeated.
drop trigger if exists group_expenses_push on public.group_expenses;
create trigger group_expenses_push after insert on public.group_expenses
  for each row when (new.deleted_at is null) execute function public.group_push_enqueue('expense');
drop trigger if exists group_settlements_push on public.group_settlements;
create trigger group_settlements_push after insert on public.group_settlements
  for each row when (new.deleted_at is null) execute function public.group_push_enqueue('settlement');
drop trigger if exists group_goal_contributions_push on public.group_goal_contributions;
create trigger group_goal_contributions_push after insert on public.group_goal_contributions
  for each row when (new.deleted_at is null) execute function public.group_push_enqueue('goal');

-- ── Sending ──────────────────────────────────────────────────────────────

-- Forget phones whose sign-in has ended (sign-out, a revoked or expired
-- session) and activity too old to be news. The schedule runs this each minute.
create or replace function public.prune_group_push()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_devices d
  where not exists (
    select 1 from auth.sessions s
    where s.id = d.session_id and s.user_id = d.user_id
      and (s.not_after is null or s.not_after > now())
  );
  delete from public.push_outbox where created_at < now() - interval '1 hour';
$$;

-- True only when the minute schedule is installed and on, so the app offers
-- notifications only when something would actually send them.
create or replace function public.group_push_ready()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_on boolean := false;
begin
  if to_regclass('cron.job') is null then
    return false;
  end if;
  execute 'select exists (select 1 from cron.job where jobname = ''group-push'' and active)' into v_on;
  return v_on;
end $$;

-- Take the waiting activity off the queue and say what to tell each phone:
--   [{ "token", "platform", "show_details", "events": [ ... ] }]
-- Each event is taken once (delivery is best effort: a failed send is not
-- retried). A phone that hasn't allowed names and amounts gets only the group
-- id and the kind of activity, so the rest never leaves the database for it.
create or replace function public.claim_group_push(p_limit int default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform public.prune_group_push();
  with claimed as (
    delete from public.push_outbox o
    where o.id in (
      select q.id from public.push_outbox q
      order by q.id
      limit least(greatest(coalesce(p_limit, 200), 1), 500)
      for update skip locked
    )
    returning o.*
  ),
  events as (
    select
      c.id, c.group_id, c.kind, c.actor_member,
      jsonb_build_object('group_id', c.group_id, 'kind', c.kind) as bare,
      jsonb_strip_nulls(jsonb_build_object(
        'group_id',   c.group_id,
        'kind',       c.kind,
        'group_name', g.name,
        'emoji',      g.emoji,
        'currency',   g.currency,
        'actor',      actor.display_name,
        'amount',     coalesce(e.amount, s.amount, gc.amount)::text,
        'from_name',  payer.display_name,
        'to_name',    payee.display_name,
        'goal_name',  gl.name,
        'saver',      saver.display_name
      )) as full_event
    from claimed c
    join public.groups g on g.id = c.group_id
    left join public.group_expenses e
      on c.kind in ('expense', 'split') and e.id = c.row_id and e.deleted_at is null
    left join public.group_settlements s
      on c.kind = 'settlement' and s.id = c.row_id and s.deleted_at is null
    left join public.group_goal_contributions gc
      on c.kind = 'goal' and gc.id = c.row_id and gc.deleted_at is null
    left join public.group_goals gl on gl.id = gc.goal_id and gl.deleted_at is null
    left join public.group_members actor on actor.id = c.actor_member
    left join public.group_members payer on payer.id = s.from_member
    left join public.group_members payee on payee.id = s.to_member
    left join public.group_members saver on saver.id = gc.member_id
    -- Deleted since it was queued (or its goal was): say nothing.
    where e.id is not null or s.id is not null or gl.id is not null
  ),
  deliveries as (
    select
      d.token, d.platform, d.show_details,
      jsonb_agg(case when d.show_details then ev.full_event else ev.bare end order by ev.id) as events
    from public.push_devices d
    join public.group_members m on m.user_id = d.user_id and m.left_at is null
    join events ev on ev.group_id = m.group_id and ev.actor_member is distinct from m.id
    group by d.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'token', token, 'platform', platform, 'show_details', show_details, 'events', events
  )), '[]'::jsonb)
  into v_result from deliveries;
  return v_result;
end $$;

-- Tokens Apple or Google say no longer exist.
create or replace function public.drop_push_tokens(p_tokens text[])
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_devices where token = any (p_tokens)
$$;

-- ── Privileges ───────────────────────────────────────────────────────────

revoke execute on function public.register_push_device(text, text, boolean) from public, anon;
revoke execute on function public.forget_push_device(text) from public, anon;
grant execute on function public.register_push_device(text, text, boolean) to authenticated, service_role;
grant execute on function public.forget_push_device(text) to authenticated, service_role;

revoke execute on function public.group_push_enqueue() from public, anon, authenticated;
revoke execute on function public.prune_group_push() from public, anon, authenticated;
revoke execute on function public.group_push_ready() from public, anon, authenticated;
revoke execute on function public.claim_group_push(int) from public, anon, authenticated;
revoke execute on function public.drop_push_tokens(text[]) from public, anon, authenticated;
grant execute on function public.prune_group_push() to service_role;
grant execute on function public.group_push_ready() to service_role;
grant execute on function public.claim_group_push(int) to service_role;
grant execute on function public.drop_push_tokens(text[]) to service_role;
