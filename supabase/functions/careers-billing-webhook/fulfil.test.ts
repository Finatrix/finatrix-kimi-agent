/**
 * The webhook's database steps (2.0.1 audit m79, m80, m87).
 *
 * The transactions themselves are proven against real Postgres (PGlite) in the
 * migration test; these tests pin what the edge function sends and how it
 * reacts: the renewal maths it hands the database, the retry on a moved
 * period, and that every failed write answers "retry" instead of 200.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fulfilPayment, recordFailedPayment, recordSubscriptionEvent, revokePayment, type WebhookDb, type Payment } from './fulfil.ts';

type Res = { data: unknown; error: { code?: string; message: string } | null };

function fakeDb(opts: { reads?: Res[]; rpc?: Res[]; insert?: { error: Res['error'] } } = {}) {
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const inserts: { table: string; row: Record<string, unknown> }[] = [];
  const reads = [...(opts.reads ?? [])];
  const rpcs = [...(opts.rpc ?? [])];
  const db: WebhookDb = {
    rpc: (fn, args) => { rpcCalls.push({ fn, args }); return Promise.resolve(rpcs.shift() ?? { data: null, error: null }); },
    from: (table) => ({
      select: () => ({ eq: () => ({ in: () => ({ maybeSingle: () => Promise.resolve(reads.shift() ?? { data: null, error: null }) }) }) }),
      insert: (row) => { inserts.push({ table, row }); return Promise.resolve(opts.insert ?? { error: null }); },
    }),
  };
  return { db, rpcCalls, inserts };
}

const pay: Payment = {
  userId: 'u1', planId: 'professional', period: 'monthly', providerRef: 'pi_1',
  amount: 9.99, currency: 'USD', invoiceUrl: '', customerId: 'cus_1', sessionId: 'cs_1',
};
const clock = () => new Date('2026-12-03T10:00:00.000Z');

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errorLog = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => errorLog.mockRestore());

describe('fulfilPayment', () => {
  it('sends the renewal computed from the subscription it read, and that state as the baseline', async () => {
    const current = { plan_id: 'professional', current_period_end: '2026-12-31T08:00:00.123456+00:00' };
    const { db, rpcCalls } = fakeDb({
      reads: [{ data: current, error: null }],
      rpc: [{ data: { result: 'applied', prior_paid: 2 }, error: null }],
    });
    expect(await fulfilPayment(db, pay, clock)).toEqual({ ok: true, result: 'applied', priorPaid: 2 });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe('careers_fulfill_stripe_payment');
    expect(rpcCalls[0].args).toMatchObject({
      p_provider_ref: 'pi_1',
      p_period_start: '2026-12-03T10:00:00.000Z',
      // Same plan, still running: the new month stacks on the current end.
      p_period_end: '2027-01-31T08:00:00.123Z',
      p_expected_plan_id: 'professional',
      p_expected_period_end: '2026-12-31T08:00:00.123456+00:00',
    });
  });

  it('sends a null baseline when there is no active subscription', async () => {
    const { db, rpcCalls } = fakeDb({ rpc: [{ data: { result: 'applied', prior_paid: 0 }, error: null }] });
    await fulfilPayment(db, pay, clock);
    expect(rpcCalls[0].args).toMatchObject({ p_expected_plan_id: null, p_expected_period_end: null, p_period_end: '2027-01-03T10:00:00.000Z' });
  });

  it('reports a redelivered payment as a duplicate without retrying', async () => {
    const { db, rpcCalls } = fakeDb({ rpc: [{ data: { result: 'duplicate' }, error: null }] });
    expect(await fulfilPayment(db, pay, clock)).toEqual({ ok: true, result: 'duplicate' });
    expect(rpcCalls).toHaveLength(1);
  });

  it('re-reads and recomputes when another payment moved the period first', async () => {
    const { db, rpcCalls } = fakeDb({
      reads: [
        { data: { plan_id: 'professional', current_period_end: '2026-12-31T00:00:00+00:00' }, error: null },
        { data: { plan_id: 'professional', current_period_end: '2027-01-31T00:00:00+00:00' }, error: null },
      ],
      rpc: [
        { data: null, error: { code: '40001', message: 'careers_payment_stale' } },
        { data: { result: 'applied', prior_paid: 1 }, error: null },
      ],
    });
    expect(await fulfilPayment(db, pay, clock)).toMatchObject({ ok: true, result: 'applied' });
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1].args.p_period_end).toBe('2027-02-28T00:00:00.000Z');
  });

  it('gives up after three moved periods so Stripe retries later', async () => {
    const stale = { data: null, error: { code: '40001', message: 'careers_payment_stale' } };
    const { db, rpcCalls } = fakeDb({ rpc: [stale, stale, stale] });
    expect(await fulfilPayment(db, pay, clock)).toEqual({ ok: false });
    expect(rpcCalls).toHaveLength(3);
    expect(errorLog).toHaveBeenCalled();
  });

  it('fails loudly on a database error', async () => {
    const { db } = fakeDb({ rpc: [{ data: null, error: { code: '42501', message: 'permission denied' } }] });
    expect(await fulfilPayment(db, pay, clock)).toEqual({ ok: false });
    expect(errorLog).toHaveBeenCalledWith('payment fulfilment failed', '42501', 'permission denied');
  });

  it('fails loudly when the subscription cannot be read', async () => {
    const { db, rpcCalls } = fakeDb({ reads: [{ data: null, error: { message: 'timeout' } }] });
    expect(await fulfilPayment(db, pay, clock)).toEqual({ ok: false });
    expect(rpcCalls).toHaveLength(0);
  });
});

describe('revokePayment', () => {
  it('runs mark-and-demote as one RPC', async () => {
    const { db, rpcCalls } = fakeDb({ rpc: [{ data: 'revoked', error: null }] });
    expect(await revokePayment(db, 'pi_1', 'refunded')).toBe(true);
    expect(rpcCalls).toEqual([{ fn: 'careers_revoke_stripe_payment', args: { p_provider_ref: 'pi_1', p_status: 'refunded' } }]);
  });

  it('a failed refund write answers "retry" and logs it', async () => {
    const { db } = fakeDb({ rpc: [{ data: null, error: { code: '57014', message: 'canceling statement' } }] });
    expect(await revokePayment(db, 'pi_1', 'refunded')).toBe(false);
    expect(errorLog).toHaveBeenCalledWith('payment refunded write failed', '57014', 'canceling statement');
  });
});

describe('recordFailedPayment', () => {
  const row = { user_id: 'u1', amount: 1, currency: 'USD', provider_ref: 'pi_9' };
  it('treats an existing record as done', async () => {
    const { db } = fakeDb({ insert: { error: { code: '23505', message: 'duplicate key' } } });
    expect(await recordFailedPayment(db, row)).toBe(true);
  });
  it('answers "retry" when the record could not be saved', async () => {
    const { db } = fakeDb({ insert: { error: { code: '08006', message: 'connection failure' } } });
    expect(await recordFailedPayment(db, row)).toBe(false);
    expect(errorLog).toHaveBeenCalled();
  });
});

describe('recordSubscriptionEvent', () => {
  it('writes started for a first payment and renewed after that, marked as server-sourced', async () => {
    const first = fakeDb();
    await recordSubscriptionEvent(first.db, 0, 'professional', 'monthly');
    expect(first.inserts[0]).toEqual({
      table: 'analytics_events',
      row: { session_id: 'server:billing', event: 'subscription_started', props: { plan: 'professional', period: 'monthly', src: 'server' } },
    });
    const again = fakeDb();
    await recordSubscriptionEvent(again.db, 3, 'professional', 'yearly');
    expect(again.inserts[0].row.event).toBe('subscription_renewed');
  });

  it('never throws when analytics is down', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db } = fakeDb({ insert: { error: { message: 'down' } } });
    await expect(recordSubscriptionEvent(db, 0, 'professional', 'monthly')).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
