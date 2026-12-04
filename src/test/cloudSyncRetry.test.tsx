import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';

/**
 * A save that fails must not be the end of it.
 *
 * The shell used to fire one push per edit and give up if it failed: the status
 * went red, nothing retried, and the transaction stayed on that device — which
 * is exactly how a ledger ends up missing rows on the user's other device. The
 * push is retried when the connection returns and when the user comes back to
 * the tab, which is the ordinary shape of "the phone lost signal mid-save".
 */

const h = vi.hoisted(() => {
  const pushSpy = vi.fn(async () => 'error' as 'error' | 'saved');
  return { pushSpy };
});

vi.mock('../context/AuthContext', async (importOriginal) => {
  const real = await importOriginal<typeof import('../context/AuthContext')>();
  return {
    ...real,
    useAuth: () => ({
      user: { id: 'user-a', email: 'a@test.invalid', user_metadata: {} },
      session: null,
      loading: false,
      configured: true,
      signUp: vi.fn(), signIn: vi.fn(), signInWithProvider: vi.fn(),
      signOut: vi.fn(), resendVerification: vi.fn(), resetPassword: vi.fn(),
    }),
  };
});

vi.mock('../tools/cloudSync', async (importOriginal) => {
  const real = await importOriginal<typeof import('../tools/cloudSync')>();
  return {
    ...real,
    getLastUid: () => 'user-a', // same account, so seeding does not clear anything
    setLastUid: vi.fn(),
    loadCloudIntoLocal: vi.fn(async () => 'saved' as const),
    pushLocalToCloud: h.pushSpy,
  };
});

import ToolsLayout from '../tools/ToolsLayout';

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/tools/budget']}>
      <Routes>
        <Route path="/tools" element={<ToolsLayout />}>
          <Route path=":toolId" element={<div>outlet</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

/** Seed, then make one edit whose push fails. */
async function editWithFailingSave() {
  const { store } = await import('../tools/lib/storage');
  renderShell();
  await act(async () => { await vi.advanceTimersByTimeAsync(10); }); // seeding settles
  h.pushSpy.mockClear();

  await act(async () => {
    store.set('fx_expenses', '[{"id":"t1","amount":10,"category":"food","date":"2026-08-01"}]');
    await vi.advanceTimersByTimeAsync(1000); // past the 700ms debounce
  });
  expect(h.pushSpy).toHaveBeenCalledTimes(1); // …and it failed
}

describe('a save that did not reach the cloud', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    h.pushSpy.mockClear();
    h.pushSpy.mockImplementation(async () => 'error');
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('is retried when the connection comes back', async () => {
    await editWithFailingSave();

    h.pushSpy.mockImplementation(async () => { localStorage.removeItem('fx_sync_pending'); return 'saved'; });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(h.pushSpy).toHaveBeenCalledTimes(2);

    // Once it lands there is nothing outstanding, so coming back online again
    // does not re-send it.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(2);
  });

  it('is retried when the user returns to the tab', async () => {
    await editWithFailingSave();

    h.pushSpy.mockImplementation(async () => { localStorage.removeItem('fx_sync_pending'); return 'saved'; });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange')); // jsdom reports 'visible'
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(h.pushSpy).toHaveBeenCalledTimes(2);
  });

  it('tries again by itself, a few times and further apart, then waits for the tab, network or next edit', async () => {
    await editWithFailingSave();

    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(4);
    await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(4);
  });

  it('stops trying by itself once a save lands', async () => {
    await editWithFailingSave();

    h.pushSpy.mockImplementation(async () => { localStorage.removeItem('fx_sync_pending'); return 'saved'; });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(h.pushSpy).toHaveBeenCalledTimes(2);
  });

  it('does not retry when everything has already been saved', async () => {
    const { store } = await import('../tools/lib/storage');
    h.pushSpy.mockImplementation(async () => { localStorage.removeItem('fx_sync_pending'); return 'saved'; });
    renderShell();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    h.pushSpy.mockClear();

    await act(async () => {
      store.set('fx_currency', 'GBP');
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(1);
  });
});

describe('saving while the person keeps working', () => {
  let finish: (status: 'saved') => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    h.pushSpy.mockClear();
    // Each save stays uploading until the test lets it land.
    h.pushSpy.mockImplementation(() => new Promise<'saved'>((resolve) => { finish = resolve; }));
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  async function seeded() {
    const { store } = await import('../tools/lib/storage');
    const view = renderShell();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    h.pushSpy.mockClear();
    const label = () => view.container.querySelector('.fx-sync-label')?.textContent;
    return { store, label };
  }

  it('never sends two saves at once: an edit made during an upload goes up right after it', async () => {
    const { store } = await seeded();
    await act(async () => {
      store.set('fx_currency', 'GBP');
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      store.set('fx_currency', 'EUR');
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(1); // waits for the first upload

    await act(async () => { finish('saved'); await vi.advanceTimersByTimeAsync(10); });
    expect(h.pushSpy).toHaveBeenCalledTimes(2); // then one more save, with the newer value
    await act(async () => { finish('saved'); await vi.advanceTimersByTimeAsync(10); });
    expect(h.pushSpy).toHaveBeenCalledTimes(2);
  });

  it('keeps saying "Saved" through a quick save, and says "Saving…" only for a slow one', async () => {
    const { store, label } = await seeded();
    expect(label()).toBe('Saved to your account');

    await act(async () => {
      store.set('fx_currency', 'GBP');
      await vi.advanceTimersByTimeAsync(1000); // uploading, under 1.5 s since the edit
    });
    expect(label()).toBe('Saved to your account');
    await act(async () => { finish('saved'); await vi.advanceTimersByTimeAsync(10); });
    expect(label()).toBe('Saved to your account');

    await act(async () => {
      store.set('fx_currency', 'EUR');
      await vi.advanceTimersByTimeAsync(1600); // still uploading after 1.5 s
    });
    expect(label()).toBe('Saving…');
    await act(async () => { finish('saved'); await vi.advanceTimersByTimeAsync(10); });
    expect(label()).toBe('Saved to your account');
  });

  it('starts no save when a page writes back exactly what it loaded', async () => {
    const { store } = await seeded();
    await act(async () => {
      store.set('fx_bb_data', '{"2026-12":{"income":"5000"}}');
      await vi.advanceTimersByTimeAsync(1000);
    });
    await act(async () => { finish('saved'); await vi.advanceTimersByTimeAsync(10); });
    expect(h.pushSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      store.set('fx_bb_data', '{"2026-12":{"income":"5000"}}'); // the Budget page on a visit
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(h.pushSpy).toHaveBeenCalledTimes(1);
  });
});
