/**
 * The cloud backup's size limit, shared with the database.
 *
 * `tool_data_size_cap` refuses a row whose stored jsonb is over this many
 * bytes (supabase/migrations/20261203100100_tool_data_size_cap_8mb.sql, which
 * explains the number). A test keeps the two equal.
 */
export const TOOL_DATA_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Whether a sync blob fits the database cap.
 *
 * The stored jsonb keeps strings unescaped, so it is at most the JSON text's
 * UTF-8 bytes plus a few header bytes per key (two 4-byte entries per pair,
 * against the 6 quote/colon/comma bytes the text spends). Counting 8 per key
 * plus 16 is a safe upper bound, so a blob that passes here also passes there.
 *
 * Most blobs are far below the cap: when even 6 bytes per character (the most
 * JSON escaping can cost) fits, the exact count is skipped.
 */
export function fitsCloudRow(blob: Record<string, string>): boolean {
  const keys = Object.keys(blob);
  const overhead = 8 * keys.length + 16;
  let chars = 0;
  for (const key of keys) chars += key.length + blob[key].length + 6;
  if (chars * 6 + overhead <= TOOL_DATA_MAX_BYTES) return true;
  return new TextEncoder().encode(JSON.stringify(blob)).length + overhead <= TOOL_DATA_MAX_BYTES;
}
