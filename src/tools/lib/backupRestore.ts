/**
 * Restoring a JSON backup made by Settings → Export backup.
 *
 * THE FOUR PROMISES
 * -----------------
 * 1. Nothing is written until the whole file has been checked. A backup is a
 *    file from outside the app, so it is treated as hostile: an exact top-level
 *    shape, known keys only, a size cap, a depth cap, no `__proto__` keys, and
 *    a per-key check that the value is the kind of thing that key holds.
 * 2. The person sees what will change before anything does (`previewRestore`).
 * 3. Every restore can be undone. The data it replaces is saved first, and the
 *    restore is refused if that copy cannot be kept.
 * 4. The restored data reaches the account the normal way. Every write goes
 *    through `store`, so ToolsLayout marks the keys as changed on this device
 *    and pushes them with its usual compare-and-set. Settings-shaped keys are
 *    then this device's answer in any merge. The record lists (transactions,
 *    trips, splits) merge row by row with the later `updatedAt` winning, so the
 *    restored rows are stamped as edited now, and rows the backup does not
 *    have are recorded as deleted now — otherwise an older cloud copy would
 *    win the merge and quietly undo the restore. Undo works the same way.
 *
 * Nothing here reads or changes what an amount says. A restore puts records
 * back exactly as the backup holds them; only the edit and deletion stamps the
 * merge uses are new.
 */
import { SYNC_KEYS } from '../cloudSync';
import { AUDIT_KEY } from './expenseAudit';
import { TOMBSTONE_KEY, type TombstoneMap } from './expenseTombstones';
import { CURRENCIES } from './format';
import { LEARNED_KEY } from './import/learned';
import { MARKET_KEY, isMarketId, marketFor } from './markets';
import { KEY_LABEL } from './settings';
import { runDeviceApply, store } from './storage';
import { BUDGET_LINK_KEY, EXPENSES_KEY, SPLIT_ENTRIES_KEY, SPLIT_PEOPLE_KEY, TRIPS_KEY, parseBudgetLink } from './syncMerge';

/** Bigger than any real backup, small enough to read on a phone. */
export const BACKUP_MAX_BYTES = 20 * 1024 * 1024;
/** The data a restore replaced, kept so it can be undone. Per account, never synced. */
export const RESTORE_UNDO_KEY = 'fx_restore_undo';

const BACKUP_VERSION = 1;
const MAX_DEPTH = 40;
const MAX_ROWS = 200_000;
const CURRENCY_KEY = 'fx_currency';
const BY_ID_KEYS = [TRIPS_KEY, SPLIT_PEOPLE_KEY, SPLIT_ENTRIES_KEY];

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export interface ParsedBackup {
  exportedAt: string;
  /** Raw storage strings, keyed by synced key, exactly as they will be written. */
  values: Readonly<Record<string, string>>;
}

export const RESTORE_ERRORS = {
  notBackup: 'This file is not a FinatriX backup. Choose the .json file you exported from Settings.',
  tooLarge: 'This file is too large to be a FinatriX backup.',
  newer: 'This backup was made by a newer version of FinatriX. Update the app, then try again.',
  unknownKey: 'This backup holds data FinatriX does not recognise, so nothing was restored.',
  empty: 'This backup has no data in it.',
  noSpace: 'There is not enough space on this device to restore safely. Nothing was changed.',
  noUndo: 'There is no restore to undo.',
} as const;

const damaged = (label: string) => `Part of this backup (${label}) is damaged, so nothing was restored.`;

/* ── Validation ──────────────────────────────────────────────────────────── */

type Plain = Record<string, unknown>;

function isPlainObject(v: unknown): v is Plain {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** JSON values only, not too deep, and no key that could reach a prototype. */
function safeTree(v: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => safeTree(x, depth + 1));
  if (isPlainObject(v)) {
    for (const k of Object.keys(v)) {
      if (k === '__proto__' || !safeTree(v[k], depth + 1)) return false;
    }
    return true;
  }
  return false;
}

const isNumeric = (v: unknown) =>
  (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));

function isExpenseRow(r: unknown): boolean {
  if (!isPlainObject(r)) return false;
  const idOk = r.id === undefined || (typeof r.id === 'string') || (typeof r.id === 'number' && Number.isFinite(r.id));
  return idOk && isNumeric(r.amount) && typeof r.date === 'string'
    && (r.category === undefined || typeof r.category === 'string');
}

const isIdRow = (r: unknown) => isPlainObject(r) && typeof r.id === 'string' && r.id !== '';

function rowsOk(v: unknown, row: (r: unknown) => boolean): boolean {
  return Array.isArray(v) && v.length <= MAX_ROWS && v.every(row);
}

/** Is `v` the kind of value `key` holds? */
function valueFits(key: string, v: unknown): boolean {
  switch (key) {
    case CURRENCY_KEY: return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, v);
    case MARKET_KEY: return isMarketId(v);
    case EXPENSES_KEY: return rowsOk(v, isExpenseRow);
    case AUDIT_KEY: return rowsOk(v, isPlainObject);
    case TRIPS_KEY:
    case SPLIT_PEOPLE_KEY:
    case SPLIT_ENTRIES_KEY: return rowsOk(v, isIdRow);
    case BUDGET_LINK_KEY: return isPlainObject(v) && parseBudgetLink(JSON.stringify(v)) != null;
    case TOMBSTONE_KEY:
    case LEARNED_KEY: return isPlainObject(v) && (key !== TOMBSTONE_KEY || Object.values(v).every((t) => typeof t === 'number' && Number.isFinite(t)));
    default: return v !== null;
  }
}

/** The raw string the exporter read this value from (see `backupDocument`). */
function toRaw(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** Check a backup file's text completely. Nothing is written. */
export function parseBackup(text: string): Result<{ backup: ParsedBackup }> {
  if (text.length > BACKUP_MAX_BYTES) return { ok: false, error: RESTORE_ERRORS.tooLarge };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, error: RESTORE_ERRORS.notBackup };
  }
  if (!isPlainObject(doc) || doc.app !== 'FinatriX' || doc.kind !== 'backup') {
    return { ok: false, error: RESTORE_ERRORS.notBackup };
  }
  if (typeof doc.version === 'number' && doc.version > BACKUP_VERSION) return { ok: false, error: RESTORE_ERRORS.newer };
  const allowed = new Set(['app', 'kind', 'version', 'exportedAt', 'data']);
  if (doc.version !== BACKUP_VERSION || Object.keys(doc).some((k) => !allowed.has(k))
    || typeof doc.exportedAt !== 'string' || !Number.isFinite(Date.parse(doc.exportedAt))
    || !isPlainObject(doc.data)) {
    return { ok: false, error: RESTORE_ERRORS.notBackup };
  }
  const data = doc.data;
  const keys = Object.keys(data);
  if (keys.some((k) => !SYNC_KEYS.includes(k))) return { ok: false, error: RESTORE_ERRORS.unknownKey };
  if (!keys.length) return { ok: false, error: RESTORE_ERRORS.empty };

  const values: Record<string, string> = {};
  for (const key of keys) {
    const v = data[key];
    if (!safeTree(v) || !valueFits(key, v)) return { ok: false, error: damaged(labelFor(key)) };
    values[key] = toRaw(v);
  }
  return { ok: true, backup: { exportedAt: doc.exportedAt, values } };
}

/* ── Preview ─────────────────────────────────────────────────────────────── */

const EXTRA_LABEL: Record<string, string> = {
  [MARKET_KEY]: 'Market',
  [LEARNED_KEY]: 'Learned categories',
  fx_fx_overrides: 'Exchange-rate corrections',
  fx_budget: 'Budget (older format)',
  fx_budgets: 'Budgets (older format)',
  [TOMBSTONE_KEY]: 'Deletion records',
  [BUDGET_LINK_KEY]: 'Expense Tracker budget link',
};

function labelFor(key: string): string {
  return KEY_LABEL[key] ?? EXTRA_LABEL[key] ?? 'Saved data';
}

/** Lists whose size says more than "replaced". */
const COUNTED: Record<string, string> = {
  [EXPENSES_KEY]: 'transactions',
  [TRIPS_KEY]: 'trips',
  [SPLIT_PEOPLE_KEY]: 'people',
  [SPLIT_ENTRIES_KEY]: 'entries',
  [AUDIT_KEY]: 'entries',
};

function parseRows(raw: string | null | undefined): Plain[] {
  if (raw == null) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isPlainObject) : [];
  } catch {
    return [];
  }
}

function liveCount(key: string, raw: string | null): number {
  const rows = parseRows(raw);
  return BY_ID_KEYS.includes(key) ? rows.filter((r) => !r.deletedAt).length : rows.length;
}

function settingLabel(key: string, raw: string | null): string {
  if (raw == null) return 'not set';
  return key === MARKET_KEY && isMarketId(raw) ? marketFor(raw).name : raw;
}

export interface RestoreChange { key: string; label: string; detail: string }
export interface RestorePreview { exportedAt: string; changes: RestoreChange[]; unchanged: number }

/** What restoring `backup` would change on this device. Nothing is written. */
export function previewRestore(backup: ParsedBackup): RestorePreview {
  const changes: RestoreChange[] = [];
  let unchanged = 0;
  for (const key of SYNC_KEYS) {
    if (!(key in backup.values) || key === TOMBSTONE_KEY) continue;
    const before = store.raw(key);
    const after = backup.values[key];
    if (before === after) { unchanged += 1; continue; }
    let detail: string;
    if (key in COUNTED) {
      detail = `${liveCount(key, before)} now, ${liveCount(key, after)} in the backup`;
    } else if (key === CURRENCY_KEY || key === MARKET_KEY) {
      detail = `${settingLabel(key, before)} now, ${settingLabel(key, after)} in the backup`;
    } else {
      detail = before == null ? 'Added from the backup' : 'Replaced with the backup’s version';
    }
    changes.push({ key, label: labelFor(key), detail });
  }
  return { exportedAt: backup.exportedAt, changes, unchanged };
}

/* ── Applying a state the way sync understands ───────────────────────────── */

function rowId(r: Plain): string {
  if (typeof r.id === 'string' && r.id) return r.id;
  if (typeof r.id === 'number' && Number.isFinite(r.id)) return String(r.id);
  return '';
}

function parseTombstones(raw: string | null | undefined): TombstoneMap {
  if (raw == null) return {};
  try {
    const v = JSON.parse(raw);
    if (!isPlainObject(v)) return {};
    const out: TombstoneMap = {};
    for (const [id, at] of Object.entries(v)) if (typeof at === 'number' && Number.isFinite(at)) out[id] = at;
    return out;
  } catch {
    return {};
  }
}

/** The writes that make this device hold `target` for `keys`, in sync's terms. */
function plan(target: Readonly<Record<string, string | null>>, keys: readonly string[], now: Date): Array<[string, string | null]> {
  const nowIso = now.toISOString();
  const writes: Array<[string, string | null]> = [];
  const changed = keys.filter((k) => k !== TOMBSTONE_KEY && store.raw(k) !== (target[k] ?? null));

  for (const key of changed) {
    const next = target[key] ?? null;
    if (key === EXPENSES_KEY) {
      const current = parseRows(store.raw(key));
      const rows = parseRows(next);
      const keep = new Set(rows.map(rowId).filter(Boolean));
      // The target's own deletion records, minus anything it brings back, plus
      // every row it does not have, deleted as of now.
      const tombstones = parseTombstones(target[TOMBSTONE_KEY]);
      for (const id of keep) delete tombstones[id];
      for (const row of current) {
        const id = rowId(row);
        if (id && !keep.has(id)) tombstones[id] = now.getTime();
      }
      writes.push([key, next == null && !current.length ? null : JSON.stringify(rows.map((r) => ({ ...r, updatedAt: nowIso })))]);
      writes.push([TOMBSTONE_KEY, Object.keys(tombstones).length ? JSON.stringify(tombstones) : null]);
    } else if (BY_ID_KEYS.includes(key)) {
      const rows = parseRows(next);
      const keep = new Set(rows.map(rowId));
      const gone = parseRows(store.raw(key))
        .filter((r) => rowId(r) && !keep.has(rowId(r)))
        .map((r) => (r.deletedAt ? r : { ...r, deletedAt: nowIso, updatedAt: nowIso }));
      const all = [...rows.map((r) => ({ ...r, updatedAt: nowIso })), ...gone];
      writes.push([key, next == null && !all.length ? null : JSON.stringify(all)]);
    } else if (key === BUDGET_LINK_KEY && next != null) {
      // Stamped now, like the rows above: restoring is choosing that mode
      // today, and a sync keeps the later choice (mergeBudgetLink).
      const link = parseBudgetLink(next);
      writes.push([key, link ? JSON.stringify({ mode: link.mode, at: nowIso }) : next]);
    } else {
      writes.push([key, next]);
    }
  }
  return writes;
}

/** Write as this device's own change (pushed to the account, re-read by open pages). */
function write(writes: ReadonlyArray<[string, string | null]>): boolean {
  let persisted = true;
  runDeviceApply(() => {
    for (const [key, value] of writes) {
      if (value == null) store.remove(key);
      else if (!store.set(key, value)) persisted = false;
    }
  });
  return persisted;
}

interface UndoRecord { v: 1; at: string; keys: string[]; values: Record<string, string | null> }

/** The restore that can still be undone, if any. */
export function loadUndo(): { at: string } | null {
  const rec = readUndo();
  return rec ? { at: rec.at } : null;
}

function readUndo(): UndoRecord | null {
  try {
    const v = JSON.parse(store.raw(RESTORE_UNDO_KEY) ?? 'null');
    if (!isPlainObject(v) || v.v !== 1 || typeof v.at !== 'string' || !Array.isArray(v.keys) || !isPlainObject(v.values)) return null;
    const keys = v.keys.filter((k): k is string => typeof k === 'string' && SYNC_KEYS.includes(k));
    const values: Record<string, string | null> = {};
    for (const k of keys) {
      const raw = v.values[k];
      values[k] = typeof raw === 'string' ? raw : null;
    }
    if (keys.includes(EXPENSES_KEY)) {
      const raw = v.values[TOMBSTONE_KEY];
      values[TOMBSTONE_KEY] = typeof raw === 'string' ? raw : null;
    }
    return { v: 1, at: v.at, keys, values };
  } catch {
    return null;
  }
}

/** Forget the undo copy (the person is happy with the restore). */
export function dismissUndo(): void {
  store.remove(RESTORE_UNDO_KEY);
}

/**
 * Restore `backup`: keep an undo copy, then write. Keys the backup does not
 * hold are left as they are. Refused, with nothing changed, when the undo copy
 * or the data cannot be stored.
 */
export function restoreBackup(backup: ParsedBackup, now = new Date()): Result {
  const keys = SYNC_KEYS.filter((k) => k in backup.values && k !== TOMBSTONE_KEY);
  const target: Record<string, string | null> = { ...backup.values };
  if (keys.includes(EXPENSES_KEY)) target[TOMBSTONE_KEY] = backup.values[TOMBSTONE_KEY] ?? null;

  const before: Record<string, string | null> = {};
  // Only what the restore can write or remove (the tombstones ride with expenses), so a
  // big unrelated key is not copied and cannot make a small restore run out of space.
  const touched = keys.includes(EXPENSES_KEY) ? [...keys, TOMBSTONE_KEY] : keys;
  for (const k of touched) before[k] = store.raw(k);
  const undo: UndoRecord = { v: 1, at: now.toISOString(), keys, values: before };
  if (!store.set(RESTORE_UNDO_KEY, JSON.stringify(undo))) {
    store.remove(RESTORE_UNDO_KEY);
    return { ok: false, error: RESTORE_ERRORS.noSpace };
  }

  if (!write(plan(target, keys, now))) {
    // Put back exactly what was there, and drop the copy we no longer need.
    write(touched.map((k) => [k, before[k]] as [string, string | null]).filter(([k, v]) => store.raw(k) !== v));
    store.remove(RESTORE_UNDO_KEY);
    return { ok: false, error: RESTORE_ERRORS.noSpace };
  }
  return { ok: true };
}

/** Put back what the last restore replaced. Changes made since are replaced too. */
export function undoRestore(now = new Date()): Result {
  const rec = readUndo();
  if (!rec) return { ok: false, error: RESTORE_ERRORS.noUndo };
  if (!write(plan(rec.values, rec.keys, now))) return { ok: false, error: RESTORE_ERRORS.noSpace };
  store.remove(RESTORE_UNDO_KEY);
  return { ok: true };
}
