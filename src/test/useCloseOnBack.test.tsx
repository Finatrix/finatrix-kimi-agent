import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { overlayEntryOnTop, useCloseOnBack } from '../hooks/useCloseOnBack';

/**
 * M42: Back with the AI chat or search open changed the page behind it, and
 * the panel's scroll lock left that page frozen. A panel now owns one history
 * entry while it is open.
 */

function Panel({ onClose }: { onClose: () => void }) {
  useCloseOnBack(onClose);
  return <div>panel</div>;
}

const popped = () => new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }));

describe('useCloseOnBack', () => {
  afterEach(() => cleanup());

  it('adds one same-URL entry while open, and Back closes the panel', async () => {
    const before = window.history.length;
    const url = window.location.href;
    const onClose = vi.fn();
    render(<Panel onClose={onClose} />);
    expect(window.history.length).toBe(before + 1);
    expect(window.location.href).toBe(url);
    expect(overlayEntryOnTop()).toBe(true);

    window.history.back();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(window.location.href).toBe(url);
  });

  it('takes its entry back off when closed some other way, without calling onClose', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Panel onClose={onClose} />);
    expect(overlayEntryOnTop()).toBe(true);
    const back = popped();
    unmount();
    await back;
    expect(overlayEntryOnTop()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves history alone when the panel navigated away before closing', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Panel onClose={onClose} />);
    // What a router `navigate(to, { replace: overlayEntryOnTop() })` does.
    window.history.replaceState({ idx: 1 }, '', '/tools/budget');
    const length = window.history.length;
    unmount();
    await new Promise((r) => setTimeout(r, 30));
    expect(window.location.pathname).toBe('/tools/budget');
    expect(window.history.length).toBe(length);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a panel opened as another closes (search → AI) survives that close, and Back still closes it', async () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const a = render(<Panel onClose={closeA} />);
    await waitFor(() => expect(overlayEntryOnTop()).toBe(true));
    a.unmount();
    render(<Panel onClose={closeB} />);
    await waitFor(() => expect(overlayEntryOnTop()).toBe(true));
    expect(closeB).not.toHaveBeenCalled();
    window.history.back();
    await waitFor(() => expect(closeB).toHaveBeenCalledTimes(1));
    expect(closeA).not.toHaveBeenCalled();
  });
});
