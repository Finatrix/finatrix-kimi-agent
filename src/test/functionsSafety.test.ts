import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '@supabase/supabase-js';

const h = vi.hoisted(() => ({ getSession: vi.fn(), refreshSession: vi.fn(), invoke: vi.fn() }));
vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { getSession: h.getSession, refreshSession: h.refreshSession }, functions: { invoke: h.invoke } },
}));
import { currentAccessToken, FUNCTION_TIMEOUT_MESSAGE, invokeAuthed } from '../lib/functions';

beforeEach(() => {
  h.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'current-token', expires_at: Date.now() / 1000 + 3600 } }, error: null });
  h.refreshSession.mockReset();
  h.invoke.mockReset().mockResolvedValue({ data: { deleted: true }, error: null });
});

describe('authenticated function failures', () => {
  it('attaches the active session token', async () => {
    expect(await invokeAuthed('account-delete', { confirm: 'DELETE' })).toEqual({ data: { deleted: true }, error: null, reason: null });
    expect(h.invoke).toHaveBeenCalledWith('account-delete', {
      body: { confirm: 'DELETE' }, headers: { Authorization: 'Bearer current-token' }, signal: expect.any(AbortSignal),
    });
  });

  it('contains a rejected session lookup and prevents the destructive request', async () => {
    const error = new Error('Storage unavailable');
    h.getSession.mockRejectedValue(error);
    expect(await invokeAuthed('account-delete', {})).toEqual({ data: null, error, reason: 'invoke-error' });
    expect(h.invoke).not.toHaveBeenCalled();
    expect(await currentAccessToken()).toBeNull();
  });

  it('contains a rejected function call so callers can end their loading state', async () => {
    const error = new Error('Network unavailable');
    h.invoke.mockRejectedValue(error);
    expect(await invokeAuthed('account-delete', {})).toEqual({ data: null, error, reason: 'invoke-error' });
  });

  it('never reuses the old token after refresh removes the session', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'expired-token', expires_at: Date.now() / 1000 - 1 } } });
    h.refreshSession.mockResolvedValue({ data: { session: null }, error: null });
    expect((await invokeAuthed('account-delete', {})).reason).toBe('no-session');
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('reports refresh failures instead of invoking with an expired credential', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'expired-token', expires_at: Date.now() / 1000 - 1 } } });
    const error = new Error('Could not refresh');
    h.refreshSession.mockResolvedValue({ data: { session: null }, error });
    expect(await invokeAuthed('account-delete', {})).toEqual({ data: null, error, reason: 'invoke-error' });
    expect(h.invoke).not.toHaveBeenCalled();
  });
});

describe('an expired sign-in (m83)', () => {
  it('says "sign in again" when the server refuses the refresh, not "check your connection"', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'expired-token', expires_at: Date.now() / 1000 - 1 } } });
    const error = new AuthApiError('Invalid Refresh Token: Refresh Token Not Found', 400, 'refresh_token_not_found');
    h.refreshSession.mockResolvedValue({ data: { session: null }, error });
    expect(await invokeAuthed('account-delete', {})).toEqual({ data: null, error, reason: 'no-session' });
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it('treats a 401 from the function as an expired sign-in', async () => {
    const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response('{}', { status: 401 }) });
    h.invoke.mockResolvedValue({ data: null, error });
    expect(await invokeAuthed('account-delete', {})).toEqual({ data: null, error, reason: 'no-session' });
  });

  it('keeps other refusals as ordinary failures', async () => {
    const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: new Response('{}', { status: 500 }) });
    h.invoke.mockResolvedValue({ data: null, error });
    expect((await invokeAuthed('account-delete', {})).reason).toBe('invoke-error');
  });
});

describe('a time limit on every request (m82)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A function that never answers until its request is cancelled. */
  const hang = () => h.invoke.mockImplementation((_name: string, opts: { signal: AbortSignal }) => new Promise((resolve) => {
    opts.signal.addEventListener('abort', () => resolve({ data: null, error: new Error('FunctionsFetchError: The operation was aborted') }));
  }));

  it('gives up after 30 seconds with a clear message', async () => {
    hang();
    let settled: Awaited<ReturnType<typeof invokeAuthed>> | undefined;
    void invokeAuthed('account-delete', {}).then((r) => { settled = r; });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled?.reason).toBe('timeout');
    expect(FUNCTION_TIMEOUT_MESSAGE).toMatch(/took too long/);
  });

  it('gives the AI more time than its own 90-second server limit', async () => {
    hang();
    let settled: Awaited<ReturnType<typeof invokeAuthed>> | undefined;
    void invokeAuthed('careers-ai', {}).then((r) => { settled = r; });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled?.reason).toBe('timeout');
  });

  it('also stops waiting on a token refresh that never returns', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'old', expires_at: Date.now() / 1000 - 1 } } });
    h.refreshSession.mockReturnValue(new Promise(() => {}));
    let settled: Awaited<ReturnType<typeof invokeAuthed>> | undefined;
    void invokeAuthed('account-delete', {}).then((r) => { settled = r; });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(settled?.reason).toBe('timeout');
    expect(h.invoke).not.toHaveBeenCalled();
  });
});
