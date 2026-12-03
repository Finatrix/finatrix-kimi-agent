import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Groups, step 2.3: the offline queue. Writes go to the phone first and upload
 * from there; a resent insert carries the same phone-made id with
 * ignore-duplicates, so it can't make a second row; a lost connection keeps
 * the queue; only a specific, permanent refusal stops a change, which is then
 * kept on the phone and reported; and only the account that made a change
 * ever sends it.
 */

const h = vi.hoisted(() => ({
  uid: 'user-1' as string | null,
  calls: [] as Array<{ table: string; kind: string; body: unknown; opts?: unknown; filters?: unknown[] }>,
  answers: [] as Array<{ error: { code?: string; message?: string } | null; status?: number } | Promise<unknown>>,
}));

vi.mock('../lib/supabase', () => {
  const answer = () => Promise.resolve(h.answers.shift() ?? { error: null });
  return {
    isSupabaseConfigured: true,
    supabase: {
      auth: { getSession: () => Promise.resolve({ data: { session: h.uid ? { user: { id: h.uid } } : null } }) },
      from: (table: string) => ({
        upsert: (body: unknown, opts: unknown) => { h.calls.push({ table, kind: 'upsert', body, opts }); return answer(); },
        update: (body: unknown) => {
          const call = { table, kind: 'update', body, filters: [] as unknown[] };
          h.calls.push(call);
          const chain = { eq: (col: string, v: unknown) => { call.filters.push([col, v]); return chain; }, then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => answer().then(ok, ko) };
          return chain;
        },
      }),
    },
  };
});

const { cancelGroupOutboxRetry, flushGroupOutbox, queueBudgets, queueExpenseUpdate, queueGroupExpense } = await import('../tools/lib/groupsApi');
const { loadOutbox, removeFromOutbox, unrefuseOutbox } = await import('../tools/lib/groups');

const row = { group_id: 'g-1', amount: 1200, category: 'groceries', note: 'BigBasket', spent_on: '2026-11-25', paid_by: 'm-me' };
const settle = async () => { await flushGroupOutbox(); };

beforeEach(() => {
  cancelGroupOutboxRetry();
  localStorage.clear();
  h.uid = 'user-1';
  h.calls = [];
  h.answers = [];
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});

describe('the group offline queue', () => {
  it('sends a new expense with its phone-made id and ignore-duplicates, then empties', async () => {
    const op = await queueGroupExpense(row);
    await settle();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      table: 'group_expenses', kind: 'upsert', opts: { onConflict: 'id', ignoreDuplicates: true },
      body: { ...row, id: op.key, split_rule: null, shares: null },
    });
    // Only the columns the app may insert: the database stamps the rest.
    expect(Object.keys(h.calls[0].body as object).sort()).toEqual(['amount', 'category', 'group_id', 'id', 'note', 'paid_by', 'shares', 'spent_on', 'split_rule']);
    expect(loadOutbox()).toEqual([]);
  });

  it('keeps everything queued while offline, and resends the same id later', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const op = await queueGroupExpense(row);
    await settle();
    expect(h.calls).toEqual([]);
    expect(loadOutbox()).toHaveLength(1);

    // Back online, but the request dies on the way: still queued, same id.
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    h.answers.push({ error: { message: 'TypeError: Failed to fetch' } });
    await settle();
    expect(loadOutbox()).toHaveLength(1);

    await settle();
    expect(h.calls.map((c) => (c.body as { id: string }).id)).toEqual([op.key, op.key]);
    expect(loadOutbox()).toEqual([]);
  });

  it('keeps the order: an edit made offline goes after the add it edits', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const add = await queueGroupExpense(row);
    await queueExpenseUpdate({ id: add.key, group_id: 'g-1' }, { amount: 1300 });
    await queueBudgets('g-1', [{ group_id: 'g-1', month: '2026-11', category: 'groceries', amount: 8000 }]);
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    await settle();
    expect(h.calls.map((c) => [c.table, c.kind])).toEqual([
      ['group_expenses', 'upsert'], ['group_expenses', 'update'], ['group_budgets', 'upsert'],
    ]);
    expect(h.calls[1].filters).toEqual([['id', add.key], ['group_id', 'g-1']]);
    expect(h.calls[2].opts).toEqual({ onConflict: 'group_id,month,category' });
  });

  it('keeps a change the database refuses for good, reports it, and carries on (M5)', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const refused = await queueGroupExpense(row);
    await queueGroupExpense({ ...row, amount: 5 });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    h.answers.push({ error: { code: '42501', message: 'new row violates row-level security policy' }, status: 403 });
    const result = await flushGroupOutbox();
    expect(result.sent).toBe(1);
    expect(result.refused.map((op) => op.key)).toEqual([refused.key]);
    // Not lost: still on the phone, marked, with the entry as typed.
    expect(loadOutbox()).toEqual([expect.objectContaining({ key: refused.key, row: { ...row, id: refused.key, split_rule: null, shares: null }, refused: expect.objectContaining({ code: '42501' }) })]);
    expect(result.waiting).toBe(0);

    // Never resent on its own…
    h.calls = [];
    await settle();
    expect(h.calls).toEqual([]);
    // …only when the person asks.
    unrefuseOutbox([refused.key]);
    await settle();
    expect(h.calls.map((c) => (c.body as { id: string }).id)).toEqual([refused.key]);
    expect(loadOutbox()).toEqual([]);
  });

  it('holds a later edit with the refused add it edits, and removes both on request', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const add = await queueGroupExpense(row);
    const edit = await queueExpenseUpdate({ id: add.key, group_id: 'g-1' }, { amount: 1300 });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    h.answers.push({ error: { code: 'P0001', message: 'not_group_member' }, status: 400 });
    const result = await flushGroupOutbox();
    expect(h.calls).toHaveLength(1);
    expect(result.refused.map((op) => op.key)).toEqual([add.key, edit.key]);
    expect(loadOutbox().every((op) => op.refused)).toBe(true);
    removeFromOutbox([add.key, edit.key]);
    expect(loadOutbox()).toEqual([]);
  });

  it.each([
    ['an expired sign-in', { error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }],
    ['a permission error from a lapsed sign-in', { error: { code: '42501', message: 'permission denied' }, status: 401 }],
    ['a busy server', { error: { code: '57014', message: 'canceling statement due to statement timeout' }, status: 500 }],
    ['a gateway page', { error: { message: '<html>502 Bad Gateway</html>' }, status: 502 }],
    ['a rate limit', { error: { code: '23514', message: 'slow down' }, status: 429 }],
    ['an error it does not know', { error: { code: 'PGRST204', message: 'column not found' }, status: 400 }],
  ])('keeps the queue, in order, after %s (M5)', async (_name, answer) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const first = await queueGroupExpense(row);
    const second = await queueGroupExpense({ ...row, amount: 5 });
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    h.answers.push(answer);
    const result = await flushGroupOutbox();
    expect(result).toMatchObject({ sent: 0, refused: [], waiting: 2 });
    expect(loadOutbox().map((op) => [op.key, op.refused])).toEqual([[first.key, undefined], [second.key, undefined]]);
  });

  it('tries a passing failure again on its own, without waiting for another change', async () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      await queueGroupExpense(row);
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      h.answers.push({ error: { message: 'service unavailable' }, status: 503 });
      await settle();
      expect(loadOutbox()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(h.calls).toHaveLength(2);
      expect(loadOutbox()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a change queued during a sync in a follow-up pass, not at the next sync (M6)', async () => {
    let release!: (v: unknown) => void;
    h.answers.push(new Promise((resolve) => { release = resolve; }));
    const first = await queueGroupExpense(row);
    // The first send is on the wire. Queue another while it is.
    await Promise.resolve();
    const running = flushGroupOutbox();
    const second = await queueGroupExpense({ ...row, amount: 5 });
    release({ error: null });
    const result = await running;
    expect(h.calls.map((c) => (c.body as { id: string }).id)).toEqual([first.key, second.key]);
    expect(result.sent).toBe(2);
    expect(loadOutbox()).toEqual([]);
  });

  it('never sends another account’s queued change', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await queueGroupExpense(row);
    await settle();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    h.uid = 'user-2';
    await settle();
    expect(h.calls).toEqual([]);
    expect(loadOutbox()).toHaveLength(1);
  });

  it('refuses to queue anything signed out', async () => {
    h.uid = null;
    await expect(queueGroupExpense(row)).rejects.toMatchObject({ code: 'signed_out' });
    expect(loadOutbox()).toEqual([]);
  });
});
