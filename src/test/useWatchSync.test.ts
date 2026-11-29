import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const platform = vi.hoisted(() => ({ value: 'android' as 'ios' | 'android' | null }));
// The plugin itself is faked, so the real src/native/watch.ts runs on top of it.
const plugin = vi.hoisted(() => ({
  publish: vi.fn(async () => {}),
  drain: vi.fn(async () => ({ items: [] as string[] })),
  ack: vi.fn(async () => {}),
  addListener: vi.fn(async () => ({ remove: async () => {} })),
}));
vi.mock('../native/platform', async (orig) => ({
  ...(await orig<typeof import('../native/platform')>()),
  nativePlatform: () => platform.value,
}));
vi.mock('@capacitor/core', async (orig) => ({
  ...(await orig<typeof import('@capacitor/core')>()),
  registerPlugin: () => plugin,
}));

import { useWatchSync } from '../tools/lib/useWatchSync';

/** Both phone apps feed their watch; a browser has none. */
describe('useWatchSync', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    localStorage.clear();
  });

  it.each(['ios', 'android'] as const)('on %s, publishes the context and takes in the inbox', async (name) => {
    platform.value = name;
    const { unmount } = renderHook(() => useWatchSync());
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => {
      expect(plugin.publish).toHaveBeenCalledTimes(1);
      expect(plugin.drain).toHaveBeenCalled();
      expect(plugin.addListener).toHaveBeenCalledWith('watchExpenses', expect.any(Function));
    });
    unmount();
  });

  it('does nothing in a browser', async () => {
    platform.value = null;
    renderHook(() => useWatchSync());
    await vi.advanceTimersByTimeAsync(1000);
    expect(plugin.publish).not.toHaveBeenCalled();
    expect(plugin.drain).not.toHaveBeenCalled();
  });
});
