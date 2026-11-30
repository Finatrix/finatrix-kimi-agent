-- Switches on SENDING group push notifications. Not a migration on purpose:
-- run it by hand, once, as the last step of docs/PUSH.md, after migration
-- 20261129000100_group_push.sql, the function secrets, and these two Vault
-- secrets (SQL editor, once):
--
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/group-push', 'group_push_url');
--   select vault.create_secret('<same value as the GROUP_PUSH_SECRET function secret, 32+ chars>', 'group_push_secret');
--
-- Each minute: phones whose sign-in has ended are forgotten, and only when
-- activity is waiting is the function called. cron.schedule() with an existing
-- job name reschedules it, so this file is safe to run again.
--
-- Switch off:  select cron.unschedule('group-push');
-- (The app then stops offering notifications: group_push_ready() is false.)

create extension if not exists pg_net;

select cron.schedule(
  'group-push',
  '* * * * *',
  $$
    select public.prune_group_push();
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'group_push_url'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'group_push_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    )
    where exists (select 1 from public.push_outbox)
      and (select count(*) from vault.decrypted_secrets where name in ('group_push_url', 'group_push_secret')) = 2;
  $$
);
