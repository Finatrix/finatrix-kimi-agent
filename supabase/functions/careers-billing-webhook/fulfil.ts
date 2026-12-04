// The webhook's database steps, kept apart from `Deno.serve` so they can be
// tested with a fake client (see fulfil.test.ts).
//
// Every write that grants or takes back paid access runs as ONE database
// transaction (migrations/20261203100200_billing_webhook_atomic.sql):
//   * fulfil: claim the payment (INSERT … ON CONFLICT on the partial unique
//     index) and extend the period together, so two deliveries of the same
//     payment can never both extend it (2.0.1 audit m79);
//   * revoke: mark the payment refunded/disputed and demote the plan together,
//     so a failed demotion cannot leave the row marked and the retry with
//     nothing to do (m80).
// Any failure returns false; the handler answers 500 so Stripe retries, and
// the reason is logged.

import { periodEnd, renewalBase } from './signature.ts';

interface DbError { code?: string; message: string }
interface DbResult<T> { data: T | null; error: DbError | null }

/** The slice of the Supabase client these steps use. */
export interface WebhookDb {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<DbResult<unknown>>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        in(column: string, values: string[]): { maybeSingle(): PromiseLike<DbResult<unknown>> };
      };
    };
    insert(row: Record<string, unknown>): PromiseLike<{ error: DbError | null }>;
  };
}

const ACTIVE = ['trialing', 'active', 'past_due'];
/** Retries when another payment for the same user moved the period first. */
const MAX_ATTEMPTS = 3;
/** SQLSTATE the fulfil RPC raises when the subscription changed under it. */
const STALE = '40001';

export interface Payment {
  userId: string;
  planId: string;
  period: 'monthly' | 'yearly';
  providerRef: string;
  amount: number;
  currency: string;
  invoiceUrl: string;
  customerId: string;
  sessionId: string;
}

export type FulfilOutcome =
  | { ok: true; result: 'applied'; priorPaid: number }
  | { ok: true; result: 'duplicate' }
  | { ok: false };

/** Apply a paid checkout exactly once. */
export async function fulfilPayment(db: WebhookDb, pay: Payment, clock: () => Date = () => new Date()): Promise<FulfilOutcome> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const { data, error: readErr } = await db
      .from('subscriptions')
      .select('plan_id, current_period_end')
      .eq('user_id', pay.userId)
      .in('status', ACTIVE)
      .maybeSingle();
    if (readErr) {
      console.error('subscription lookup failed', readErr.message);
      return { ok: false };
    }
    const current = data as { plan_id: string; current_period_end: string | null } | null;

    const now = clock();
    const { data: out, error } = await db.rpc('careers_fulfill_stripe_payment', {
      p_user_id: pay.userId,
      p_plan_id: pay.planId,
      p_provider_ref: pay.providerRef,
      p_amount: pay.amount,
      p_currency: pay.currency,
      p_invoice_url: pay.invoiceUrl,
      p_customer_id: pay.customerId,
      p_session_id: pay.sessionId,
      p_period_start: now.toISOString(),
      p_period_end: periodEnd(pay.period, renewalBase(now, current, pay.planId)),
      // Exactly what was read, so the database can tell whether it still holds.
      p_expected_plan_id: current?.plan_id ?? null,
      p_expected_period_end: current?.current_period_end ?? null,
    });
    if (error?.code === STALE && attempt < MAX_ATTEMPTS) continue;
    if (error) {
      console.error('payment fulfilment failed', error.code ?? '', error.message);
      return { ok: false };
    }
    const r = out as { result?: string; prior_paid?: number } | null;
    if (r?.result === 'duplicate') return { ok: true, result: 'duplicate' };
    if (r?.result === 'applied') return { ok: true, result: 'applied', priorPaid: Number(r.prior_paid ?? 0) };
    console.error('payment fulfilment returned an unexpected result', JSON.stringify(r));
    return { ok: false };
  }
  return { ok: false };
}

/** Take back what a refunded or disputed payment bought. False means retry. */
export async function revokePayment(db: WebhookDb, providerRef: string, status: 'refunded' | 'disputed'): Promise<boolean> {
  const { error } = await db.rpc('careers_revoke_stripe_payment', { p_provider_ref: providerRef, p_status: status });
  if (error) {
    console.error(`payment ${status} write failed`, error.code ?? '', error.message);
    return false;
  }
  return true;
}

/**
 * Record a failed payment. A unique violation means another delivery already
 * recorded it, which is the outcome we want. Any other error is a lost record:
 * false, so Stripe retries.
 */
export async function recordFailedPayment(
  db: WebhookDb,
  row: { user_id: string; amount: number; currency: string; provider_ref: string },
): Promise<boolean> {
  const { error } = await db.from('billing_history').insert({ ...row, status: 'failed', provider: 'stripe' });
  if (error && error.code !== '23505') {
    console.error('billing_history insert failed', error.code ?? '', error.message);
    return false;
  }
  return true;
}

/**
 * The trustworthy `subscription_started` / `subscription_renewed` event, written
 * where the payment is applied rather than by the browser (2.0.1 audit m87).
 * Best effort: analytics must never fail a payment.
 */
export async function recordSubscriptionEvent(
  db: WebhookDb,
  priorPaid: number,
  plan: string,
  period: string,
): Promise<void> {
  const { error } = await db.from('analytics_events').insert({
    session_id: 'server:billing',
    event: priorPaid > 0 ? 'subscription_renewed' : 'subscription_started',
    props: { plan: plan.slice(0, 64), period, src: 'server' },
  });
  if (error) console.warn('subscription analytics insert failed', error.message);
}
