import { DEFAULT_BUDGET_INCOME } from '../lib/budgetEvidence';
import { AiMonthScope } from '../ui/AiMonthScope';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCurrency } from '../CurrencyContext';
import { getJSON, setJSON, onLocalWrite } from '../lib/storage';
import { currentMonth, monthLabel, nextMonthUnclamped, prevMonth } from '../lib/month';
import { MonthNav } from '../ui/MonthNav';
import { PageHead } from '../ui/common';
import { ResultExplainer } from '../ui/ResultExplainer';
import { Icon } from '../ui/Icon';
import { ExportMenu } from '../ui/ExportMenu';
import { DragHandle, MoveButtons } from '../ui/reorder';
import { MoneyField, PercentField } from '../ui/MoneyField';
import { useReorder } from '../../hooks/useReorder';
import { exportBudgetCsv, exportBudgetXlsx, exportBudgetPdf, type BudgetExport } from '../lib/exporters';
import { sectionActuals } from '../lib/reports';
import { roundToTotal } from '../lib/format';
import {
  computeBudget, mergedCats, newCustomCatKey, readSplit,
  cloneMonthData, emptyMonthData,
  type BudgetVals, type BudgetStore, type BudgetCat, type CatResult, type CatKey, type CustomCats,
} from '../lib/budget';
import {
  applyCatPrefs, applyIncomeConfig, loadIncome, saveIncome,
  newIncomeKey, orderSection, reorderSubset, seedIncomeAmounts, toggleKey, totalIncome,
  withSectionOrder, forgetKey, restoreKey, reinsertKey,
  type CatPrefs, type IncomeConfig, type IncomeSource,
} from '../lib/budgetCats';
import {
  loadArrangement, loadMonthCatStore, saveArrangement, saveMonthCatStore, withoutMonthEntry,
  type MonthArrangement, type MonthCatEntry,
} from '../lib/budgetCatsMonth';
import { budgetFillPct, budgetTone, TONE_COLOR, TONE_FILL, TONE_LABEL } from '../lib/budgetStatus';
import { SECTION_COLOR, SECTION_FILL } from '../lib/sectionColors';
import { BudgetSuggestions } from '../ui/BudgetSuggestions';
import { WalletDock } from '../ui/WalletDock';
import { AutoBudgetCard } from '../ui/AutoBudgetCard';
import { BudgetSmartReview } from '../ui/BudgetSmartReview';
import { ScoreCard } from '../ui/ScoreCard';
import { computePlanScore } from '../lib/score';
import { AskAiButton } from '../ui/AskAiButton';
import { loadExpenses, type ExpenseItem } from '../lib/expense';
import { BUDGET_SUGGESTIONS_ENABLED } from '../lib/featureFlags';
import { track } from '../../lib/analytics';

const SECTIONS: CatKey[] = ['needs', 'wants', 'save'];

/** Seeded income for a month that has never been opened (unchanged default). */
const DEFAULT_INCOME = DEFAULT_BUDGET_INCOME;

const SECTION_NAME: Record<CatKey, string> = { needs: 'Needs', wants: 'Wants', save: 'Savings' };

/** The id of a custom category's name field. */
const catNameId = (section: CatKey, k: string) => `bb-name-${section}-${k}`;

/** The split's total, from the same numbers `computeBudget` uses. */
function splitTotal(n: string, w: string, s: string): number {
  const p = readSplit(n, w, s);
  return p.nPct + p.wPct + p.sPct;
}

/** 110, or 100.5 — never 100.50000000000001. */
const formatPct = (n: number) => String(Math.round(n * 100) / 100);

/** Everything needed to put a deleted category back where it was. */
interface DeletedCat {
  month: string;
  section: CatKey;
  cat: BudgetCat;
  name: string;
  /** The section's category order before the delete, so it returns to its place. */
  keysBefore: string[];
  prefsBefore: CatPrefs;
  /** Its amount for the month; undefined when it had none. */
  amount: number | undefined;
}

export default function BudgetPage() {
  const { cfmt, sym, code } = useCurrency();
  const allRef = useRef<BudgetStore>(getJSON<BudgetStore>('fx_bb_data', {}));
  const [month, setMonth] = useState(currentMonth());
  /** The month writes land on. A ref so the persist callback never goes stale. */
  const monthRef = useRef(month);
  const [incomeAmt, setIncomeAmt] = useState<Record<string, number>>({});
  const [needsPct, setNeedsPct] = useState('50');
  const [wantsPct, setWantsPct] = useState('30');
  const [savePct, setSavePct] = useState('20');
  const [vals, setVals] = useState<BudgetVals>({});
  /**
   * True once the saved month is on screen. The autosave below must not run
   * before: in the first commit it would save the empty starting state (income
   * 0, no amounts) over the saved month, then the loaded one straight back, a
   * cloud save on every visit for no change.
   */
  const [hydrated, setHydrated] = useState(false);
  /**
   * The category arrangement FOR THE MONTH ON SCREEN.
   *
   * Categories used to be one account-wide list, so removing Transport to plan
   * a month you are not commuting removed it from every month you had already
   * budgeted — rewriting history and orphaning its transactions. A month now
   * owns its own arrangement, inheriting the most recent earlier month's until
   * it is edited. See lib/budgetCatsMonth.ts for the full rule.
   */
  const [arrangement, setArrangement] = useState<MonthArrangement>(
    () => loadArrangement(currentMonth()),
  );
  /**
   * The same value in a ref, and the reason is a bug this shape invites.
   *
   * Deleting a custom category writes the category list and then the
   * preferences, in two calls, in one event handler. Both halves live in ONE
   * piece of state now, so a writer that merged its patch onto the value it
   * closed over would have the second call overwrite the first — the
   * preferences update would carry the pre-delete category list with it and put
   * the deleted category straight back on screen. Merging onto the ref instead
   * makes sequential partial writes compose, which is what two separate
   * `useState` calls used to give for free.
   */
  const arrangementRef = useRef(arrangement);
  const custom = arrangement.cats;
  const prefs = arrangement.prefs;
  const [incomeCfg, setIncomeCfg] = useState<IncomeConfig>(loadIncome);
  /** Organise mode: reveals reorder / hide / archive controls without cluttering the default view. */
  const [manage, setManage] = useState(false);
  /** True while a month exists only as an intention — the planner is shown instead of the editor. */
  const [pendingStart, setPendingStart] = useState(false);
  const [notice, setNotice] = useState('');
  /**
   * The category just deleted, kept so it can be put back exactly — same
   * month, same position, same hidden/archived state and amount (M13). Only
   * the month it was deleted from can undo it.
   */
  const [deleted, setDeleted] = useState<DeletedCat | null>(null);
  /** A category name field to focus once it has rendered (m58). */
  const [focusName, setFocusName] = useState<string | null>(null);
  const [, forceMonths] = useState(0);
  const loaded = useRef(false);
  /**
   * Logged spending, read only to power the suggestions card. Budget Builder
   * never writes it; the Expense Tracker owns this key, and the `fx:write`
   * subscription keeps the two views agreeing without a reload.
   *
   * With the suggestions card switched off there is no consumer, so neither the
   * initial read nor the subscription happens — a disabled section should cost
   * the page nothing.
   */
  const [spend, setSpend] = useState<ExpenseItem[]>(loadExpenses);

  useEffect(() => {
    const off = onLocalWrite((key) => { if (key === 'fx_expenses') setSpend(loadExpenses()); });
    const refresh = (event: StorageEvent) => { if (event.key === 'fx_expenses' || event.key === null) setSpend(loadExpenses()); };
    window.addEventListener('storage', refresh);
    return () => { off(); window.removeEventListener('storage', refresh); };
  }, []);

  const cats = useMemo(() => mergedCats(custom), [custom]);
  const view = useMemo(() => applyCatPrefs(cats, prefs), [cats, prefs]);
  const incomeView = useMemo(() => applyIncomeConfig(incomeCfg), [incomeCfg]);
  const income = totalIncome(incomeAmt, incomeView.active);

  /** Announce structural changes (reorder / hide / archive) to assistive tech. */
  const say = useCallback((msg: string) => setNotice(msg), []);

  const loadMonth = useCallback((m: string) => {
    const d = allRef.current[m];
    // Load every saved amount (built-in + custom category keys) verbatim.
    const next: BudgetVals = {};
    if (d?.vals) Object.keys(d.vals).forEach((k) => { next[k] = Number(d.vals[k]) || 0; });
    setVals(next);
    setIncomeAmt(seedIncomeAmounts(d?.inc, d ? d.income : DEFAULT_INCOME));
    setNeedsPct(d && d.n !== '' && d.n != null ? d.n : '50');
    setWantsPct(d && d.w !== '' && d.w != null ? d.w : '30');
    setSavePct(d && d.s !== '' && d.s != null ? d.s : '20');
  }, []);

  // Initial load: seed current month from saved data (or defaults).
  useEffect(() => {
    loadMonth(currentMonth());
    loaded.current = true;
    setHydrated(true);
    forceMonths((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A budget set from FinatriX AI can land while this page is open. This page's
  // own autosave writes exactly what `allRef` holds, so that is ignored; any
  // other write reloads the month on screen, so the next autosave cannot put
  // the old amount back.
  useEffect(() => onLocalWrite((key, origin) => {
    if (key !== 'fx_bb_data' || origin !== 'user') return;
    const fresh = getJSON<BudgetStore>('fx_bb_data', {});
    if (JSON.stringify(fresh) === JSON.stringify(allRef.current)) return;
    allRef.current = fresh;
    loadMonth(monthRef.current);
  }), [loadMonth]);

  // Auto-persist the month being edited (mirrors bbUpdate → bbSave). A month
  // still waiting for a start choice is never written, so navigating to next
  // month doesn't silently create an empty budget.
  useEffect(() => {
    if (!loaded.current || !hydrated || pendingStart) return;
    // A split over 100% is never saved (m56): the month keeps its last split
    // that fits, and the card says why. Amounts and income still save.
    const prev = allRef.current[month];
    const keepPrev = splitTotal(needsPct, wantsPct, savePct) > 100;
    allRef.current[month] = {
      vals: { ...vals },
      income: String(income),
      n: keepPrev ? (prev?.n ?? '50') : needsPct,
      w: keepPrev ? (prev?.w ?? '30') : wantsPct,
      s: keepPrev ? (prev?.s ?? '20') : savePct,
      inc: { ...incomeAmt },
    };
    setJSON('fx_bb_data', allRef.current);
  }, [income, incomeAmt, needsPct, wantsPct, savePct, vals, month, pendingStart, hydrated]);

  const switchMonth = useCallback((target: string) => {
    // An undo belongs to the month it was made in.
    setDeleted(null);
    // The current month is already synced into allRef by the persist effect.
    const started = Object.prototype.hasOwnProperty.call(allRef.current, target);
    setPendingStart(!started && target !== currentMonth());
    setMonth(target);
    monthRef.current = target;
    // The categories belong to the month, so they are re-read with it.
    const next = loadArrangement(target);
    arrangementRef.current = next;
    setArrangement(next);
    loadMonth(target);
    forceMonths((n) => n + 1);
  }, [loadMonth]);

  /**
   * Follow the calendar. When the month rolls over while the tab is open, a
   * user sitting on what used to be "this month" is moved onto the new one —
   * but someone who navigated elsewhere is left exactly where they were.
   */
  const bootMonth = useRef(currentMonth());
  useEffect(() => {
    const check = () => {
      const cur = currentMonth();
      if (cur === bootMonth.current) return;
      const was = bootMonth.current;
      bootMonth.current = cur;
      if (month === was) switchMonth(cur);
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [month, switchMonth]);

  const r = computeBudget(
    { incomeRaw: income, needsRaw: needsPct, wantsRaw: wantsPct, saveRaw: savePct, vals },
    view.active,
  );

  /**
   * How good this budget is AS A PLAN — separate from how the month goes, which
   * the Expense Tracker scores. A plan nobody follows and a month that happened
   * to land near an arbitrary plan are different failures; one blended number
   * would hide both. See lib/score.ts.
   */
  const planScore = useMemo(
    () => computePlanScore({ budget: r, cats: view.active, vals, month, items: spend }),
    // `r` is recomputed on every render by design (the page has no submit
    // button), so the memo keys on its inputs rather than on the object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [income, needsPct, wantsPct, savePct, vals, view.active, month, spend],
  );

  /**
   * Budget Builder has no submit button — it recomputes on every keystroke — so
   * "completed" has to be derived from state rather than from an action. The
   * signal is an income plus at least one allocated category: that is the point
   * at which the split on screen describes the visitor's own money instead of
   * the seeded defaults.
   *
   * Fired at most once per mount. Without the ref this would emit on every
   * render of a filled-in budget and drown out every other event in the table.
   */
  const completed = useRef(false);
  useEffect(() => {
    if (completed.current || !loaded.current) return;
    const allocated = Object.values(vals).some((v) => Number(v) > 0);
    if (income > 0 && allocated) {
      completed.current = true;
      track('tool_completed', { tool: 'budget' });
    }
  }, [income, vals]);

  /* ── Category persistence — scoped to the month on screen ─────────────── */
  const writeArrangement = useCallback((patch: Partial<MonthCatEntry>) => {
    const next: MonthArrangement = { ...arrangementRef.current, ...patch, inheritedFrom: null };
    arrangementRef.current = next;
    setArrangement(next);
    saveArrangement(monthRef.current, { cats: next.cats, prefs: next.prefs });
  }, []);
  const updateCustom = (next: CustomCats) => writeArrangement({ cats: next });
  const updatePrefs = (next: CatPrefs) => writeArrangement({ prefs: next });

  const addCat = (section: CatKey) => {
    const k = newCustomCatKey();
    updateCustom({ ...custom, [section]: [...custom[section], { k, ic: 'other', l: 'New category', custom: true }] });
    say(`New category added to ${section === 'save' ? 'Savings' : section}.`);
    // Straight into naming it: the name box used to need another tap (m58).
    setFocusName(catNameId(section, k));
  };
  useEffect(() => {
    if (!focusName) return;
    const el = document.getElementById(focusName) as HTMLInputElement | null;
    el?.focus();
    el?.select();
    setFocusName(null);
  }, [focusName]);
  const renameCat = (section: CatKey, k: string, l: string) =>
    updateCustom({ ...custom, [section]: custom[section].map((c) => (c.k === k ? { ...c, l } : c)) });
  const removeCat = (section: CatKey, k: string, name: string) => {
    const before = arrangementRef.current;
    const cat = before.cats[section].find((c) => c.k === k);
    if (!cat) return;
    setDeleted({
      month: monthRef.current, section, cat, name,
      keysBefore: before.cats[section].map((c) => c.k),
      prefsBefore: before.prefs,
      amount: Object.prototype.hasOwnProperty.call(vals, k) ? vals[k] : undefined,
    });
    updateCustom({ ...custom, [section]: custom[section].filter((c) => c.k !== k) });
    updatePrefs(forgetKey(prefs, k));
    setVals((v) => { const n = { ...v }; delete n[k]; return n; });
    say(`${name} deleted. Undo is in the ${SECTION_NAME[section]} card.`);
  };
  /**
   * Put the deleted category back for the month it was deleted from. The
   * month's arrangement is what `loadCatViewFor(month)` reads, and its spending
   * was never rewritten, so once the key is back every entry resolves to it
   * again through `migrateCategory` — nothing is left "Uncategorised".
   */
  const undoDelete = () => {
    const d = deleted;
    if (!d || d.month !== monthRef.current) return;
    const now = arrangementRef.current;
    const byKey = new Map(now.cats[d.section].map((c) => [c.k, c]));
    byKey.set(d.cat.k, d.cat);
    const keys = reinsertKey(now.cats[d.section].map((c) => c.k), d.keysBefore, d.cat.k);
    writeArrangement({
      cats: { ...now.cats, [d.section]: keys.map((key) => byKey.get(key)!) },
      prefs: restoreKey(now.prefs, d.prefsBefore, d.cat.k),
    });
    if (d.amount !== undefined) setVals((v) => ({ ...v, [d.cat.k]: d.amount! }));
    setDeleted(null);
    say(`${d.name} restored.`);
    setFocusName(catNameId(d.section, d.cat.k));
  };

  /** Full ordered key list for a section (visible + hidden) — what order persists. */
  const sectionKeys = useCallback(
    (section: CatKey) => orderSection(cats[section], prefs.order[section]).map((c) => c.k),
    [cats, prefs.order],
  );

  const moveCat = (section: CatKey, name: string) => (from: number, to: number) => {
    const full = sectionKeys(section);
    // Only non-archived rows are on screen, so the move applies to that subset
    // while archived categories stay pinned to their stored positions.
    const next = reorderSubset(full, (k) => !prefs.archived.includes(k), from, to);
    if (next === full) return;
    updatePrefs(withSectionOrder(prefs, section, next));
    say(`${name} moved to position ${to + 1}.`);
  };

  const toggleHidden = (k: string, name: string) => {
    const hiding = !prefs.hidden.includes(k);
    updatePrefs({ ...prefs, hidden: toggleKey(prefs.hidden, k) });
    say(hiding ? `${name} hidden. It still counts toward your totals.` : `${name} shown again.`);
  };
  const toggleArchived = (k: string, name: string) => {
    const archiving = !prefs.archived.includes(k);
    updatePrefs({
      ...prefs,
      archived: toggleKey(prefs.archived, k),
      hidden: archiving ? prefs.hidden.filter((x) => x !== k) : prefs.hidden,
    });
    say(archiving
      ? `${name} archived. Its amounts are kept but no longer counted.`
      : `${name} restored and counting again.`);
  };

  /* ── Income persistence ───────────────────────────────────────────────── */
  const updateIncomeCfg = (next: IncomeConfig) => { setIncomeCfg(next); saveIncome(next); };

  const addIncomeSource = () => {
    updateIncomeCfg({
      ...incomeCfg,
      sources: [...incomeCfg.sources, { k: newIncomeKey(), l: 'New income source', ic: 'dollar', custom: true }],
    });
    say('New income source added.');
  };
  const renameIncomeSource = (k: string, l: string) =>
    updateIncomeCfg({ ...incomeCfg, sources: incomeCfg.sources.map((s) => (s.k === k ? { ...s, l } : s)) });
  const removeIncomeSource = (k: string, name: string) => {
    updateIncomeCfg({
      ...incomeCfg,
      sources: incomeCfg.sources.filter((s) => s.k !== k),
      hidden: incomeCfg.hidden.filter((x) => x !== k),
      archived: incomeCfg.archived.filter((x) => x !== k),
    });
    setIncomeAmt((a) => { const n = { ...a }; delete n[k]; return n; });
    say(`${name} deleted.`);
  };
  const moveIncomeSource = (name: string) => (from: number, to: number) => {
    const full = incomeCfg.sources.map((s) => s.k);
    const next = reorderSubset(full, (k) => !incomeCfg.archived.includes(k), from, to);
    if (next === full) return;
    const byKey = new Map(incomeCfg.sources.map((s) => [s.k, s]));
    updateIncomeCfg({ ...incomeCfg, sources: next.map((k) => byKey.get(k)!) });
    say(`${name} moved to position ${to + 1}.`);
  };
  const toggleIncomeHidden = (k: string, name: string) => {
    const hiding = !incomeCfg.hidden.includes(k);
    updateIncomeCfg({ ...incomeCfg, hidden: toggleKey(incomeCfg.hidden, k) });
    say(hiding ? `${name} hidden. It still counts toward income.` : `${name} shown again.`);
  };
  const toggleIncomeArchived = (k: string, name: string) => {
    const archiving = !incomeCfg.archived.includes(k);
    updateIncomeCfg({
      ...incomeCfg,
      archived: toggleKey(incomeCfg.archived, k),
      hidden: archiving ? incomeCfg.hidden.filter((x) => x !== k) : incomeCfg.hidden,
    });
    say(archiving ? `${name} archived and no longer counted.` : `${name} restored and counting again.`);
  };

  /* ── Month planning ───────────────────────────────────────────────────── */
  const cur = currentMonth();
  const nextM = nextMonthUnclamped(cur);
  /**
   * How far ahead a budget can be planned: twelve months.
   *
   * It used to be exactly one. The next arrow stopped at `nextM`, so "plan next
   * month" worked and "plan the month after" was unreachable — there was no
   * control anywhere on the page that reached it. A year is the span an annual
   * plan actually covers, and it matches the Expense Tracker's own horizon so
   * a month you scheduled a spend into is a month you can also budget.
   */
  const planningHorizon = (() => {
    let m = cur;
    for (let i = 0; i < 12; i += 1) m = nextMonthUnclamped(m);
    return m;
  })();
  const monthSet = new Set(Object.keys(allRef.current));
  monthSet.add(cur);
  // The month being viewed is always a chip, started or not — otherwise the
  // one you are standing on is missing from the row you navigate with.
  monthSet.add(month);
  const months = [...monthSet].sort();
  /** A future month that has been started, and can therefore be discarded. */
  const canDeletePlan = month > cur && !pendingStart
    && Object.prototype.hasOwnProperty.call(allRef.current, month);

  /** Never overwrite: a start choice only ever writes a month that has none. */
  const startMonth = (mode: 'current' | 'previous' | 'empty') => {
    const source = mode === 'current' ? allRef.current[cur]
      : mode === 'previous' ? allRef.current[prevMonth(month)]
        : undefined;
    const data = mode === 'empty' ? emptyMonthData() : cloneMonthData(source);
    allRef.current[month] = data;
    setJSON('fx_bb_data', allRef.current);
    setPendingStart(false);
    loadMonth(month);
    forceMonths((n) => n + 1);
    say(mode === 'empty'
      ? `${monthLabel(month)} started from scratch.`
      : `${monthLabel(month)} created from ${mode === 'current' ? monthLabel(cur) : monthLabel(prevMonth(month))}.`);
  };

  /**
   * Discard a plan for a month that has not started.
   *
   * Deliberately restricted to FUTURE months. A past or current month is a
   * record of what was actually planned, and the tracker's figures, the
   * wallet's carry-over and the scores are all read against it — deleting one
   * would not be tidying up, it would be rewriting history. A month that has
   * not begun has no history to rewrite.
   *
   * The month's own category arrangement goes with it, so the month returns to
   * inheriting rather than keeping a list nothing is budgeted under.
   */
  const deletePlan = () => {
    if (!canDeletePlan) return;
    delete allRef.current[month];
    setJSON('fx_bb_data', allRef.current);
    saveMonthCatStore(withoutMonthEntry(loadMonthCatStore(), month));
    const next = loadArrangement(month);
    arrangementRef.current = next;
    setArrangement(next);
    setPendingStart(true);
    loadMonth(month);
    forceMonths((n) => n + 1);
    say(`${monthLabel(month)} plan deleted. Nothing else changed.`);
  };

  const setVal = (k: string, amount: number) =>
    setVals((v) => ({ ...v, [k]: Math.max(0, amount) }));
  /**
   * The one path by which a suggestion becomes a budget. It is only ever
   * reached from an explicit Accept/Apply press on that category's row.
   */
  const applySuggestion = useCallback((k: string, amount: number) => {
    setVals((v) => ({ ...v, [k]: Math.max(0, amount) }));
  }, []);
  const setIncomeVal = (k: string, amount: number) =>
    setIncomeAmt((v) => ({ ...v, [k]: Math.max(0, amount) }));

  const buildExport = (): BudgetExport => {
    const actual = sectionActuals(month, spend, view.active);
    return {
    monthLabel: monthLabel(month),
    currency: code,
    income: r.income,
    incomeRows: incomeView.active
      .map((s) => ({ label: s.l, amount: incomeAmt[s.k] || 0 }))
      .filter((row) => row.amount > 0),
    needs: { pct: r.nPct, limit: r.nL, allocated: r.nT, actual: actual.needs },
    wants: { pct: r.wPct, limit: r.wL, allocated: r.wT, actual: actual.wants },
    save: { pct: r.sPct, limit: r.sL, allocated: r.sT, actual: actual.save },
    rows: [
      ...view.active.needs.map((c) => ({ group: 'Needs', label: c.l, amount: vals[c.k] || 0 })),
      ...view.active.wants.map((c) => ({ group: 'Wants', label: c.l, amount: vals[c.k] || 0 })),
      ...view.active.save.map((c) => ({ group: 'Savings', label: c.l, amount: vals[c.k] || 0 })),
    ],
    spent: r.spent, free: r.free, pos: r.pos, savePct: r.savePct, allocatedPct: r.allocatedPct,
    tips: r.tips.map((t) => `${t[1]}: ${t[2]}`),
    };
  };

  /**
   * The three limits as shown: rounded so they add up to the income shown
   * (m57). Display only — `r.nL` etc. are what everything else reads.
   */
  const [nShown, wShown, sShown] = roundToTotal([r.nL, r.wL, r.sL]);
  const shownLimit: Record<CatKey, number> = { needs: nShown, wants: wShown, save: sShown };
  const splitSum = r.nPct + r.wPct + r.sPct;
  const splitOver = splitSum > 100;

  const sectionLabel: Record<CatKey, string> = {
    needs: `Needs · ${r.nPct}%`,
    wants: `Wants · ${r.wPct}%`,
    save: `Savings & investments · ${r.sPct}%`,
  };

  return (
    <AiMonthScope month={month}>
    <div className="fx-page">
      <style>{BUDGET_STYLES}</style>

      <PageHead
        chip="Budget Builder"
        chipColor="var(--blue)"
       
        icon="budget"
        title="The 50/30/20 rule, made effortless."
      >
        Add every income you receive, then plan what you spend. We'll show you exactly
        where you stand against the classic Needs / Wants / Savings split — this month or the next.
      </PageHead>

      {/* One polite live region for every structural change on the page. */}
      <div role="status" aria-live="polite" className="fx-sr-only">{notice}</div>

      <div className="bb-monthbar">
        <div className="fx-seg" role="group" aria-label="Budget period" data-tour="budget-period">
          <button type="button" className={month === cur ? 'on' : ''} aria-pressed={month === cur}
            onClick={() => switchMonth(cur)}>This month</button>
          <button type="button" className={month === nextM ? 'on' : ''} aria-pressed={month === nextM}
            onClick={() => switchMonth(nextM)}>Next month</button>
        </div>
        {/* Only ever offered for a month that has not started — see deletePlan. */}
        {canDeletePlan && (
          <button
            type="button"
            className="btn btn-ghost btn-sm bb-delplan"
            onClick={deletePlan}
          >
            <Icon name="trash" size={14} />
            Delete {monthLabel(month)} plan
          </button>
        )}
        <ExportMenu
          source="budget"
          tour="budget-export"
          label="Export budget"
          onCsv={() => exportBudgetCsv(buildExport())}
          onXlsx={() => exportBudgetXlsx(buildExport())}
          onPdf={() => exportBudgetPdf(buildExport())}
        />
      </div>

      {/* Categories belong to the month. Saying which month this list came from
          is what stops "I deleted Transport and it came back" — it did not come
          back; this is a different month, still inheriting the arrangement it
          was last given. Only shown when it is actually inherited. */}
      {!pendingStart && arrangement.inheritedFrom && (
        <p className="bb-inherit">
          <Icon name="layers" size={13} aria-hidden="true" />
          <span>
            Categories carried forward from <b>{monthLabel(arrangement.inheritedFrom)}</b>. Add or
            remove any of them and the change applies to {monthLabel(month)} only — earlier months
            keep the plan you already made.
          </span>
        </p>
      )}

      <div style={{ marginBottom: 14 }} data-tour="budget-months">
        <MonthNav
          activeMonth={month}
          months={months}
          onSwitch={switchMonth}
          pastNote="Viewing past month"
          pastColor="var(--gold)"
          maxMonth={planningHorizon}
          futureNote="Planning ahead"
          futureColor="var(--blue)"
        />
      </div>

      {/* The three figures that say whether the plan is finished. They sat at
          the foot of a long page; on a phone this strip follows the scroll so
          they stay in view while categories are edited. Display only — the
          same `computeBudget` result the totals card below reads. */}
      {!pendingStart && (
        <div className="bb-sticky" role="group" aria-label="Budget summary" data-tour="budget-summary">
          <span>Income <b>{cfmt(r.income)}</b></span>
          <span>Allocated <b>{cfmt(r.spent)}</b></span>
          <span className={r.pos ? undefined : 'is-over'}>{r.pos ? 'Left' : 'Over by'} <b>{cfmt(Math.abs(r.free))}</b></span>
        </div>
      )}

      {pendingStart ? (
        <StartMonthCard
          month={month}
          hasCurrent={!!allRef.current[cur] && month !== cur}
          // Planning next month makes "previous" and "current" the same month —
          // offering both would be two buttons that do the identical thing.
          hasPrevious={!!allRef.current[prevMonth(month)] && prevMonth(month) !== cur}
          previousLabel={monthLabel(prevMonth(month))}
          currentLabel={monthLabel(cur)}
          onStart={startMonth}
        />
      ) : (
        <>
          <IncomeCard
            sources={manage ? incomeView.active : incomeView.visible}
            archived={incomeView.archived}
            hiddenKeys={incomeCfg.hidden}
            amounts={incomeAmt}
            total={income}
            manage={manage}
            cfmt={cfmt}
            sym={sym}
            onToggleManage={() => setManage((m) => !m)}
            onAmount={setIncomeVal}
            onAdd={addIncomeSource}
            onRename={renameIncomeSource}
            onRemove={removeIncomeSource}
            onMove={moveIncomeSource}
            onHide={toggleIncomeHidden}
            onArchive={toggleIncomeArchived}
          />

          <div className="card" data-tour="budget-split">
            <div className="bb-cardhd">
              <div className="bb-cardtitle">Your budget split</div>
              <span className="pill pill-mute">Recommended: 50 / 30 / 20</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 14 }}>
              <PctInput label="Needs %" color="var(--blue)" value={needsPct} onChange={setNeedsPct} id="bb-pct-needs" invalid={splitOver} />
              <PctInput label="Wants %" color="var(--wants)" value={wantsPct} onChange={setWantsPct} id="bb-pct-wants" invalid={splitOver} />
              <PctInput label="Save %" color="var(--green)" value={savePct} onChange={setSavePct} id="bb-pct-save" invalid={splitOver} />
            </div>
            {/* Polite, so it is read once typing settles rather than on every key. */}
            <div role="status" id="bb-split-msg" className="bb-splitmsg">
              {splitOver
                ? <>Needs, Wants and Save add up to {formatPct(splitSum)}%. Bring them down to 100% — this split is not saved until it fits.</>
                : r.splitWarn ? 'Percentages must add up to 100%' : null}
            </div>
            <div className="seg-bar">
              <div className="seg" style={{ width: `${r.nPctV}%`, background: SECTION_FILL.needs }} />
              <div className="seg" style={{ width: `${r.wPctV}%`, background: SECTION_FILL.wants }} />
              <div className="seg" style={{ width: `${r.sPctV}%`, background: SECTION_FILL.save }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink2)' }}>
              <span>Needs <b>{cfmt(nShown)}</b></span>
              <span>Wants <b>{cfmt(wShown)}</b></span>
              <span>Save <b>{cfmt(sShown)}</b></span>
            </div>
          </div>

          <BudgetSmartReview
            key={month}
            month={month}
            input={{ incomeRaw: income, needsRaw: needsPct, wantsRaw: wantsPct, saveRaw: savePct, vals }}
            cats={view.active}
            items={spend}
            cfmt={cfmt}
            onApply={setVals}
            onAnnounce={say}
            onReview={(section, key) => {
              setManage(true);
              requestAnimationFrame(() => document.getElementById(`bb-amt-${section}-${key}`)?.focus());
            }}
          />

          {/* Divide each envelope across its categories, from history. Reads the
              percentages set above and never proposes its own — see
              ui/AutoBudgetCard.tsx for why that division of labour matters. */}
          <AutoBudgetCard
            items={spend}
            cats={view.active}
            month={month}
            envelopes={{ needs: r.nL, wants: r.wL, save: r.sL }}
            vals={vals}
            cfmt={cfmt}
            onApply={applySuggestion}
            onAnnounce={say}
          />

          {/* Recommendations from logged spending. Renders nothing until there
              is history to argue from, and never writes a value on its own.
              Temporarily switched off — see BUDGET_SUGGESTIONS_ENABLED. */}
          {BUDGET_SUGGESTIONS_ENABLED && (
            <BudgetSuggestions
              items={spend}
              cats={view.active}
              vals={vals}
              month={month}
              cfmt={cfmt}
              sym={sym}
              onApply={applySuggestion}
              onAnnounce={say}
            />
          )}

          {SECTIONS.map((section) => (
            <CategoryCard
              key={section}
              catKey={section}
              label={sectionLabel[section]}
              color={SECTION_COLOR[section]}
              items={manage ? view.active[section] : view.visible[section]}
              res={r.cats[section]}
              limitShown={shownLimit[section]}
              vals={vals}
              setVal={setVal}
              cfmt={cfmt}
              sym={sym}
              manage={manage}
              hiddenKeys={prefs.hidden}
              hiddenCount={view.hidden.filter((c) => c.section === section).length}
              archived={view.archived.filter((c) => c.section === section)}
              onToggleManage={() => { setManage((m) => !m); setDeleted(null); }}
              onAdd={() => addCat(section)}
              onRename={renameCat}
              onRemove={removeCat}
              onMove={moveCat}
              onHide={toggleHidden}
              onArchive={toggleArchived}
              undo={deleted && deleted.section === section && deleted.month === month ? deleted.name : null}
              onUndo={undoDelete}
            />
          ))}

          <div
            className="card result-hero-anim"
            data-tour="budget-verdict"
            style={{ background: r.pos ? 'rgba(29,125,70,.05)' : 'rgba(215,0,21,.04)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>{r.pos ? 'Unallocated' : 'Over budget by'}</div>
              <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.02em', color: r.pos ? 'var(--green)' : 'var(--red)' }}>
                {cfmt(Math.abs(r.free))}
              </div>
            </div>
            <div className="note" style={{ marginTop: 6 }}>
              Allocated {cfmt(r.spent)} of {cfmt(r.income)} ({r.allocatedPct}%) · Actual savings rate:{' '}
              <b style={{ color: 'var(--ink)' }}>{r.savePct}%</b>
            </div>
            {/* The plan is the obvious thing to ask about once you can see how
                it landed, so the question lives next to the verdict. */}
            <div style={{ marginTop: 10 }}>
              <AskAiButton focus={{ kind: 'budget' }} size="md" />
            </div>
          </div>

          <ScoreCard
            tour="budget-score"
            title="Plan score"
            caption={`How well this budget for ${monthLabel(month)} is built`}
            result={planScore}
            focus={{
              kind: 'score', scope: 'plan',
              score: planScore.score, grade: planScore.gradeLabel, summary: planScore.headline,
            }}
          />

          {r.tips.length > 0 && (
            <div className="card" data-tour="budget-insights">
              <div className="bb-cardtitle" style={{ marginBottom: 12 }}>Insights</div>
              {r.tips.map((t, i) => (
                <div className={`tip tip-${t[0]}`} key={i}>
                  <b>{t[1]}</b>
                  {t[2]}
                </div>
              ))}
            </div>
          )}
          <ResultExplainer
            tour="budget-explainer"
            toolId="budget"
            inputs={[
              { label: 'Month', value: monthLabel(month) },
              { label: 'Take-home income', value: cfmt(r.income) },
              { label: 'Allocated across categories', value: cfmt(r.spent) },
            ]}
            assumptions={[
              { label: 'Needs target', value: `${r.nPct}% — ${cfmt(r.nT)}` },
              { label: 'Wants target', value: `${r.wPct}% — ${cfmt(r.wT)}` },
              { label: 'Savings target', value: `${r.sPct}% — ${cfmt(r.sT)}` },
            ]}
            meaning={
              <>
                You have allocated {r.allocatedPct}% of {cfmt(r.income)}, which leaves{' '}
                {r.pos
                  ? <>{cfmt(r.free)} unassigned. Money with no job attached is the money that goes
                      missing, so the useful question is which category it belongs in — not whether to
                      spend it.</>
                  : <>this plan {cfmt(Math.abs(r.free))} short of the income it has to fit inside. Something
                      here has to come down before the month starts, or it will come down on its own later.</>}{' '}
                The plan puts {r.savePct}% towards savings against a {r.sPct}% target
                {r.savePct >= r.sPct
                  ? ', which clears it.'
                  : `, ${cfmt(Math.max(0, r.sT - (r.income * r.savePct) / 100))} short of it.`}{' '}
                This is a plan, not a record — what you actually spend is the thing to compare it against.
              </>
            }
          />
        </>
      )}

      {/* The year's carry-over. It reads the same store this page writes, so
          it is never stale. Docked on wider screens; on a phone a button here. */}
      <WalletDock items={spend} cats={view.active} budgetStore={allRef.current} month={month} />
      {/* No footer of its own: ToolEducation, below the page, carries it (m133). */}
    </div>
    </AiMonthScope>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Month planning
   ═══════════════════════════════════════════════════════════════════════════ */

function StartMonthCard({
  month, hasCurrent, hasPrevious, currentLabel, previousLabel, onStart,
}: {
  month: string;
  hasCurrent: boolean;
  hasPrevious: boolean;
  currentLabel: string;
  previousLabel: string;
  onStart: (mode: 'current' | 'previous' | 'empty') => void;
}) {
  const options: Array<{ mode: 'current' | 'previous' | 'empty'; title: string; desc: string; show: boolean }> = [
    {
      mode: 'current', show: hasCurrent,
      title: `Duplicate ${currentLabel}`,
      desc: 'Copy this month’s income and allocations as a starting point.',
    },
    {
      mode: 'previous', show: hasPrevious,
      title: `Duplicate ${previousLabel}`,
      desc: 'Copy the month before this one — useful for a repeating plan.',
    },
    { mode: 'empty', show: true, title: 'Start empty', desc: 'A blank 50 / 30 / 20 plan with nothing filled in.' },
  ];

  return (
    <div className="card" data-tour="budget-start">
      <div className="bb-cardtitle is-section" style={{ marginBottom: 4 }}>Plan {monthLabel(month)}</div>
      <p className="note" style={{ marginBottom: 14 }}>
        Nothing is budgeted for this month yet. Choose how to start — your other months stay exactly as they are.
      </p>
      <div role="group" aria-label={`How to start ${monthLabel(month)}`}>
        {options.filter((o) => o.show).map((o) => (
          <button key={o.mode} type="button" className="opt-card bb-opt" onClick={() => onStart(o.mode)}>
            <span className="ol">{o.title}</span>
            <span className="od">{o.desc}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Income
   ═══════════════════════════════════════════════════════════════════════════ */

function IncomeCard({
  sources, archived, hiddenKeys, amounts, total, manage, cfmt, sym,
  onToggleManage, onAmount, onAdd, onRename, onRemove, onMove, onHide, onArchive,
}: {
  sources: IncomeSource[];
  archived: IncomeSource[];
  hiddenKeys: string[];
  amounts: Record<string, number>;
  total: number;
  manage: boolean;
  cfmt: (n: number) => string;
  sym: string;
  onToggleManage: () => void;
  onAmount: (k: string, amount: number) => void;
  onAdd: () => void;
  onRename: (k: string, l: string) => void;
  onRemove: (k: string, name: string) => void;
  onMove: (name: string) => (from: number, to: number) => void;
  onHide: (k: string, name: string) => void;
  onArchive: (k: string, name: string) => void;
}) {
  // The mover resolves the moved item's name itself, so drag and the keyboard
  // buttons announce the same thing without threading state through the drag.
  const move = useCallback((from: number, to: number) => {
    onMove(sources[from]?.l.trim() || 'Income source')(from, to);
  }, [sources, onMove]);
  const reorder = useReorder(move);

  // Most people have one or two income sources, and the page listed eight rows
  // of zeros. Sources with no amount fold away behind a toggle. The row being
  // edited never folds, so clearing a field does not remove it from under the
  // cursor; custom sources always show, and with nothing entered yet the full
  // list does.
  const [showEmpty, setShowEmpty] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const filled = (s: IncomeSource) => (amounts[s.k] ?? 0) > 0;
  const anyFilled = sources.some(filled);
  const folded = (s: IncomeSource) => !manage && !showEmpty && anyFilled && !s.custom && !filled(s) && focusKey !== s.k;
  const foldedCount = sources.filter(folded).length;

  return (
    <div className="card" data-tour="budget-income">
      <div className="bb-cardhd">
        <div>
          <div className="bb-cardtitle">Monthly income</div>
          <div className="note">Add every source you receive — salary, rent, dividends, anything.</div>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" aria-pressed={manage} onClick={onToggleManage} data-tour="budget-organise">
          {manage ? 'Done' : 'Organise'}
        </button>
      </div>

      <div className="bb-total">
        <span className="bb-total-l">Monthly take-home income</span>
        <output className="bb-total-v" aria-label="Total monthly take-home income">{cfmt(total)}</output>
      </div>

      <div>
        {sources.map((s, i) => {
          if (folded(s)) return null;
          const name = s.l.trim() || 'Untitled source';
          const hidden = hiddenKeys.includes(s.k);
          const amountId = `bb-inc-${s.k}`;
          return (
            <div
              key={s.k}
              className={`row-line bb-row${hidden ? ' is-hidden' : ''}${manage ? reorder.rowClass(i) : ''}`}
              onFocus={() => setFocusKey(s.k)}
              onBlur={() => setFocusKey((k) => (k === s.k ? null : k))}
              {...(manage ? reorder.rowProps(i) : {})}
            >
              {manage && <DragHandle label={`Drag to reorder ${name}`} />}
              <span style={{ width: 24, textAlign: 'center', flexShrink: 0 }} aria-hidden="true">
                <Icon name={s.ic} size={17} />
              </span>
              {s.custom ? (
                <input
                  className="fi-sm bb-name"
                  type="text"
                  aria-label={`${name} — source name`}
                  value={s.l}
                  onChange={(e) => onRename(s.k, e.target.value)}
                />
              ) : (
                <label htmlFor={amountId} className="bb-label">{s.l}</label>
              )}
              {hidden && <span className="bb-badge">Hidden</span>}
              <MoneyField
                id={amountId}
                className="fi-sm"
                sym={sym}
                ariaLabel={`${name} amount (${sym})`}
                value={amounts[s.k] ?? 0}
                onCommit={(v) => onAmount(s.k, v)}
              />
              {manage && (
                <span className="bb-actions">
                  <MoveButtons index={i} count={sources.length} name={name} onMove={move} />
                  <RowAction label={hidden ? `Show ${name}` : `Hide ${name}`} onClick={() => onHide(s.k, name)}>
                    {hidden ? 'Show' : 'Hide'}
                  </RowAction>
                  <RowAction label={`Archive ${name}`} onClick={() => onArchive(s.k, name)}>Archive</RowAction>
                  {s.custom && (
                    <RowAction danger label={`Delete ${name}`} onClick={() => onRemove(s.k, name)}>Delete</RowAction>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {(foldedCount > 0 || (showEmpty && anyFilled && !manage)) && (
        <button type="button" className="bb-add" aria-expanded={showEmpty} onClick={() => setShowEmpty((v) => !v)}>
          {showEmpty ? 'Hide sources with no amount' : `Show ${foldedCount} more source${foldedCount === 1 ? '' : 's'}`}
        </button>
      )}
      <button type="button" className="bb-add" onClick={onAdd}>+ Add income source</button>

      {archived.length > 0 && (
        <ArchivedList
          items={archived.map((s) => ({ k: s.k, l: s.l, ic: s.ic }))}
          onRestore={(k, name) => onArchive(k, name)}
          note="Archived sources keep their saved amounts but are not counted."
        />
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Categories
   ═══════════════════════════════════════════════════════════════════════════ */

function CategoryCard({
  catKey, label, color, items, res, limitShown, vals, setVal, cfmt, sym, manage, hiddenKeys, hiddenCount,
  archived, onToggleManage, onAdd, onRename, onRemove, onMove, onHide, onArchive, undo, onUndo,
}: {
  catKey: CatKey; label: string; color: string; items: BudgetCat[]; res: CatResult;
  /** The limit as displayed, rounded to add up with the other two (m57). */
  limitShown: number;
  /** Name of the category just deleted from this card, while it can be undone. */
  undo: string | null;
  onUndo: () => void;
  vals: BudgetVals; setVal: (k: string, amount: number) => void; cfmt: (n: number) => string; sym: string;
  manage: boolean; hiddenKeys: string[]; hiddenCount: number;
  archived: Array<BudgetCat & { section: CatKey }>;
  onToggleManage: () => void;
  onAdd: () => void;
  onRename: (section: CatKey, k: string, l: string) => void;
  onRemove: (section: CatKey, k: string, name: string) => void;
  onMove: (section: CatKey, name: string) => (from: number, to: number) => void;
  onHide: (k: string, name: string) => void;
  onArchive: (k: string, name: string) => void;
}) {
  const move = useCallback((from: number, to: number) => {
    onMove(catKey, items[from]?.l.trim() || 'Category')(from, to);
  }, [items, catKey, onMove]);
  const reorder = useReorder(move);
  /**
   * The row asking "Delete X?" (M13). Deleting used to happen on the first
   * tap. Focus moves to the safe choice; after a delete it moves to Undo, so
   * a keyboard user is never left on a button that no longer exists.
   */
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmKey) keepRef.current?.focus(); }, [confirmKey]);
  useEffect(() => { if (undo) undoRef.current?.focus(); }, [undo]);
  if (confirmKey && !manage) setConfirmKey(null);

  const tone = budgetTone(res.limit, res.total);
  const pill =
    res.limit <= 0
      ? { cls: 'pill pill-mute', text: 'No budget' }
      : res.total === 0
        ? { cls: 'pill pill-mute', text: 'Not filled' }
        : tone === 'over'
          ? { cls: 'pill pill-bad', text: `Over by ${cfmt(res.overBy)}` }
          : { cls: 'pill', text: TONE_LABEL[tone] };
  const pillStyle = res.limit > 0 && res.total > 0 && tone !== 'over'
    ? { background: `color-mix(in srgb, ${TONE_COLOR[tone]} 14%, transparent)`, color: TONE_COLOR[tone] }
    : undefined;

  const fill = budgetFillPct(res.limit, res.total);
  const barColor = TONE_FILL[tone];

  return (
    <div className="card" data-tour={catKey === 'needs' ? 'budget-categories' : undefined}>
      <div className="bb-cardhd">
        <div className="bb-cardtitle is-section" style={{ color }}>{label}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className={pill.cls} style={pillStyle}>{pill.text}</span>
          <button type="button" className="btn btn-ghost btn-sm" aria-pressed={manage} onClick={onToggleManage}>
            {manage ? 'Done' : 'Organise'}
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--ink2)', marginBottom: 5 }}>
        <span>{cfmt(res.total)} used</span>
        <span>limit {cfmt(limitShown)}</span>
      </div>
      {/* `aria-valuetext` says what the value IS; `aria-label` says what the
          bar is FOR. A progressbar with only the former is announced as a bare
          figure with no subject — "₹0 of ₹25,000, On track" with nothing
          saying which group that describes. WCAG 4.1.2, and caught by axe. */}
      <div
        className="bar"
        role="progressbar"
        aria-label={`${label} budget`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill)}
        aria-valuetext={`${cfmt(res.total)} of ${cfmt(limitShown)} — ${TONE_LABEL[tone]}`}
      >
        <div className="bar-fill" style={{ width: `${fill}%`, background: barColor }} />
      </div>
      <div className="hr" />

      {!manage && hiddenCount > 0 && (
        <p className="note" style={{ marginBottom: 8 }}>
          {hiddenCount} hidden {hiddenCount === 1 ? 'category is' : 'categories are'} still counted — choose
          {' '}<b>Organise</b> to see them.
        </p>
      )}

      <div>
        {items.map((c, i) => {
          // Every amount field needs its own accessible name: the visible
          // category label sits in a sibling node (or, for custom rows, in an
          // editable input), so without this the whole column was announced as
          // a row of unnamed spinbuttons.
          const amountId = `bb-amt-${catKey}-${c.k}`;
          const name = c.l.trim() || 'Untitled category';
          const hidden = hiddenKeys.includes(c.k);
          return (
            <div
              className={`row-line bb-row${hidden ? ' is-hidden' : ''}${manage ? reorder.rowClass(i) : ''}`}
              key={c.k}
              data-cat={catKey}
              {...(manage ? reorder.rowProps(i) : {})}
            >
              {manage && <DragHandle label={`Drag to reorder ${name}`} />}
              <div style={{ fontSize: 18, width: 28, textAlign: 'center', flexShrink: 0 }} aria-hidden="true">
                <Icon name={c.ic} size={18} />
              </div>
              {c.custom ? (
                <input
                  id={catNameId(catKey, c.k)}
                  className="fi-sm bb-name"
                  type="text"
                  aria-label={`${name} — category name`}
                  value={c.l}
                  onChange={(e) => onRename(catKey, c.k, e.target.value)}
                />
              ) : (
                // A real label, so tapping the category name focuses its amount.
                <label htmlFor={amountId} className="bb-label">{c.l}</label>
              )}
              {hidden && <span className="bb-badge">Hidden</span>}
              <MoneyField
                id={amountId}
                className="fi-sm"
                sym={sym}
                ariaLabel={`${name} amount (${sym})`}
                value={vals[c.k] ?? 0}
                onCommit={(v) => setVal(c.k, v)}
              />
              {manage && confirmKey === c.k && (
                <span className="bb-actions bb-confirm" role="group" aria-label={`Delete ${name}?`}>
                  <span className="bb-confirm-q">Delete {name}? Its spending will show as Uncategorised.</span>
                  <button type="button" className="bb-act danger" aria-label={`Delete ${name}`}
                    onClick={() => { setConfirmKey(null); onRemove(catKey, c.k, name); }}>
                    Delete
                  </button>
                  <button ref={keepRef} type="button" className="bb-act" aria-label={`Keep ${name}`} onClick={() => setConfirmKey(null)}>Keep</button>
                </span>
              )}
              {manage && confirmKey !== c.k && (
                <span className="bb-actions">
                  <MoveButtons index={i} count={items.length} name={name} onMove={move} />
                  <RowAction label={hidden ? `Show ${name}` : `Hide ${name}`} onClick={() => onHide(c.k, name)}>
                    {hidden ? 'Show' : 'Hide'}
                  </RowAction>
                  <RowAction label={`Archive ${name}`} onClick={() => onArchive(c.k, name)}>Archive</RowAction>
                  {c.custom && (
                    <RowAction danger label={`Delete ${name}`} onClick={() => setConfirmKey(c.k)}>Delete</RowAction>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {undo && (
        <div className="bb-undo">
          <span>{undo} deleted.</span>
          <button ref={undoRef} type="button" className="bb-act" aria-label={`Undo deleting ${undo}`} onClick={onUndo}>Undo</button>
        </div>
      )}

      <button type="button" className="bb-add" onClick={onAdd}>+ Add Category</button>

      {archived.length > 0 && (
        <ArchivedList
          items={archived}
          onRestore={(k, name) => onArchive(k, name)}
          note="Archived categories keep their saved amounts but are not counted."
        />
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Shared bits
   ═══════════════════════════════════════════════════════════════════════════ */

function RowAction({
  label, onClick, danger, children,
}: {
  label: string; onClick: () => void; danger?: boolean; children: React.ReactNode;
}) {
  return (
    <button type="button" className={`bb-act${danger ? ' danger' : ''}`} aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function ArchivedList({
  items, onRestore, note,
}: {
  items: Array<{ k: string; l: string; ic: BudgetCat['ic'] }>;
  onRestore: (k: string, name: string) => void;
  note: string;
}) {
  return (
    <details className="bb-archived">
      <summary>Archived ({items.length})</summary>
      <p className="note" style={{ margin: '6px 0 8px' }}>{note}</p>
      {items.map((c) => {
        const name = c.l.trim() || 'Untitled';
        return (
          <div className="bb-arow" key={c.k}>
            <Icon name={c.ic} size={15} style={{ color: 'var(--ink3)' }} />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
            <button type="button" className="bb-act" aria-label={`Restore ${name}`} onClick={() => onRestore(c.k, name)}>
              Restore
            </button>
          </div>
        );
      })}
    </details>
  );
}

function PctInput({ label, color, value, onChange, id, invalid }: {
  label: string; color: string; value: string; onChange: (v: string) => void; id: string; invalid: boolean;
}) {
  return (
    <div>
      <label className="fl" htmlFor={id} style={{ color }}>{label}</label>
      <PercentField
        className="fi bb-pct"
        id={id}
        value={value}
        onChange={onChange}
        invalid={invalid}
        errorId={invalid ? 'bb-split-msg' : undefined}
      />
    </div>
  );
}

const BUDGET_STYLES = `
.fx-tools .fx-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}
.fx-tools .bb-monthbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap;}
/* .fx-seg and .bb-cardhd now live in tools.css — they are rendered by
   BudgetSuggestions and BudgetTimeline as well as by this page, so defining
   them in one page's <style> tag made two components depend on a third's
   markup being mounted. */
/* Monthly take-home income is the figure every other number on this page is
   derived from, but it was painted with the same 12px secondary label as the
   individual source rows below it and a fill borrowed from the page canvas —
   which on light paper left it a near-invisible 4/255 step against the card.
   It now reuses the system's existing summary-metric treatment (.metric's
   uppercase label, its 26px value and its 3px gold rail) so it reads as the
   card's conclusion without becoming a new kind of object. The row layout is
   unchanged. */
.fx-tools .bb-total{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:14px 16px 14px 18px;margin-bottom:12px;background:var(--well);border:1px solid var(--well-border);
  border-radius:var(--ctl-r-lg);}
.fx-tools .bb-total::before{content:"";position:absolute;left:0;top:0;height:100%;width:3px;background:var(--gold);opacity:.9;}
.fx-tools .bb-total-l{font-size:11.5px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ink2);}
.fx-tools .bb-total-v{font-size:26px;font-weight:700;letter-spacing:-.02em;line-height:1.05;color:var(--ink);
  font-variant-numeric:tabular-nums;}
/* The three ratio fields. They were .fi with four inline style overrides,
   which left them 49px tall and carrying the full-strength .fi fill — the
   heaviest controls on the page once the amount inputs were lightened, and a
   9px-taller rung than everything beside them. Same md rung and the same rest
   weight as the amount fields they are read against; the 18/700 figure stays,
   because the ratio is the point of the card. */
/* Only what actually differs from the shared field base: the md rung's
   geometry and a display-weight figure. Everything this used to restate by
   hand — rest background and border, hover, tabular figures, spin-button
   hiding, the cancelled focus lift — now comes from the shared .fi / .fi-sm
   base in tools.css, which is where it always belonged.
   --ctl-r-sm, not .fi's --ctl-r-md: on the md rung this field is the same
   height as the amount inputs it is read against, and two 40px fields with a
   2px radius difference read as a mistake rather than as a distinction. */
.fx-tools .bb-pct{height:var(--ctl-h-md);min-height:0;padding:0 12px;border-radius:var(--ctl-r-sm);
  text-align:center;font-size:18px;font-weight:700;letter-spacing:-.01em;}
.fx-tools .bb-delplan{width:auto;gap:6px;margin-left:auto;}
@media (hover: hover) and (pointer: fine){
.fx-tools .bb-delplan:hover{color:var(--red);border-color:color-mix(in srgb,var(--red) 35%,transparent);}}
.fx-tools .bb-monthbar > .fx-seg + .bb-delplan{margin-left:0;}
.fx-tools .bb-inherit{display:flex;align-items:flex-start;gap:8px;font-size:11.5px;color:var(--ink3);
  line-height:1.55;margin:0 0 12px;padding:9px 12px;border-radius:var(--ctl-r-md);background:var(--well);
  border:1px solid var(--well-border);}
.fx-tools .bb-inherit svg{flex-shrink:0;margin-top:2px;}
.fx-tools .bb-inherit b{color:var(--ink2);}
.fx-tools .bb-row{gap:10px;}
.fx-tools .bb-row.is-hidden{opacity:.6;}
.fx-tools .bb-row.is-dragging{opacity:.4;}
.fx-tools .bb-row.is-over{box-shadow:inset 0 2px 0 0 var(--gold);}
/* Wraps instead of truncating: on a 320px phone the label had ~56px, so
   "Utilities / Bills" read "Utilities / B…" (m78). Two short lines beat a
   name you cannot read. */
.fx-tools .bb-label{flex:1;min-width:0;font-size:14px;line-height:1.3;cursor:pointer;overflow-wrap:anywhere;}
.fx-tools .bb-name{flex:1;width:auto;min-width:0;text-align:left;}
.fx-tools .bb-badge{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--ink3);
  background:var(--well);border-radius:var(--ctl-pill);padding:3px 8px;flex-shrink:0;}
.fx-tools .bb-actions{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;flex-wrap:wrap;}
/* Row actions and the move arrows share the xs rung and the xs radius; they
   were 28px/8px and 26px/7px respectively, close enough to look like a
   mistake rather than a distinction. */
.fx-tools .bb-act{display:inline-flex;align-items:center;justify-content:center;min-height:var(--ctl-h-xs);padding:0 10px;
  border-radius:var(--ctl-r-xs);border:var(--ctl-bw) solid var(--hair2);background:var(--card);color:var(--ink2);
  font-size:11.5px;font-weight:600;font-family:inherit;cursor:pointer;
  transition:background-color var(--ctl-trans),color var(--ctl-trans),border-color var(--ctl-trans);}
@media (hover: hover) and (pointer: fine){
.fx-tools .bb-act:hover{background:var(--fill-06);color:var(--ink);}}
.fx-tools .bb-act.danger{color:var(--red);border-color:color-mix(in srgb,var(--red) 35%,transparent);}
@media (hover: hover) and (pointer: fine){
.fx-tools .bb-act.danger:hover{background:color-mix(in srgb,var(--red) 10%,transparent);}}
.fx-tools .fx-grip{display:inline-flex;align-items:center;color:var(--ink3);cursor:grab;flex-shrink:0;}
.fx-tools .fx-grip:active{cursor:grabbing;}
.fx-tools .fx-move{display:inline-flex;gap:2px;}
.fx-tools .fx-move-btn{display:inline-flex;align-items:center;justify-content:center;width:var(--ctl-h-xs);height:var(--ctl-h-xs);
  border-radius:var(--ctl-r-xs);border:var(--ctl-bw) solid var(--hair2);background:var(--card);color:var(--ink2);cursor:pointer;
  transition:background-color var(--ctl-trans),color var(--ctl-trans),border-color var(--ctl-trans);}
@media (hover: hover) and (pointer: fine){
.fx-tools .fx-move-btn:hover:not(:disabled){background:var(--fill-06);color:var(--ink);}}
.fx-tools .fx-move-btn:disabled{opacity:.35;cursor:default;}
.fx-tools .bb-add{margin-top:14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:var(--ctl-h-sm);
  background:transparent;border:var(--ctl-bw) dashed var(--hair);border-radius:var(--ctl-pill);padding:0 16px;color:var(--ink2);
  font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;
  transition:border-color var(--ctl-trans),color var(--ctl-trans),background-color var(--ctl-trans);}
@media (hover: hover) and (pointer: fine){
.fx-tools .bb-add:hover{border-color:var(--gold);color:var(--ink);background:var(--gold-bg);}}
.fx-tools .bb-splitmsg{font-size:12px;color:var(--red);line-height:1.45;}
.fx-tools .bb-splitmsg:not(:empty){margin-bottom:8px;}
.fx-tools .bb-confirm{flex-wrap:wrap;justify-content:flex-end;}
.fx-tools .bb-confirm-q{font-size:12px;color:var(--ink2);flex:1 1 100%;text-align:right;}
.fx-tools .bb-undo{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;padding:8px 10px 8px 14px;
  font-size:12.5px;color:var(--ink2);background:var(--well);border:1px solid var(--well-border);border-radius:var(--ctl-r-md);}
.fx-tools .bb-archived{margin-top:14px;}
.fx-tools .bb-archived > summary{font-size:12px;color:var(--ink3);cursor:pointer;font-weight:600;}
.fx-tools .bb-arow{display:flex;align-items:center;gap:9px;padding:7px 0;font-size:13px;color:var(--ink2);border-bottom:1px solid var(--hair2);}
.fx-tools .bb-arow:last-child{border-bottom:none;}
.fx-tools .bb-opt{display:block;width:100%;text-align:left;font-family:inherit;color:inherit;}
.fx-tools .bb-opt .ol{display:block;font-size:15px;font-weight:600;}
.fx-tools .bb-opt .od{display:block;font-size:12px;color:var(--ink2);margin-top:2px;}
@media(max-width:560px){
  .fx-tools .bb-actions{width:100%;justify-content:flex-end;margin-top:6px;}
  .fx-tools .bb-row{flex-wrap:wrap;}
}
@media (prefers-reduced-motion:reduce){
  .fx-tools .bb-act,.fx-tools .fx-move-btn,.fx-tools .bb-add{transition:none;}
}
`;
