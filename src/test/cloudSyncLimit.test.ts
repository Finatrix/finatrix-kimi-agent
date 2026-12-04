import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 2.0.1 audit M23: the cloud backup stopped for good once a heavy user's data
 * passed the database's 1 MB cap. The cap is now 8 MiB, and the client checks
 * the same number before uploading, so the two cannot drift apart.
 */

const supabase = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../lib/supabase', () => ({ supabase, isSupabaseConfigured: true }));

import { TOOL_DATA_MAX_BYTES, fitsCloudRow } from '../tools/cloudSyncLimit';
import { pushLocalToCloud, resetSyncVersion } from '../tools/cloudSync';
import { store } from '../tools/lib/storage';

const ROOT = join(__dirname, '..', '..');
const capIn = (file: string) => {
  const sql = readFileSync(join(ROOT, file), 'utf8');
  const m = /tool_data_size_cap\s+check \(pg_column_size\(data\) <= (\d+)\)/.exec(sql);
  return m ? Number(m[1]) : NaN;
};

describe('tool_data size cap', () => {
  it('is the same number on the client, in the migration and in schema.sql', () => {
    expect(TOOL_DATA_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(capIn('supabase/migrations/20261203100100_tool_data_size_cap_8mb.sql')).toBe(TOOL_DATA_MAX_BYTES);
    expect(capIn('supabase/schema.sql')).toBe(TOOL_DATA_MAX_BYTES);
  });

  it('accepts data well past the old 1 MB cap', () => {
    expect(fitsCloudRow({ fx_expenses: 'x'.repeat(3_000_000) })).toBe(true);
  });

  it('refuses data over the cap, counting UTF-8 bytes and JSON escaping', () => {
    expect(fitsCloudRow({ fx_expenses: 'x'.repeat(TOOL_DATA_MAX_BYTES) })).toBe(false);
    // 3 MiB of characters, but 3 UTF-8 bytes each: 9 MiB on the wire.
    expect(fitsCloudRow({ fx_expenses: '₹'.repeat(3 * 1024 * 1024) })).toBe(false);
    // 2 MiB of quotes escapes to 4 MiB: still under.
    expect(fitsCloudRow({ fx_expenses: '"'.repeat(2 * 1024 * 1024) })).toBe(true);
    // 4.5 MiB of quotes escapes to 9 MiB: over.
    expect(fitsCloudRow({ fx_expenses: '"'.repeat(4.5 * 1024 * 1024) })).toBe(false);
  });

  it('keeps a margin below the cap for jsonb headers', () => {
    const json = (n: number) => JSON.stringify({ fx_expenses: 'x'.repeat(n) }).length;
    const exact = TOOL_DATA_MAX_BYTES - json(0);
    expect(fitsCloudRow({ fx_expenses: 'x'.repeat(exact) })).toBe(false);
    expect(fitsCloudRow({ fx_expenses: 'x'.repeat(exact - 24) })).toBe(true);
  });

  describe('pushLocalToCloud', () => {
    beforeEach(() => {
      localStorage.clear();
      resetSyncVersion();
      supabase.from.mockReset();
    });

    it('does not upload a blob the database would refuse', async () => {
      // Through the storage wrapper: over jsdom's localStorage quota it keeps the
      // value in memory, exactly as a real device does, and sync reads it from there.
      store.set('fx_expenses', 'x'.repeat(TOOL_DATA_MAX_BYTES));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await pushLocalToCloud('user-1')).toBe('error');
      expect(supabase.from).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/size limit/));
      warn.mockRestore();
    });

    it('re-checks the size after merging a row another device wrote, and does not write', async () => {
      store.set('fx_expenses', JSON.stringify([{ id: 'a', amount: 1, updatedAt: '2026-01-01T00:00:00.000Z' }]));
      // Each key alone, and this device's own data, fit; together with the merge they do not.
      const half = Math.floor(TOOL_DATA_MAX_BYTES * 0.6);
      const remote = { fx_goals: 'x'.repeat(half), fx_budget: 'y'.repeat(half) };
      const update = vi.fn();
      const insert = vi.fn();
      supabase.from.mockReturnValue({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: remote, updated_at: '2026-01-02T00:00:00.000Z' }, error: null }) }) }),
        update, insert,
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await pushLocalToCloud('user-1')).toBe('error');
      expect(update).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/size limit/));
      warn.mockRestore();
    });
  });
});
