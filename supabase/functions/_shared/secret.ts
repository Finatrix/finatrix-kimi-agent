// For functions the database calls on a schedule (pg_cron through pg_net),
// which authorise the caller with a shared secret instead of a user session.

/** Constant-time comparison of the caller's secret with the configured one. Short secrets never authorize. */
export function isAuthorized(given: string | null | undefined, secret: string | null | undefined): boolean {
  const enc = new TextEncoder();
  const a = enc.encode(given ?? '');
  const b = enc.encode(secret ?? '');
  if (b.length < 32 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
