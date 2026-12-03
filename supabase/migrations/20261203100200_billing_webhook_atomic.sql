-- Make the Stripe webhook's writes atomic and idempotent in the database
-- (2.0.1 audit m79, m80).
--
-- m79: the webhook checked "is this payment already recorded?" with one
-- request and extended the subscription with another. Two deliveries of the
-- same payment arriving together (Stripe retries, or `checkout.session.completed`
-- racing `async_payment_succeeded`) both passed the check and both added a
-- period: a free extra month.
--
-- m80: a refund marked the payment row and demoted the plan in two separate
-- requests. When the demotion failed, the retry found the row already marked
-- and stopped, so the refunded customer kept paid access for good.
--
-- Both now run as one transaction each. The payment claim is an
-- INSERT … ON CONFLICT against the existing partial unique index
-- billing_history_provider_ref_idx (provider, provider_ref) WHERE provider_ref <> ''.
-- PostgREST's upsert cannot target a partial index, which is why this lives in
-- SQL rather than in a client-side upsert.
--
-- The renewal maths stays in the edge function (signature.ts periodEnd /
-- renewalBase). The function passes the subscription state it computed from,
-- and the update only applies when that state is still current (compare and
-- set). If another payment moved the period in between, the whole transaction
-- rolls back with SQLSTATE 40001 and the function recomputes and retries.
--
-- SECURITY INVOKER: only the service role may execute these, and it already
-- has the table rights; nothing here needs to run as the owner.

-- Safety net: the claim below relies on this index. It exists since
-- 20260728000200; recreating it is a no-op there.
create unique index if not exists billing_history_provider_ref_idx
  on public.billing_history (provider, provider_ref)
  where provider_ref <> '';

create or replace function public.careers_fulfill_stripe_payment(
  p_user_id              uuid,
  p_plan_id              text,
  p_provider_ref         text,
  p_amount               numeric,
  p_currency             text,
  p_invoice_url          text,
  p_customer_id          text,
  p_session_id           text,
  p_period_start         timestamptz,
  p_period_end           timestamptz,
  p_expected_plan_id     text,         -- null: no active subscription was found
  p_expected_period_end  timestamptz
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_payment uuid;
  v_sub     uuid;
  v_prior   integer;
begin
  if coalesce(p_provider_ref, '') = '' then
    raise exception 'careers_payment_ref_missing' using errcode = '22023';
  end if;

  -- 1 · Claim the payment. A row that is already paid, refunded or disputed
  -- means this payment was handled: change nothing. A 'failed' or 'pending'
  -- row for the same payment (async payment that later succeeded) is upgraded.
  insert into public.billing_history as b
    (user_id, amount, currency, status, provider, provider_ref, invoice_url)
  values
    (p_user_id, p_amount, p_currency, 'paid', 'stripe', p_provider_ref, coalesce(p_invoice_url, ''))
  on conflict (provider, provider_ref) where provider_ref <> ''
  do update set status = 'paid',
                amount = excluded.amount,
                currency = excluded.currency,
                invoice_url = excluded.invoice_url,
                created_at = now()
    where b.status in ('failed', 'pending')
  returning b.id into v_payment;

  if v_payment is null then
    return jsonb_build_object('result', 'duplicate');
  end if;

  -- 2 · Apply the period, only if the subscription is still what the caller saw.
  if p_expected_plan_id is null then
    begin
      insert into public.subscriptions
        (user_id, plan_id, status, trial_ends_at, current_period_start, current_period_end,
         cancel_at_period_end, coupon_code, provider, provider_customer_id,
         provider_subscription_id, updated_at)
      values
        (p_user_id, p_plan_id, 'active', null, p_period_start, p_period_end,
         false, null, 'stripe', coalesce(p_customer_id, ''),
         coalesce(p_session_id, ''), now())
      returning id into v_sub;
    exception when unique_violation then
      -- Another payment created the active row first.
      raise exception 'careers_payment_stale' using errcode = '40001';
    end;
  else
    update public.subscriptions
      set plan_id = p_plan_id,
          status = 'active',
          trial_ends_at = null,
          current_period_start = p_period_start,
          current_period_end = p_period_end,
          cancel_at_period_end = false,
          coupon_code = null,
          provider = 'stripe',
          provider_customer_id = coalesce(p_customer_id, ''),
          provider_subscription_id = coalesce(p_session_id, ''),
          updated_at = now()
      where user_id = p_user_id
        and status in ('trialing', 'active', 'past_due')
        and plan_id = p_expected_plan_id
        and current_period_end is not distinct from p_expected_period_end
      returning id into v_sub;
    if v_sub is null then
      raise exception 'careers_payment_stale' using errcode = '40001';
    end if;
  end if;

  update public.billing_history set subscription_id = v_sub where id = v_payment;

  select count(*) into v_prior
    from public.billing_history
    where user_id = p_user_id and status = 'paid' and id <> v_payment;

  return jsonb_build_object('result', 'applied', 'subscription_id', v_sub, 'prior_paid', v_prior);
end $$;

revoke execute on function public.careers_fulfill_stripe_payment(
  uuid, text, text, numeric, text, text, text, text, timestamptz, timestamptz, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.careers_fulfill_stripe_payment(
  uuid, text, text, numeric, text, text, text, text, timestamptz, timestamptz, text, timestamptz
) to service_role;

-- Take back what a refunded or disputed payment bought, in one transaction.
-- Only the newest payment demotes the plan: refunding last month's charge must
-- not end a period the customer has since paid for. The demotion mirrors
-- expire_subscriptions(); `provider` stays 'stripe', which marks the row as
-- lapsed from paid.
-- Returns 'revoked' (marked and demoted), 'kept' (marked; a newer payment keeps
-- the plan) or 'none' (no paid row for this payment: already handled, or never
-- fulfilled here).
create or replace function public.careers_revoke_stripe_payment(
  p_provider_ref text,
  p_status       text
) returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id      uuid;
  v_user    uuid;
  v_created timestamptz;
begin
  if p_status not in ('refunded', 'disputed') then
    raise exception 'careers_revoke_bad_status' using errcode = '22023';
  end if;

  update public.billing_history
    set status = p_status
    where provider = 'stripe' and provider_ref = p_provider_ref and status = 'paid'
    returning id, user_id, created_at into v_id, v_user, v_created;
  if v_id is null then
    return 'none';
  end if;

  if exists (
    select 1 from public.billing_history
    where user_id = v_user and status = 'paid' and created_at > v_created
  ) then
    return 'kept';
  end if;

  update public.subscriptions
    set plan_id = 'free',
        status = 'active',
        current_period_start = now(),
        current_period_end = null,
        cancel_at_period_end = false,
        updated_at = now()
    where user_id = v_user
      and status in ('trialing', 'active', 'past_due');
  return 'revoked';
end $$;

revoke execute on function public.careers_revoke_stripe_payment(text, text)
  from public, anon, authenticated;
grant execute on function public.careers_revoke_stripe_payment(text, text) to service_role;
