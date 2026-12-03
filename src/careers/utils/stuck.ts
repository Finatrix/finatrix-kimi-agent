/** A version that has been "processing" this long without any progress is stuck, not slow. */
export const STUCK_AFTER_MS = 10 * 60_000;

export function isStuckProcessing(
  version: { status: string; updated_at?: string | null; created_at?: string | null },
  nowMs: number
): boolean {
  if (version.status !== 'processing') return false;
  const since = Date.parse(version.updated_at || version.created_at || '');
  if (!Number.isFinite(since)) return false;
  return nowMs - since > STUCK_AFTER_MS;
}
