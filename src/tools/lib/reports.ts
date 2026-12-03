/**
 * Reports data layer — assembles branded export payloads from the user's own
 * persisted state. It NEVER re-implements a formula: it calls the exact same
 * compute functions the tools use (computeBudget, computeDashboard) and reuses
 * the existing branded exporters (exporters.ts). This is the single place that
 * turns saved tool state into a shareable report, so the Reports hub, a tool's
 * own Export button and any future scheduled/emailed report all produce the
 * identical document. Pure/read-only; no writes.
 */
import { store, getJSON } from './storage';
import { currentMonth, monthLabel } from './month';
import { computeBudget, allCategories, type BudgetStore, type CatKey, type SectionedCats } from './budget';
import { loadIncome, applyIncomeConfig, seedIncomeAmounts } from './budgetCats';
import { loadCatViewFor } from './budgetCatsMonth';
import { budgetLinked } from './budgetLink';
import { loadExpenses, computeDashboard, isSpendingCategory, migrateCategory, type ExpenseItem } from './expense';
import {
  exportBudgetCsv, exportBudgetXlsx, exportBudgetPdf, type BudgetExport,
  exportExpenseCsv, exportExpenseXlsx, exportExpensePdf, type ExpenseExport,
} from './exporters';

export type ReportId = 'budget' | 'expenses';
export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

export interface ReportMeta {
  id: ReportId;
  title: string;
  desc: string;
  /** True when there is real saved data to export. */
  available: boolean;
  /** One-line status: the period + headline figure, or why it's empty. */
  detail: string;
  /** Deep link to the source tool. */
  href: string;
  accent: string;
}

function readCurrency(): string {
  return store.get('fx_currency', 'INR') || 'INR';
}

/** The month key a budget report would use (selected month, else latest saved). */
function budgetMonthKey(month: string): string | null {
  const bstore = getJSON<BudgetStore>('fx_bb_data', {});
  if (bstore[month]) return month;
  const months = Object.keys(bstore).sort();
  return months.length ? months[months.length - 1] : null;
}

/** Build the Budget export payload from saved state (or null if none). */
/**
 * What was logged against each section in `month`, by the Expense Tracker's
 * own rules (`computeDashboard`: category migration, refunds). This is the
 * budget export's "Actual" column — never the allocation.
 */
export function sectionActuals(month: string, items: ExpenseItem[], cats: SectionedCats): Record<CatKey, number> {
  const out: Record<CatKey, number> = { needs: 0, wants: 0, save: 0 };
  for (const s of computeDashboard(month, items, cats, {}, new Date()).sections) out[s.section] = s.spent;
  return out;
}

export function buildBudgetExport(month = currentMonth()): BudgetExport | null {
  const bstore = getJSON<BudgetStore>('fx_bb_data', {});
  const key = budgetMonthKey(month);
  const bdata = key ? bstore[key] : undefined;
  if (!key || !bdata) return null;

  // The user's own arrangement FOR THIS MONTH: archived categories are excluded
  // from the report exactly as they are excluded from the tool's totals, and a
  // month reports under the categories it was actually planned with.
  const cats = loadCatViewFor(key).active;
  const r = computeBudget(
    { incomeRaw: bdata.income, needsRaw: bdata.n, wantsRaw: bdata.w, saveRaw: bdata.s, vals: bdata.vals },
    cats,
  );
  const vals = bdata.vals || {};
  const actual = sectionActuals(key, loadExpenses(), cats);
  const incomeAmounts = seedIncomeAmounts(bdata.inc, bdata.income);
  const incomeRows = applyIncomeConfig(loadIncome()).active
    .map((s) => ({ label: s.l, amount: incomeAmounts[s.k] || 0 }))
    .filter((row) => row.amount > 0);
  return {
    monthLabel: monthLabel(key),
    currency: readCurrency(),
    income: r.income,
    ...(incomeRows.length ? { incomeRows } : {}),
    needs: { pct: r.nPct, limit: r.nL, allocated: r.nT, actual: actual.needs },
    wants: { pct: r.wPct, limit: r.wL, allocated: r.wT, actual: actual.wants },
    save: { pct: r.sPct, limit: r.sL, allocated: r.sT, actual: actual.save },
    rows: [
      ...cats.needs.map((c) => ({ group: 'Needs', label: c.l, amount: vals[c.k] || 0 })),
      ...cats.wants.map((c) => ({ group: 'Wants', label: c.l, amount: vals[c.k] || 0 })),
      ...cats.save.map((c) => ({ group: 'Savings', label: c.l, amount: vals[c.k] || 0 })),
    ],
    spent: r.spent, free: r.free, pos: r.pos, savePct: r.savePct, allocatedPct: r.allocatedPct,
    tips: r.tips.map((t) => `${t[1]}: ${t[2]}`),
  };
}

/** Build the Expense export payload — the COMPLETE month, not just recents. */
export function buildExpenseExport(month = currentMonth()): ExpenseExport | null {
  const items = loadExpenses();
  if (items.length === 0) return null;

  const cats = loadCatViewFor(month).active;
  const flat = allCategories(cats);
  const bdata = getJSON<BudgetStore>('fx_bb_data', {})[month];
  const budgetVals = bdata?.vals || {};
  const income = Math.max(0, Number(bdata?.income) || 0);
  const r = computeDashboard(month, items, cats, budgetVals, new Date(), income);
  if (r.txCount === 0) return null;

  const monthItems = items
    .filter((e) => (e.date || '').slice(0, 7) === month)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  // The breakdown and category tables below come from `computeDashboard`, which
  // resolves legacy keys through `migrateCategory`. Labelling the transaction
  // rows off the RAW key put both spellings in one document: a legacy row read
  // "food" in the transactions table while its money was totalled under "Eating
  // Out" three tables above it. Same resolution, one vocabulary per report.
  const validKeys = new Set(flat.map((c) => c.k));
  const byKey = new Map(flat.map((c) => [c.k, c.l]));
  const label = (k: string) => byKey.get(migrateCategory(k, validKeys)) ?? k;
  // "Track expenses only" (lib/budgetLink.ts): the same report the Expense
  // Tracker exports in that mode, with no budget in it.
  const linked = budgetLinked();

  return {
    monthLabel: monthLabel(month),
    currency: readCurrency(),
    totalSpent: r.monthlySpent,
    dailyAvg: r.dailyAvg,
    txCount: r.txCount,
    budget: linked ? r.monthlyBudget : 0,
    trackOnly: !linked || undefined,
    income: r.income,
    monthlySavings: r.monthlySavings,
    netCashFlow: r.netCashFlow,
    budgetUsedPct: linked ? r.budgetUsedPct : undefined,
    daysInMonth: r.daysInMonth,
    daysRemaining: r.daysRemaining,
    categoryBudgets: linked
      ? r.categories
        .filter((c) => c.budget > 0 || c.spent > 0)
        .map((c) => ({ label: c.l, budget: c.budget, spent: c.spent }))
      : undefined,
    breakdown: r.categories
      .filter((c) => c.spent > 0)
      .sort((a, b) => b.spent - a.spent)
      .map((c) => ({
        label: c.l,
        amount: c.spent,
        pct: r.monthlySpent > 0 ? Math.round((c.spent / r.monthlySpent) * 100) : 0,
        spending: isSpendingCategory(c),
      })),
    // Every transaction in the month — the report is built from the data, not
    // from whatever the list happened to have rendered. Merchant keeps its own
    // field; the exporters decide how to present it alongside the note.
    transactions: monthItems.map((t) => ({
      date: t.date,
      category: label(t.category),
      amount: t.amount,
      note: t.note || t.notes || '',
      ...(t.merchant ? { merchant: t.merchant } : {}),
      ...(t.paymentMethod ? { paymentMethod: t.paymentMethod } : {}),
    })),
  };
}

/** Describe every report and whether it currently has data — drives the hub UI. */
export function listReports(month = currentMonth()): ReportMeta[] {
  const currency = readCurrency();
  const money = (n: number) => `${currency} ${Math.round(n).toLocaleString()}`;

  const budget = buildBudgetExport(month);
  const expense = buildExpenseExport(month);

  return [
    {
      id: 'budget',
      title: 'Budget report',
      desc: 'Your 50/30/20 plan — allocations, actuals and recommendations.',
      available: !!budget,
      detail: budget ? `${budget.monthLabel} · income ${money(budget.income)}` : 'Set up a budget to generate this report.',
      href: '/tools/budget',
      accent: 'var(--blue)',
    },
    {
      id: 'expenses',
      title: 'Expense report',
      desc: 'Every transaction for the month with category breakdown and totals.',
      available: !!expense,
      detail: expense ? `${expense.monthLabel} · ${expense.txCount} transactions · ${money(expense.totalSpent)}` : 'Log expenses to generate this report.',
      href: '/tools/expenses',
      accent: 'var(--green)',
    },
  ];
}

/** True when at least one report has data — lets callers show an empty state. */
export function hasAnyReport(month = currentMonth()): boolean {
  return listReports(month).some((r) => r.available);
}

/** Export a single report. Returns false if no data or the save was canceled. */
export async function exportReport(id: ReportId, format: ExportFormat, month = currentMonth()): Promise<boolean> {
  if (id === 'budget') {
    const b = buildBudgetExport(month);
    if (!b) return false;
    return (await (format === 'csv' ? exportBudgetCsv(b)
      : format === 'xlsx' ? exportBudgetXlsx(b) : exportBudgetPdf(b))) !== false;
  }
  const e = buildExpenseExport(month);
  if (!e) return false;
  return (await (format === 'csv' ? exportExpenseCsv(e)
    : format === 'xlsx' ? exportExpenseXlsx(e) : exportExpensePdf(e))) !== false;
}

/** Export every available report in one format (used by "Export all"). */
export async function exportAllReports(format: ExportFormat, month = currentMonth()): Promise<number> {
  let n = 0;
  for (const r of listReports(month)) {
    if (r.available && (await exportReport(r.id, format, month))) n += 1;
  }
  return n;
}
