import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRef } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import CaptchaCheck, { type CaptchaHandle } from '../components/CaptchaCheck';
import { CAPTCHA_WAIT_MS, captchaFrameUrl } from '../lib/captcha';

/**
 * The bot check must never be the thing that stops someone signing in: with no
 * site key it is absent, and when it cannot produce a token the request goes
 * without one and the server decides.
 */

const SITE_KEY = '1x00000000000000000000AA';

function setup() {
  const ref = createRef<CaptchaHandle>();
  const view = render(<CaptchaCheck ref={ref} />);
  const frame = () => screen.getByTitle('Security check') as HTMLIFrameElement;
  const post = (data: object, from?: { origin?: string; source?: Window | null }) =>
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { source: 'fx-turnstile', ...data },
        origin: from?.origin ?? window.location.origin,
        source: from && 'source' in from ? from.source : frame().contentWindow,
      }));
    });
  return { ref, view, frame, post, take: () => ref.current!.takeToken() };
}

/** What a promise has resolved to by now, without waiting on it. */
async function peek<T>(promise: Promise<T>): Promise<T | 'pending'> {
  await Promise.resolve();
  return Promise.race([promise, Promise.resolve('pending' as const)]);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', SITE_KEY);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  delete (window as { Capacitor?: unknown }).Capacitor;
});

describe('CaptchaCheck', () => {
  it('renders nothing and gives no handle without a site key', () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', '  ');
    const ref = createRef<CaptchaHandle>();
    const { container } = render(<CaptchaCheck ref={ref} />);
    expect(container.innerHTML).toBe('');
    expect(ref.current).toBeNull();
  });

  it('frames this site’s check, with a name for assistive technology', () => {
    const { frame } = setup();
    const url = new URL(frame().src);
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe('/turnstile-frame');
    expect(url.searchParams.get('sitekey')).toBe(SITE_KEY);
    expect(url.searchParams.get('parent')).toBe(window.location.origin);
  });

  it('frames finatrix.co from an installed app', () => {
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
    const url = captchaFrameUrl({ siteKey: SITE_KEY, theme: 'dark', compact: true });
    expect(url.startsWith('https://finatrix.co/turnstile-frame?')).toBe(true);
    expect(url).toContain('size=compact');
  });

  it('hands out a token once, then starts a fresh check', async () => {
    const { frame, post, take } = setup();
    const first = frame();
    post({ type: 'token', token: 'one' });
    let taken!: Promise<string | undefined>;
    act(() => { taken = take(); });
    expect(await taken).toBe('one');
    expect(frame()).not.toBe(first);
    expect(await peek(take())).toBe('pending');
  });

  it('waits for a check that is still running', async () => {
    const { post, take } = setup();
    const taken = take();
    expect(await peek(taken)).toBe('pending');
    post({ type: 'token', token: 'late' });
    expect(await taken).toBe('late');
  });

  it('gives up after the wait, and does not wait again', async () => {
    const { take } = setup();
    const taken = take();
    await act(() => vi.advanceTimersByTimeAsync(CAPTCHA_WAIT_MS));
    expect(await taken).toBeUndefined();
    expect(await take()).toBeUndefined();
  });

  it('lets the request go at once when the check fails or cannot load', async () => {
    const { post, take } = setup();
    const taken = take();
    post({ type: 'unavailable' });
    expect(await taken).toBeUndefined();
    expect(screen.getByRole('status').textContent).toContain('security check couldn’t load');
    expect(await take()).toBeUndefined();
  });

  it('drops an expired token', async () => {
    const { post, take } = setup();
    post({ type: 'token', token: 'stale' });
    post({ type: 'expired' });
    expect(await peek(take())).toBe('pending');
  });

  it('ignores messages from any other origin or window', async () => {
    const { post, take } = setup();
    post({ type: 'token', token: 'forged' }, { origin: 'https://evil.example' });
    post({ type: 'token', token: 'forged' }, { source: window });
    expect(await peek(take())).toBe('pending');
  });

  it('releases a waiting submit when the form goes away', async () => {
    const { view, take } = setup();
    const taken = take();
    view.unmount();
    expect(await taken).toBeUndefined();
  });
});
