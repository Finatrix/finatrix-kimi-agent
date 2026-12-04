/**
 * An assessment score typed by hand. Blank keeps the score already on the card; anything that
 * is not a number from 0 to 100 is refused, so bad input can never wipe a recorded score.
 */
export type ScoreInput = { ok: true; score: number | null } | { ok: false };

export function parseScoreInput(text: string, previous: number | null): ScoreInput {
  const t = text.trim().replace(',', '.');
  if (!t) return { ok: true, score: previous };
  if (!/^\d{1,3}(\.\d+)?$/.test(t)) return { ok: false };
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false };
  return { ok: true, score: n };
}
