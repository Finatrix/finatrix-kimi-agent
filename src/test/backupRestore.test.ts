import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_MAX_BYTES, RESTORE_ERRORS, RESTORE_UNDO_KEY,
  dismissUndo, loadUndo, parseBackup, previewRestore, restoreBackup, undoRestore,
  type ParsedBackup,
} from '../tools/lib/backupRestore';
import { backupDocument, resetAllData } from '../tools/lib/settings';
import { ACCOUNT_LOCAL_KEYS, SYNC_KEYS } from '../tools/cloudSync';
import { mergeCloudBlob } from '../tools/lib/syncMerge';
import { onLocalWrite } from '../tools/lib/storage';

/**
 * M24: a backup can be restored. The file is checked before anything is
 * written, the change is previewed, an undo copy is kept, and the restored
 * data survives a merge with an older cloud copy.
 */

const T0 = '2026-11-01T09:00:00.000Z';
const RESTORE_AT = new Date('2026-12-03T10:00:00.000Z');
const UNDO_AT = new Date('2026-12-03T10:05:00.000Z');

type Row = Record<string, unknown>;
const rows = (key: string): Row[] => JSON.parse(localStorage.getItem(key) ?? '[]');
const live = (key: string) => rows(key).filter((r) => !r.deletedAt);
const byId = (list: Row[]) => Object.fromEntries(list.map((r) => [r.id, r]));

/** State A: what the backup holds. */
function seedA() {
  localStorage.setItem('fx_currency', 'INR');
  localStorage.setItem('fx_market', 'IN');
  localStorage.setItem('fx_expenses', JSON.stringify([
    { id: 'e1', amount: 1000, category: 'food', date: '2026-11-01', createdAt: T0, updatedAt: T0 },
    { id: 'e2', amount: 500, category: 'travel', date: '2026-11-02', createdAt: T0, updatedAt: T0 },
  ]));
  localStorage.setItem('fx_trips', JSON.stringify([{ id: 't1', name: 'Goa', createdAt: T0, updatedAt: T0 }]));
  localStorage.setItem('fx_goals', JSON.stringify({ 'gp-name': 'House', 'gp-target': '500000' }));
  localStorage.setItem('fx_fy_start', '4');
}

/** State B: what the person has now — edited, deleted, added, switched currency. */
function moveToB() {
  localStorage.setItem('fx_currency', 'USD');
  localStorage.setItem('fx_expenses', JSON.stringify([
    { id: 'e1', amount: 1200, category: 'food', date: '2026-11-01', createdAt: T0, updatedAt: '2026-12-02T08:00:00.000Z' },
    { id: 'e3', amount: 75, category: 'fun', date: '2026-12-01', createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z' },
  ]));
  localStorage.setItem('fx_expense_tombstones', JSON.stringify({ e2: Date.parse('2026-12-02T09:00:00.000Z') }));
  localStorage.setItem('fx_trips', JSON.stringify([
    { id: 't1', name: 'Goa', createdAt: T0, updatedAt: T0 },
    { id: 't2', name: 'Dubai', createdAt: T0, updatedAt: '2026-12-01T00:00:00.000Z' },
  ]));
  localStorage.setItem('fx_goals', JSON.stringify({ 'gp-name': 'Car', 'gp-target': '90000' }));
}

function snapshot(): Record<string, string | null> {
  return Object.fromEntries(SYNC_KEYS.map((k) => [k, localStorage.getItem(k)]));
}

function cloudBlob(values: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (v != null) out[k] = v;
  return out;
}

function exportText(): string {
  return JSON.stringify(backupDocument(new Date('2026-11-05T12:00:00.000Z')), null, 2);
}

function parsed(text: string): ParsedBackup {
  const r = parseBackup(text);
  if (!r.ok) throw new Error(r.error);
  return r.backup;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('export → restore → undo', () => {
  it('previews, restores exactly, survives an older cloud copy, and undoes', () => {
    seedA();
    const text = exportText();
    moveToB();
    const stateB = snapshot();

    // Preview says what will change, and nothing has changed yet.
    const preview = previewRestore(parsed(text));
    expect(preview.exportedAt).toBe('2026-11-05T12:00:00.000Z');
    const detail = Object.fromEntries(preview.changes.map((c) => [c.label, c.detail]));
    expect(detail.Currency).toBe('USD now, INR in the backup');
    expect(detail.Expenses).toBe('2 now, 2 in the backup');
    expect(detail.Trips).toBe('2 now, 1 in the backup');
    expect(detail.Goals).toBe('Replaced with the backup’s version');
    expect(preview.changes.map((c) => c.label)).not.toContain('Market');
    expect(preview.unchanged).toBeGreaterThanOrEqual(2); // market, financial year
    expect(snapshot()).toEqual(stateB);

    // Restore.
    const origins: string[] = [];
    const off = onLocalWrite((key, origin) => { if (SYNC_KEYS.includes(key)) origins.push(origin); });
    expect(restoreBackup(parsed(text), RESTORE_AT)).toEqual({ ok: true });
    off();
    // Written as this device's own change, so ToolsLayout pushes it.
    expect(origins.length).toBeGreaterThan(0);
    expect(new Set(origins)).toEqual(new Set(['device']));

    expect(localStorage.getItem('fx_currency')).toBe('INR');
    expect(JSON.parse(localStorage.getItem('fx_goals')!)).toEqual({ 'gp-name': 'House', 'gp-target': '500000' });
    const restored = byId(rows('fx_expenses'));
    expect(Object.keys(restored).sort()).toEqual(['e1', 'e2']);
    expect(restored.e1.amount).toBe(1000);
    expect(restored.e2.amount).toBe(500);
    expect(restored.e1.createdAt).toBe(T0);
    const tombs = JSON.parse(localStorage.getItem('fx_expense_tombstones')!);
    expect(tombs).toEqual({ e3: RESTORE_AT.getTime() });
    expect(live('fx_trips').map((t) => t.id)).toEqual(['t1']);
    expect(loadUndo()).toEqual({ at: RESTORE_AT.toISOString() });
    const restoredState = snapshot();

    // The cloud still holds B. Merging it, with or without the pending marks,
    // must not bring B back over the restore.
    const pending = new Set(SYNC_KEYS.filter((k) => restoredState[k] !== stateB[k]));
    for (const opts of [{ pending }, {}]) {
      const { merged } = mergeCloudBlob(SYNC_KEYS, restoredState, cloudBlob(stateB), opts);
      const ledger = JSON.parse(merged.fx_expenses) as Row[];
      expect(ledger.map((r) => [r.id, r.amount]).sort()).toEqual([['e1', 1000], ['e2', 500]]);
      const trips = (JSON.parse(merged.fx_trips) as Row[]).filter((t) => !t.deletedAt);
      expect(trips.map((t) => t.id)).toEqual(['t1']);
    }
    const { merged } = mergeCloudBlob(SYNC_KEYS, restoredState, cloudBlob(stateB), { pending });
    expect(merged.fx_currency).toBe('INR');
    expect(JSON.parse(merged.fx_goals)['gp-name']).toBe('House');

    // Undo puts B back, and that too survives a merge with the restored cloud copy.
    expect(undoRestore(UNDO_AT)).toEqual({ ok: true });
    expect(loadUndo()).toBeNull();
    expect(localStorage.getItem(RESTORE_UNDO_KEY)).toBeNull();
    expect(localStorage.getItem('fx_currency')).toBe('USD');
    expect(JSON.parse(localStorage.getItem('fx_goals')!)['gp-name']).toBe('Car');
    const undone = byId(rows('fx_expenses'));
    expect(Object.keys(undone).sort()).toEqual(['e1', 'e3']);
    expect(undone.e1.amount).toBe(1200);
    expect(live('fx_trips').map((t) => t.id).sort()).toEqual(['t1', 't2']);
    const undoneState = snapshot();
    const back = mergeCloudBlob(SYNC_KEYS, undoneState, cloudBlob(restoredState), {}).merged;
    expect((JSON.parse(back.fx_expenses) as Row[]).map((r) => r.id).sort()).toEqual(['e1', 'e3']);
  });

  it('leaves data the backup does not hold alone', () => {
    localStorage.setItem('fx_goals', JSON.stringify({ 'gp-name': 'House' }));
    const text = exportText();
    localStorage.setItem('fx_trips', JSON.stringify([{ id: 't9', name: 'Kochi', createdAt: T0, updatedAt: T0 }]));
    expect(restoreBackup(parsed(text), RESTORE_AT).ok).toBe(true);
    expect(live('fx_trips').map((t) => t.id)).toEqual(['t9']);
    expect(localStorage.getItem('fx_expenses')).toBeNull();
  });

  it('restores into an empty device, and undo empties it again', () => {
    seedA();
    const text = exportText();
    localStorage.clear();
    expect(restoreBackup(parsed(text), RESTORE_AT).ok).toBe(true);
    expect(rows('fx_expenses')).toHaveLength(2);
    expect(undoRestore(UNDO_AT).ok).toBe(true);
    expect(live('fx_trips')).toHaveLength(0);
    expect(localStorage.getItem('fx_currency')).toBeNull();
    expect(localStorage.getItem('fx_goals')).toBeNull();
    // Rows the restore brought are recorded as deleted, so the cloud copy cannot revive them.
    expect(rows('fx_expenses')).toHaveLength(0);
    expect(Object.keys(JSON.parse(localStorage.getItem('fx_expense_tombstones')!)).sort()).toEqual(['e1', 'e2']);
  });

  it('can be dismissed, and dismissing forgets the copy', () => {
    seedA();
    expect(restoreBackup(parsed(exportText()), RESTORE_AT).ok).toBe(true);
    dismissUndo();
    expect(loadUndo()).toBeNull();
    expect(undoRestore(UNDO_AT)).toEqual({ ok: false, error: RESTORE_ERRORS.noUndo });
  });

  it('keeps the undo copy per account: cleared on sign-out and by Clear data', () => {
    expect(ACCOUNT_LOCAL_KEYS).toContain(RESTORE_UNDO_KEY);
    expect(SYNC_KEYS).not.toContain(RESTORE_UNDO_KEY);
    seedA();
    expect(restoreBackup(parsed(exportText()), RESTORE_AT).ok).toBe(true);
    resetAllData();
    expect(localStorage.getItem(RESTORE_UNDO_KEY)).toBeNull();
  });
});

describe('when storage is full', () => {
  it('refuses, unchanged, if the undo copy cannot be kept', () => {
    seedA();
    const text = exportText();
    moveToB();
    const before = snapshot();
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === RESTORE_UNDO_KEY) throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });
    expect(restoreBackup(parsed(text), RESTORE_AT)).toEqual({ ok: false, error: RESTORE_ERRORS.noSpace });
    expect(snapshot()).toEqual(before);
    expect(loadUndo()).toBeNull();
  });

  it('rolls back every key if a write fails part-way', () => {
    seedA();
    const text = exportText();
    moveToB();
    const before = snapshot();
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === 'fx_goals' && v.includes('House')) throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    });
    expect(restoreBackup(parsed(text), RESTORE_AT)).toEqual({ ok: false, error: RESTORE_ERRORS.noSpace });
    vi.restoreAllMocks();
    expect(snapshot()).toEqual(before);
    expect(loadUndo()).toBeNull();
  });
});

describe('malformed and hostile files', () => {
  const good = () => ({
    app: 'FinatriX', kind: 'backup', version: 1, exportedAt: '2026-11-05T12:00:00.000Z',
    data: { fx_currency: 'INR', fx_expenses: [{ id: 'e1', amount: 10, category: 'food', date: '2026-11-01' }] } as Record<string, unknown>,
  });
  const check = (doc: unknown) => parseBackup(typeof doc === 'string' ? doc : JSON.stringify(doc));

  it('accepts a well-formed backup', () => {
    expect(check(good()).ok).toBe(true);
  });

  it.each([
    ['not JSON', 'hello', RESTORE_ERRORS.notBackup],
    ['an empty file', '', RESTORE_ERRORS.notBackup],
    ['a JSON array', '[]', RESTORE_ERRORS.notBackup],
    ['another app', { ...good(), app: 'Other' }, RESTORE_ERRORS.notBackup],
    ['another kind', { ...good(), kind: 'report' }, RESTORE_ERRORS.notBackup],
    ['a newer version', { ...good(), version: 2 }, RESTORE_ERRORS.newer],
    ['a missing version', { ...good(), version: undefined }, RESTORE_ERRORS.notBackup],
    ['an extra top-level key', { ...good(), extra: 1 }, RESTORE_ERRORS.notBackup],
    ['a bad export date', { ...good(), exportedAt: 'yesterday' }, RESTORE_ERRORS.notBackup],
    ['data as an array', { ...good(), data: [] }, RESTORE_ERRORS.notBackup],
    ['no data', { ...good(), data: {} }, RESTORE_ERRORS.empty],
    ['an unknown key', { ...good(), data: { ...good().data, fx_evil: 1 } }, RESTORE_ERRORS.unknownKey],
    ['a local-only key', { ...good(), data: { ...good().data, fx_groups: [] } }, RESTORE_ERRORS.unknownKey],
    ['its own undo key', { ...good(), data: { [RESTORE_UNDO_KEY]: '{}' } }, RESTORE_ERRORS.unknownKey],
  ])('rejects %s', (_name, doc, error) => {
    expect(check(doc)).toEqual({ ok: false, error });
  });

  it.each([
    ['an unknown currency', { fx_currency: 'XXX' }],
    ['a currency on the prototype', { fx_currency: 'toString' }],
    ['an unknown market', { fx_market: 'ZZ' }],
    ['expenses that are not a list', { fx_expenses: { a: 1 } }],
    ['an expense without a number', { fx_expenses: [{ id: 'e', amount: 'lots', date: '2026-11-01' }] }],
    ['an expense without a date', { fx_expenses: [{ id: 'e', amount: 5 }] }],
    ['an expense that is not an object', { fx_expenses: [5] }],
    ['an expense with an object id', { fx_expenses: [{ id: {}, amount: 5, date: '2026-11-01' }] }],
    ['a trip without an id', { fx_trips: [{ name: 'Goa' }] }],
    ['deletion records that are not times', { fx_expense_tombstones: { e1: 'now' } }],
    ['a null value', { fx_goals: null }],
  ])('rejects %s, naming the damaged part', (_name, data) => {
    const r = check({ ...good(), data });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^Part of this backup \(.+\) is damaged, so nothing was restored\.$/);
  });

  it('rejects a __proto__ key at any depth', () => {
    const top = '{"app":"FinatriX","kind":"backup","version":1,"exportedAt":"2026-11-05T12:00:00.000Z","data":{"fx_goals":{"__proto__":{"polluted":1}}}}';
    expect(check(top).ok).toBe(false);
    const deep = top.replace('{"__proto__":{"polluted":1}}', '{"a":[{"b":{"__proto__":{"polluted":1}}}]}');
    expect(check(deep).ok).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects absurd nesting without overflowing the stack', () => {
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    const r = check(`{"app":"FinatriX","kind":"backup","version":1,"exportedAt":"2026-11-05T12:00:00.000Z","data":{"fx_goals":${deep}}}`);
    expect(r.ok).toBe(false);
  });

  it('rejects a file over the size limit before parsing it', () => {
    const spy = vi.spyOn(JSON, 'parse');
    expect(check('x'.repeat(BACKUP_MAX_BYTES + 1))).toEqual({ ok: false, error: RESTORE_ERRORS.tooLarge });
    expect(spy).not.toHaveBeenCalled();
  });

  it('a rejected file changes nothing', () => {
    seedA();
    const before = snapshot();
    check({ ...good(), data: { fx_currency: 'USD', fx_market: 'ZZ' } });
    expect(snapshot()).toEqual(before);
  });
});

describe('the undo copy holds only what the restore touches', () => {
  it('does not copy a large unrelated key, and undo still restores exact values (including absent)', () => {
    // A backup of one setting plus goals; the device also holds a huge key the backup lacks.
    seedA();
    const text = exportText();
    const partial = parsed(text);
    partial.values = { fx_currency: partial.values.fx_currency, fx_goals: partial.values.fx_goals };
    localStorage.clear();
    const huge = 'z'.repeat(200_000);
    localStorage.setItem('fx_trips', huge);
    localStorage.setItem('fx_currency', 'USD');
    // fx_goals is absent before the restore.
    expect(restoreBackup(partial, RESTORE_AT)).toEqual({ ok: true });
    const rec = JSON.parse(localStorage.getItem(RESTORE_UNDO_KEY) ?? '{}');
    expect(Object.keys(rec.values).sort()).toEqual(['fx_currency', 'fx_goals']);
    expect(localStorage.getItem(RESTORE_UNDO_KEY)!.length).toBeLessThan(2000);
    expect(localStorage.getItem('fx_trips')).toBe(huge);
    expect(localStorage.getItem('fx_goals')).not.toBeNull();

    expect(undoRestore(UNDO_AT)).toEqual({ ok: true });
    expect(localStorage.getItem('fx_currency')).toBe('USD');
    expect(localStorage.getItem('fx_goals')).toBeNull();
    expect(localStorage.getItem('fx_trips')).toBe(huge);
  });

  it('keeps the tombstone key in the copy when expenses are restored', () => {
    seedA();
    const text = exportText();
    moveToB();
    expect(restoreBackup(parsed(text), RESTORE_AT)).toEqual({ ok: true });
    const rec = JSON.parse(localStorage.getItem(RESTORE_UNDO_KEY) ?? '{}');
    expect(Object.keys(rec.values)).toContain('fx_expense_tombstones');
  });
});
