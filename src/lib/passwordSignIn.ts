import type { User } from '@supabase/supabase-js';

/**
 * Can this account sign in with an email and password?
 *
 * An account made with Google or Apple has no password of its own, so there is
 * no "current password" to ask for. GoTrue lists every way an account signs in
 * in `app_metadata.providers`; `identities` and `provider` are the fallbacks
 * for sessions that carry less. Type-only import: this costs nothing to load.
 */
export function signsInWithPassword(user: User | null | undefined): boolean {
  const providers: unknown = user?.app_metadata?.providers;
  if (Array.isArray(providers)) return providers.includes('email');
  if (user?.identities?.length) return user.identities.some((identity) => identity.provider === 'email');
  return user?.app_metadata?.provider === 'email';
}
