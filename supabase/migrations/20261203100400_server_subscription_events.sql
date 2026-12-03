-- Subscription analytics come from the server, never from the browser
-- (2.0.1 audit m87).
--
-- analytics-collect is a public, unauthenticated endpoint, so anyone could post
-- `subscription_started` / `subscription_renewed` / `subscription_expired` and
-- inflate (or deflate) the revenue counts. The collector now drops those three
-- events from the browser. The webhook records started/renewed after it
-- actually fulfils a payment, and this function records expiries as it applies
-- them. Server rows carry props.src = 'server' and session_id 'server:…'.
--
-- expire_subscriptions() keeps exactly the same update as
-- 20260728000100_subscription_expiry.sql; it only also logs one event per
-- expired row, naming the plan that lapsed. The insert is skipped when
-- analytics_events does not exist, so expiry never depends on analytics.

create or replace function public.expire_subscriptions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expired integer;
  v_plans   text[];
begin
  with lapsed as (
    select id, plan_id from public.subscriptions
    where plan_id <> 'free'
      and status in ('active', 'past_due')
      and current_period_end is not null
      and current_period_end < now()
    for update
  ), updated as (
    update public.subscriptions s
      set plan_id = 'free',
          status = 'active',
          current_period_start = now(),
          current_period_end = null,
          cancel_at_period_end = false,
          updated_at = now()
      from lapsed
      where s.id = lapsed.id
      returning lapsed.plan_id
  )
  select count(*)::integer, coalesce(array_agg(plan_id), '{}') into v_expired, v_plans from updated;

  if v_expired > 0 and to_regclass('public.analytics_events') is not null then
    insert into public.analytics_events (session_id, event, props)
      select 'server:expiry', 'subscription_expired', jsonb_build_object('plan', p, 'src', 'server')
      from unnest(v_plans) as p;
  end if;
  return v_expired;
end $$;
revoke execute on function public.expire_subscriptions() from public, anon, authenticated;
grant execute on function public.expire_subscriptions() to service_role;
