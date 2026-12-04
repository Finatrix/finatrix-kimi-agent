/**
 * The assistant's data in "Track expenses only" mode (lib/budgetLink.ts).
 *
 * The user has said they do not run a budget here, so the assistant must not
 * talk about one: no budget, nothing "remaining" of it, no share used, no safe
 * spend, no "over budget". The system prompt is pinned by hash on the server
 * and stays exactly as it is; what changes is the data it is handed. Every
 * spending figure is untouched, so answers about spending are the same.
 *
 * The snapshot keeps its shape for the code that reads it on the device
 * (briefing, confidence, grounding), with the budget figures zeroed and
 * `trackingOnly` set. What reaches the model leaves those keys out altogether
 * (`snapshotJson`), so there is no zero for it to misread as "nothing left".
 */
import type { FinanceSnapshot } from './context';
import type { FocusDetail } from './focusData';

export const TRACKING_ONLY_GAP =
  'The user tracks expenses only, without a budget. There is no budget, remaining budget, budget used, safe-to-spend figure or month score, so do not mention, estimate or suggest one. Answer about spending as recorded.';

/** Snapshot keys that describe the budget rather than the spending. */
const BUDGET_KEYS: ReadonlySet<string> = new Set([
  'totalBudget', 'remaining', 'spendableBudget', 'spendableRemaining',
  'percentOfBudgetUsed', 'budgetStatus', 'dailySafeSpend',
  // Per category.
  'budget', 'percentOfBudget', 'status',
]);

/** Focus keys that describe the budget (category and timeline details). */
const FOCUS_BUDGET_KEYS: ReadonlySet<string> = new Set([
  'budget', 'totalBudget', 'remaining', 'percentOfBudget', 'plannedByThen', 'cumulativePct',
]);

export function withoutBudget(s: FinanceSnapshot): FinanceSnapshot {
  return {
    ...s,
    trackingOnly: true,
    totalBudget: 0,
    remaining: 0,
    spendableBudget: 0,
    spendableRemaining: 0,
    percentOfBudgetUsed: null,
    budgetStatus: 'not tracked',
    dailySafeSpend: null,
    // A category that is only in the plan, with nothing spent, is a budget line.
    categories: s.categories
      .filter((c) => c.spent > 0)
      .map((c) => ({ ...c, budget: 0, remaining: 0, percentOfBudget: null, status: 'not tracked' })),
    gaps: [
      TRACKING_ONLY_GAP,
      ...s.gaps.filter((g) => !/\bbudget\b/i.test(g) || /starter budget/i.test(g)),
    ],
  };
}

/** The snapshot as the model sees it: in track-only mode, with no budget keys at all. */
export function snapshotJson(s: FinanceSnapshot): string {
  if (!s.trackingOnly) return JSON.stringify(s);
  return JSON.stringify(s, (key, value) => (BUDGET_KEYS.has(key) ? undefined : value));
}

/**
 * A focus detail without its budget figures. The score and wallet focuses are
 * about the budget and nothing else, so there is nothing to keep.
 */
export function focusWithoutBudget(detail: FocusDetail | null): FocusDetail | null {
  if (!detail || detail.kind === 'score' || detail.kind === 'wallet' || detail.kind === 'budget') return null;
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !FOCUS_BUDGET_KEYS.has(k))
        .map(([k, x]) => [k, strip(x)]),
    );
  };
  const out = strip(detail) as FocusDetail;
  if (out.kind === 'timeline') out.measures = 'spending (needs and wants)';
  return out;
}
