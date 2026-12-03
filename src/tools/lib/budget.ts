/**
 * Budget Builder — data + math, ported verbatim from the original
 * BB_NEEDS/BB_WANTS/BB_SAVE tables and the bbUpdate()/bbCat() logic in
 * tools-app.html. No formula is altered. `computeBudget` is a pure function so
 * it can be parity-checked against the original.
 */
import type { IconName } from '../ui/Icon';
import { getJSON, setJSON } from './storage';

export interface BudgetCat {
  k: string;
  ic: IconName;
  l: string;
  /** true for user-created categories (editable/removable). */
  custom?: boolean;
}

export type CatKey = 'needs' | 'wants' | 'save';

// V4 built-in category set (no "Other" — users add their own via + Add Category).
// The 50/30/20 compute is unchanged and still parity-checked against the original.
export const BB_NEEDS: BudgetCat[] = [
  { k: 'rent', ic: 'rent', l: 'Rent' }, { k: 'groceries', ic: 'grocery', l: 'Groceries' },
  { k: 'utilities', ic: 'bills', l: 'Utilities / Bills' }, { k: 'transport', ic: 'transport', l: 'Transport' },
  { k: 'insurance', ic: 'shield', l: 'Insurance' }, { k: 'medical', ic: 'health', l: 'Medical' },
  { k: 'phone', ic: 'subs', l: 'Phone' }, { k: 'internet', ic: 'layers', l: 'Internet' },
];
export const BB_WANTS: BudgetCat[] = [
  { k: 'eating_out', ic: 'dining', l: 'Eating Out' }, { k: 'going_out', ic: 'users', l: 'Going Out' },
  { k: 'shopping', ic: 'shopping', l: 'Shopping' }, { k: 'subscriptions', ic: 'subs', l: 'Subscriptions' },
  { k: 'entertainment', ic: 'fun', l: 'Entertainment' }, { k: 'personal_care', ic: 'care', l: 'Personal Care' },
  { k: 'travel', ic: 'travel', l: 'Travel / Holidays' }, { k: 'gifts', ic: 'charity', l: 'Gifts' },
];
export const BB_SAVE: BudgetCat[] = [
  { k: 'emergency', ic: 'shield', l: 'Emergency Fund' }, { k: 'loan_invest', ic: 'emi', l: 'Investment for Loan' },
  { k: 'stocks', ic: 'trending', l: 'Stocks / Equity' }, { k: 'gold', ic: 'dollar', l: 'Gold / SGBs' },
  { k: 'self_invest', ic: 'education', l: 'Self Investment' }, { k: 'transfers', ic: 'refresh', l: 'Transfers' },
  { k: 'home_deposit', ic: 'home', l: 'Home Deposit' },
];

export interface SectionedCats { needs: BudgetCat[]; wants: BudgetCat[]; save: BudgetCat[] }
export const BUILTIN_CATS: SectionedCats = { needs: BB_NEEDS, wants: BB_WANTS, save: BB_SAVE };
export const SECTION_LABEL: Record<CatKey, string> = { needs: 'Needs', wants: 'Wants', save: 'Savings' };

/* ── Custom categories (fx_bb_cats) — user-created, cloud-synced ── */
export type CustomCats = SectionedCats;
const EMPTY_CUSTOM: CustomCats = { needs: [], wants: [], save: [] };

export function loadCustomCats(): CustomCats {
  const raw = getJSON<Partial<CustomCats>>('fx_bb_cats', EMPTY_CUSTOM);
  return {
    needs: (raw.needs || []).map((c) => ({ ...c, custom: true })),
    wants: (raw.wants || []).map((c) => ({ ...c, custom: true })),
    save: (raw.save || []).map((c) => ({ ...c, custom: true })),
  };
}
export function saveCustomCats(c: CustomCats): void {
  setJSON('fx_bb_cats', c);
}
export function newCustomCatKey(): string {
  return 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Built-in + custom categories for each section (what Budget + Expense render). */
export function mergedCats(custom: CustomCats): SectionedCats {
  return {
    needs: [...BB_NEEDS, ...custom.needs],
    wants: [...BB_WANTS, ...custom.wants],
    save: [...BB_SAVE, ...custom.save],
  };
}

/** Flat list of every category tagged with its section (consumed by Expense). */
export function allCategories(cats: SectionedCats): Array<BudgetCat & { section: CatKey }> {
  return ([...(['needs', 'wants', 'save'] as CatKey[])]).flatMap((section) =>
    cats[section].map((c) => ({ ...c, section }))
  );
}

export type BudgetVals = Record<string, number>;

/** Original `num()` semantics: finite → max(0, v), else 0. */
export function numify(v: unknown): number {
  const n = Number(v);
  return isFinite(n) ? Math.max(0, n) : 0;
}

export type CatState = 'empty' | 'over' | 'ok';

export interface CatResult {
  total: number;
  limit: number;
  /** fill width %, capped at 100 (original bbCat pct) */
  fillPct: number;
  over: boolean;
  state: CatState;
  overBy: number;
}

export type Tip = ['warn' | 'info' | 'ok', string, string];

export interface BudgetResult {
  income: number;
  nPct: number;
  wPct: number;
  sPct: number;
  splitWarn: boolean;
  nL: number;
  wL: number;
  sL: number;
  nT: number;
  wT: number;
  sT: number;
  spent: number;
  free: number;
  /** segment-bar widths (original nPctV/wPctV/sPctV) */
  nPctV: number;
  wPctV: number;
  sPctV: number;
  savePct: number;
  pos: boolean;
  allocatedPct: number;
  cats: Record<CatKey, CatResult>;
  tips: Tip[];
}

export interface BudgetInput {
  incomeRaw: string | number;
  needsRaw: string | number;
  wantsRaw: string | number;
  saveRaw: string | number;
  vals: BudgetVals;
}

function catResult(total: number, limit: number): CatResult {
  const fillPct = limit > 0 ? Math.min((total / limit) * 100, 100) : 0;
  const over = total > limit && limit > 0;
  const state: CatState = total === 0 ? 'empty' : over ? 'over' : 'ok';
  return { total, limit, fillPct, over, state, overBy: total - limit };
}

/**
 * The three split percentages exactly as `computeBudget` reads them: a blank
 * or zero share falls back to its 50 / 30 / 20 default, and each is held to
 * 0–100. Exported so a caller can check the split (Budget Builder refuses to
 * save one over 100%) against the same numbers the calculation uses.
 */
export function readSplit(
  needsRaw: string | number, wantsRaw: string | number, saveRaw: string | number,
): { nPct: number; wPct: number; sPct: number } {
  return {
    nPct: Math.min(100, Math.max(0, numify(needsRaw) || 50)),
    wPct: Math.min(100, Math.max(0, numify(wantsRaw) || 30)),
    sPct: Math.min(100, Math.max(0, numify(saveRaw) || 20)),
  };
}

/**
 * Verbatim port of the numeric core of bbUpdate() + bbCat(). `cats` lets the
 * section sums include user-created custom categories; the arithmetic is
 * unchanged (sum over the section's category keys), so parity holds.
 */
export function computeBudget(input: BudgetInput, cats: SectionedCats = BUILTIN_CATS): BudgetResult {
  const { vals } = input;
  const income = numify(input.incomeRaw);
  const { nPct, wPct, sPct } = readSplit(input.needsRaw, input.wantsRaw, input.saveRaw);
  const splitWarn = nPct + wPct + sPct !== 100;

  const nL = (income * nPct) / 100;
  const wL = (income * wPct) / 100;
  const sL = (income * sPct) / 100;

  const sum = (cfg: BudgetCat[]) => cfg.reduce((s, c) => s + (vals[c.k] || 0), 0);
  const nT = sum(cats.needs);
  const wT = sum(cats.wants);
  const sT = sum(cats.save);
  const spent = nT + wT + sT;
  const free = income - spent;

  const nPctV = income > 0 ? Math.round((nL / income) * 100) : nPct;
  const wPctV = income > 0 ? Math.round((wL / income) * 100) : wPct;
  const sPctV = income > 0 ? Math.round((sL / income) * 100) : sPct;

  const pos = free >= 0;
  const savePct = income > 0 ? Math.round((sT / income) * 100) : 0;
  const allocatedPct = income > 0 ? Math.round((spent / income) * 100) : 0;

  const tips: Tip[] = buildTips({
    income, nPct, wPct, sPct, nT, wT, sT, nL, wL, sL, spent, free, savePct, vals,
  });

  return {
    income, nPct, wPct, sPct, splitWarn,
    nL, wL, sL, nT, wT, sT, spent, free,
    nPctV, wPctV, sPctV, savePct, pos, allocatedPct,
    cats: {
      needs: catResult(nT, nL),
      wants: catResult(wT, wL),
      save: catResult(sT, sL),
    },
    tips,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
   Insights
   ══════════════════════════════════════════════════════════════════════════ */

interface TipInput {
  income: number;
  nPct: number; wPct: number; sPct: number;
  nT: number; wT: number; sT: number;
  nL: number; wL: number; sL: number;
  spent: number; free: number; savePct: number;
  vals: BudgetVals;
}

/**
 * The budget's insights.
 *
 * WHY THESE ARE NOT THE ORIGINAL WORDING
 * --------------------------------------
 * The original insights were written against a hard-coded 50/30/20 and said so
 * out loud — "Needs above 50%", "Savings under 10%", "You're at or above 20%".
 * Budget Builder has let the user set their own three percentages since V4, and
 * against any other split every one of those sentences was simply false: a
 * household running 60/20/20 was told their needs were "above 50%" as though
 * they had broken a rule they had explicitly not chosen, and a saver on 50/20/30
 * who hit 28% was told they had "hit the 20% target" — congratulated for
 * missing their own.
 *
 * So every threshold below is now the user's OWN limit, and the wording names
 * the percentage they picked. The classic 50/30/20 remains the default split and
 * the recommendation on screen; it is no longer a rule the insights enforce
 * behind the user's back.
 *
 * The second change is the savings ceiling. There was none, but there was a
 * shape: the only savings insight above the target was a single flat "target
 * hit", so a user at 45% got the same sentence as a user at 20%. Saving more is
 * the best outcome this product has, and it is now recognised as such — with
 * escalating wording, and never once as a warning.
 *
 * NOTHING NUMERIC CHANGED. `nL`, `wL`, `sL`, `spent`, `free`, `savePct` and every
 * figure this function reads are computed exactly as before; this is the copy
 * that describes them.
 */
function buildTips(i: TipInput): Tip[] {
  const tips: Tip[] = [];
  if (i.income <= 0) return tips;

  const shareOfIncome = (n: number) => Math.round((n / i.income) * 100);

  /* ── Structure: is the plan even executable? ── */
  if (i.free < 0) {
    tips.push(['warn', 'Allocated beyond income', `The plan assigns ${shareOfIncome(i.spent)}% of your income. Something has to come down before the month starts, or the shortfall becomes debt.`]);
  }

  /* ── Needs and Wants, against the shares the user actually chose ── */
  if (i.nT > i.nL) {
    tips.push(['warn', `Needs above your ${i.nPct}% share`, `Fixed costs are ${shareOfIncome(i.nT)}% of income against the ${i.nPct}% you planned. Either the plan needs a bigger Needs share, or rent, EMIs and transport need a look.`]);
  }
  if (i.wT > i.wL) {
    tips.push(['warn', `Wants above your ${i.wPct}% share`, `Discretionary spending is ${shareOfIncome(i.wT)}% of income against the ${i.wPct}% you planned. This is the movable part of the budget — a tenth trimmed here funds your future.`]);
  }

  /* ── Savings. Never a warning, and the more the better. ── */
  if (i.sT > 0 && i.sT < i.sL * 0.5) {
    tips.push(['info', `Savings under half your ${i.sPct}% target`, `You are putting ${i.savePct}% aside against a ${i.sPct}% plan. A standing transfer on payday is what closes that gap — the amount matters less than the automation.`]);
  } else if (i.savePct >= 40) {
    tips.push(['ok', 'Outstanding savings rate', `${i.savePct}% of income is committed to savings and investments. That is well beyond any conventional guideline, and it is the single strongest thing in this plan — keep it.`]);
  } else if (i.savePct >= 30) {
    tips.push(['ok', 'Exceptional savings rate', `${i.savePct}% of income goes to your future, comfortably past the classic 20%. Worth checking it is diversified rather than sitting in one place.`]);
  } else if (i.sT >= i.sL) {
    tips.push(['ok', 'Savings target met', `You are at ${i.savePct}%, at or above the ${i.sPct}% you set. A yearly step-up of even 10% compounds faster than any single decision you can make today.`]);
  }

  /* ── Legacy key-specific insights.
        These test the ORIGINAL category keys (emi/sip/efund), which no built-in
        V4 category uses, so they only ever fire for data saved before V4.
        Reviving them for the V4 keys (loan_invest/stocks/emergency) is a
        separate product decision. ── */
  if ((i.vals.emi || 0) > i.income * 0.3) {
    tips.push(['warn', 'EMI danger zone', 'EMIs alone exceed 30% of income. Prioritise clearing high-interest loans before new investments.']);
  }
  if ((i.vals.sip || 0) > 0 && (i.vals.efund || 0) === 0) {
    tips.push(['info', 'No emergency fund', 'You invest but have no buffer. Build 3–6 months of expenses in a liquid fund first.']);
  }

  if (i.spent === 0) {
    tips.push(['info', 'Start above', 'Fill in your expenses to see your live budget breakdown.']);
  }
  return tips;
}

/* ── Month persistence (fx_bb_data) — shape preserved exactly ── */
export interface BudgetMonthData {
  vals: BudgetVals;
  /**
   * Total take-home income for the month, as a string. Still the field every
   * other consumer (dashboard, reports, onboarding) reads, and still the value
   * `computeBudget` receives — multi-source income writes its sum here, so the
   * shape and every downstream number are unchanged.
   */
  income: string;
  n: string;
  w: string;
  s: string;
  /** Per-source income amounts (V5). Absent on months saved before multi-source income. */
  inc?: Record<string, number>;
}
export type BudgetStore = Record<string, BudgetMonthData>;

/** Split defaults, in one place, so "start empty" and a first visit agree. */
export const DEFAULT_SPLIT = { n: '50', w: '30', s: '20' } as const;

/** A blank month: the recommended split, nothing allocated, no income yet. */
export function emptyMonthData(): BudgetMonthData {
  return { vals: {}, income: '', n: DEFAULT_SPLIT.n, w: DEFAULT_SPLIT.w, s: DEFAULT_SPLIT.s, inc: {} };
}

/**
 * Deep-copy one month's plan onto another month. Used by "duplicate this /
 * last month" when planning ahead — the source month is never touched, so
 * budget history stays intact.
 */
export function cloneMonthData(d: BudgetMonthData | undefined): BudgetMonthData {
  if (!d) return emptyMonthData();
  return {
    vals: { ...(d.vals || {}) },
    income: d.income ?? '',
    n: d.n ?? DEFAULT_SPLIT.n,
    w: d.w ?? DEFAULT_SPLIT.w,
    s: d.s ?? DEFAULT_SPLIT.s,
    inc: { ...(d.inc || {}) },
  };
}

