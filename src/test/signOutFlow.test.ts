import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The one sign-out flow (tools/signOutFlow.ts): what it saves before the
 * session ends, and what it leaves behind after (M20, M22, m107, m108).
 */

const h = vi.hoisted(() => ({
  native: true,
  push: vi.fn(),
  take: vi.fn(async () => 0),
  flushGroups: vi.fn(),
  publishWidget: vi.fn<(payload: unknown) => Promise<void>>(async () => {}),
  publishWatch: vi.fn<(context: unknown) => Promise<void>>(async () => {}),
  schedule: vi.fn<(plan: unknown[]) => Promise<void>>(async () => {}),
}));

vi.mock('../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
vi.mock('../native/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../native/platform')>()),
  isNativeApp: () => h.native,
  nativePlatform: () => (h.native ? 'ios' : null),
}));
vi.mock('../native/widget', () => ({ publishWidget: h.publishWidget }));
vi.mock('../native/watch', () => ({ publishWatch: h.publishWatch }));
vi.mock('../native/reminders', () => ({ scheduleReminders: h.schedule }));
vi.mock('../tools/lib/useWatchSync', () => ({ takeWatchExpenses: h.take }));
vi.mock('../tools/lib/groupsApi', () => ({ flushGroupOutbox: h.flushGroups }));
vi.mock('../tools/cloudSync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../tools/cloudSync')>()),
  pushLocalToCloud: h.push,
}));

const { BACKUP_WAIT_MS, backUpBeforeSignOut, clearAccountFromDevice, hasRefusedGroupChanges, hasUnsyncedChanges } = await import('../tools/signOutFlow');
const { getLastUid, hasPendingCloudChanges, recordPendingCloudChange, setLastUid } = await import('../tools/cloudSync');

const UID = 'user-1';
const queued = (uid: string) => JSON.stringify([{ op: 'budget.set', key: 'k1', uid, at: '2026-12-01T00:00:00Z', groupId: 'g-1', rows: [] }]);

beforeEach(() => {
  localStorage.clear();
  h.native = true;
  for (const fn of [h.push, h.take, h.flushGroups, h.publishWidget, h.publishWatch, h.schedule]) fn.mockClear();
  h.take.mockResolvedValue(0);
  // A save that lands clears the pending list, as pushLocalToCloud does.
  h.push.mockImplementation(async () => { localStorage.removeItem('fx_sync_pending'); return 'saved'; });
  h.flushGroups.mockImplementation(async () => { localStorage.removeItem('fx_group_outbox'); return { sent: 1, refused: [], waiting: 0 }; });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
});
afterEach(() => vi.useRealTimers());

describe('clearing the account from this device', () => {
  it('removes the finance data, the widget, the watch and the reminders (M22, m107, m108)', async () => {
    localStorage.setItem('fx_expenses', '[{"id":"a","amount":120}]');
    localStorage.setItem('fx_currency', 'GBP');
    localStorage.setItem('fx_group_outbox', queued(UID));
    setLastUid(UID);
    recordPendingCloudChange(UID, 'fx_expenses');

    await clearAccountFromDevice();

    expect(localStorage.getItem('fx_expenses')).toBeNull();
    expect(localStorage.getItem('fx_group_outbox')).toBeNull();
    expect(hasPendingCloudChanges(UID)).toBe(false);
    expect(getLastUid()).toBeNull();
    // The widget and the watch say "open the app": no amount, no categories.
    expect(h.publishWidget).toHaveBeenCalledWith(expect.objectContaining({ currency: 'GBP', days: [], noBudget: false, hidden: false }));
    expect(h.publishWatch).toHaveBeenCalledWith(expect.objectContaining({ categories: [], widget: expect.objectContaining({ days: [] }) }));
    // Every scheduled reminder is cancelled.
    expect(h.schedule).toHaveBeenCalledWith([]);
  });

  it('touches no native surface on the website', async () => {
    h.native = false;
    localStorage.setItem('fx_expenses', '[]');
    await clearAccountFromDevice();
    expect(localStorage.getItem('fx_expenses')).toBeNull();
    expect(h.publishWidget).not.toHaveBeenCalled();
    expect(h.publishWatch).not.toHaveBeenCalled();
    expect(h.schedule).not.toHaveBeenCalled();
  });
});

describe('backing up before signing out (M20, M21)', () => {
  it('has nothing to do when everything is saved', async () => {
    expect(await backUpBeforeSignOut(UID)).toBe(true);
    expect(h.push).not.toHaveBeenCalled();
  });

  it('saves pending finance changes and queued group changes while still signed in', async () => {
    localStorage.setItem('fx_expenses', '[]');
    recordPendingCloudChange(UID, 'fx_expenses');
    localStorage.setItem('fx_group_outbox', queued(UID));
    expect(hasUnsyncedChanges(UID)).toBe(true);

    expect(await backUpBeforeSignOut(UID)).toBe(true);
    expect(h.push).toHaveBeenCalledWith(UID);
    expect(h.flushGroups).toHaveBeenCalled();
  });

  it('reports what could not be saved', async () => {
    localStorage.setItem('fx_expenses', '[]');
    recordPendingCloudChange(UID, 'fx_expenses');
    h.push.mockResolvedValue('error');
    expect(await backUpBeforeSignOut(UID)).toBe(false);
  });

  it('does not try while offline', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    localStorage.setItem('fx_group_outbox', queued(UID));
    expect(await backUpBeforeSignOut(UID)).toBe(false);
    expect(h.flushGroups).not.toHaveBeenCalled();
  });

  it('counts only this account’s queued group changes', async () => {
    localStorage.setItem('fx_group_outbox', queued('someone-else'));
    expect(hasUnsyncedChanges(UID)).toBe(false);
  });

  it('takes in expenses waiting on the watch and saves them with the rest', async () => {
    localStorage.setItem('fx_expenses', '[{"id":"w1"}]');
    h.take.mockResolvedValue(1);
    expect(await backUpBeforeSignOut(UID)).toBe(true);
    expect(h.push).toHaveBeenCalledWith(UID);
  });

  it('stops waiting after a while, so signing out never hangs', async () => {
    vi.useFakeTimers();
    localStorage.setItem('fx_expenses', '[]');
    recordPendingCloudChange(UID, 'fx_expenses');
    h.push.mockReturnValue(new Promise(() => {}));
    let result: boolean | undefined;
    void backUpBeforeSignOut(UID).then((r) => { result = r; });
    await vi.advanceTimersByTimeAsync(BACKUP_WAIT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
  });

  it('never calls a group change the group refused backed up, and never resends it on its own', async () => {
    const op = JSON.parse(queued(UID))[0];
    localStorage.setItem('fx_group_outbox', JSON.stringify([{ ...op, refused: { at: '2026-12-01T00:00:00Z', code: 'P0001', message: 'not_group_member' } }]));
    expect(hasRefusedGroupChanges(UID)).toBe(true);
    expect(hasRefusedGroupChanges('someone-else')).toBe(false);
    expect(await backUpBeforeSignOut(UID)).toBe(false);
    expect(h.flushGroups).not.toHaveBeenCalled();
  });
});
