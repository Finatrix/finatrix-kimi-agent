import { describe, it, expect, beforeEach, vi } from 'vitest';
import { store, onLocalWrite } from '../tools/lib/storage';

/**
 * A write that changes nothing is not news. Pages re-save what they loaded
 * (the Budget page does on every visit), and each announced write used to
 * start a full cloud save and flash "Saving…" for no change at all.
 */
describe('writing what is already stored', () => {
  beforeEach(() => localStorage.clear());

  it('is not announced, so it starts no cloud save; a real change still is', () => {
    const seen: string[] = [];
    const off = onLocalWrite((key) => seen.push(key));
    store.set('fx_bb_data', '{"2026-12":{}}');
    store.set('fx_bb_data', '{"2026-12":{}}');
    store.set('fx_bb_data', '{"2026-12":{"income":"5"}}');
    off();
    expect(seen).toEqual(['fx_bb_data', 'fx_bb_data']);
    expect(localStorage.getItem('fx_bb_data')).toBe('{"2026-12":{"income":"5"}}');
  });

  it('still writes a value that only reached memory after a failed write', () => {
    const realSet = Storage.prototype.setItem;
    let full = true;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (full) throw new DOMException('full', 'QuotaExceededError');
      return realSet.call(this, k, v);
    });
    try {
      expect(store.set('fx_goals', '[1]')).toBe(false);
      full = false;
      expect(store.set('fx_goals', '[1]')).toBe(true);
      expect(localStorage.getItem('fx_goals')).toBe('[1]');
    } finally {
      spy.mockRestore();
    }
  });
});
