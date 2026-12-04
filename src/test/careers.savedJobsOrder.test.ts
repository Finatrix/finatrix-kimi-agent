import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ order: [] as Array<[string, unknown]>, ranges: [] as Array<[number, number]> }));
vi.mock('../lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self; chain.eq = self;
  chain.order = (col: string, opts: unknown) => { calls.order.push([col, opts]); return chain; };
  chain.range = async (a: number, b: number) => { calls.ranges.push([a, b]); return { data: [], error: null }; };
  return { supabase: { from: () => chain }, isSupabaseConfigured: true };
});

import { listSavedJobs } from '../careers/services/jobsService';

describe('listSavedJobs paging', () => {
  it('orders by a unique tiebreaker after created_at so pages cannot skip or repeat rows', async () => {
    await listSavedJobs('u1');
    expect(calls.order.map(([c]) => c)).toEqual(['created_at', 'id']);
    expect(calls.ranges[0]).toEqual([0, 499]);
  });
});
