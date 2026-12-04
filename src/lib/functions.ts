/**
 * Authenticated Supabase Edge Function invocation.
 *
 * Every Edge Function in this app authenticates the caller (it reads the user
 * from the JWT). supabase-js normally attaches `Authorization: Bearer <key>`
 * for you — BUT with the new publishable key format (`sb_publishable_…`) the
 * client sends that key only as `apikey`, never as a Bearer token. So a call
 * made while signed out (or before the session hydrates) arrives with NO
 * Authorization header, the Functions platform rejects it with a 401
 * (`UNAUTHORIZED_NO_AUTH_HEADER`), and the browser mislabels that as a CORS
 * error because the platform 401 carries no CORS headers.
 *
 * `invokeAuthed` removes that whole failure class: it fetches the current
 * session (refreshing an expiring token), attaches the real JWT as an explicit
 * `Authorization` header, and — for endpoints that require a user — refuses to
 * call at all when there's no session, returning a clean auth signal instead of
 * a phantom CORS error.
 */

import { isAuthApiError, isAuthSessionMissingError } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from './supabase';

/**
 * `no-session` means there is no usable sign-in: none on this device, or one
 * the server no longer accepts (expired or ended elsewhere). Callers ask the
 * person to sign in again, never to check their connection. `timeout` means no
 * answer arrived within the function's time limit.
 */
export type InvokeAuthResult<T> =
  | { data: T; error: null; reason: null }
  | { data: null; error: unknown; reason: 'not-configured' | 'no-session' | 'timeout' | 'invoke-error' };

/** How long to wait for a function before giving up. Most answer in seconds. */
export const DEFAULT_FUNCTION_TIMEOUT_MS = 30_000;

/**
 * Functions that legitimately take longer, kept just above their own server
 * limits so the server's clearer error arrives first: careers-ai gives the
 * model 90 s, careers-jobs asks every job board with retries.
 */
const FUNCTION_TIMEOUT_MS: Record<string, number> = {
  'careers-ai': 100_000,
  'careers-jobs': 60_000,
};

/** What to show when a function did not answer in time. */
export const FUNCTION_TIMEOUT_MESSAGE = 'FinatriX took too long to answer. Check your connection and try again.';

export class FunctionTimeoutError extends Error {
  constructor(name: string) {
    super(`${name} did not answer in time`);
    this.name = 'FunctionTimeoutError';
  }
}

/** A sign-in the server refused (expired, revoked), as opposed to a network failure. */
function isExpiredSession(error: unknown): boolean {
  if (isAuthSessionMissingError(error)) return true;
  // 4xx from the auth server, except "slow down" and "took too long".
  return isAuthApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/** HTTP 401 from the function: the token it was sent is no longer accepted. */
function isUnauthorized(error: unknown): boolean {
  const response = (error as { context?: unknown } | null)?.context;
  return response instanceof Response && response.status === 401;
}

export async function readAccessToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  let session = data.session;
  const expiresMs = session?.expires_at ? session.expires_at * 1000 : 0;
  if (session && expiresMs && expiresMs < Date.now() + 60_000) {
    const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession();
    if (refreshError) throw refreshError;
    session = refreshed.session;
  }
  return session?.access_token ?? null;
}

/** Current JWT, refreshed when nearly expired. Returns null on failure; never throws. */
export async function currentAccessToken(): Promise<string | null> {
  try {
    return await readAccessToken();
  } catch {
    return null;
  }
}

/**
 * Invoke an Edge Function with the current user's JWT attached explicitly.
 *
 * @param requireAuth when true (default) a missing session short-circuits with
 *   `reason: 'no-session'` instead of calling the platform. Set false for
 *   endpoints that also accept anonymous callers.
 */
export async function invokeAuthed<T>(
  name: string,
  body: unknown,
  { requireAuth = true, timeoutMs = FUNCTION_TIMEOUT_MS[name] ?? DEFAULT_FUNCTION_TIMEOUT_MS }: { requireAuth?: boolean; timeoutMs?: number } = {}
): Promise<InvokeAuthResult<T>> {
  if (!isSupabaseConfigured) {
    return { data: null, error: new Error('Supabase not configured'), reason: 'not-configured' };
  }
  // One limit for the whole call, token refresh included: a hung refresh
  // spins the same spinner as a hung function.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const timedOut = () => ({ data: null, error: new FunctionTimeoutError(name), reason: 'timeout' as const });
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new FunctionTimeoutError(name)), { once: true });
  });
  aborted.catch(() => {});
  try {
    const accessToken = await Promise.race([readAccessToken(), aborted]);
    if (requireAuth && !accessToken) {
      return { data: null, error: new Error('No active session'), reason: 'no-session' };
    }
    const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;
    const { data, error } = await supabase.functions.invoke(name, {
      headers,
      body: body as Record<string, unknown>,
      signal: controller.signal,
    });
    if (error) {
      if (controller.signal.aborted) return timedOut();
      if (isUnauthorized(error)) return { data: null, error, reason: 'no-session' };
      return { data: null, error, reason: 'invoke-error' };
    }
    return { data: data as T, error: null, reason: null };
  } catch (error) {
    // Storage/refresh failures can reject before the HTTP invocation starts.
    // Callers rely on this result shape to end loading and offer a retry.
    if (controller.signal.aborted) return timedOut();
    // A refresh the server refused is an expired sign-in, not a connection problem.
    if (isExpiredSession(error)) return { data: null, error, reason: 'no-session' };
    return { data: null, error, reason: 'invoke-error' };
  } finally {
    clearTimeout(timer);
  }
}
