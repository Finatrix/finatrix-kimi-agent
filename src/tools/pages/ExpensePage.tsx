import { AiMonthScope } from '../ui/AiMonthScope';
import { readBudgetMonth } from '../lib/budgetEvidence';
import { NEW_EXPENSE_PARAM } from '../lib/widgetLinks';
import {
  Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router';
import Chart, { type Plugin } from 'chart.js/auto';
import { useTheme } from '../../context/ThemeContext';
import {
  getChartTheme, getSectionFills, type SectionSeriesKey,
} from '../lib/chartTheme';
import { useCurrency } from '../CurrencyContext';
import { PageHead } from '../ui/common';
import { ExpenseRecordReview } from '../ui/ExpenseRecordReview';
import { ResultExplainer } from '../ui/ResultExplainer';
import { Icon, type IconName } from '../ui/Icon';
import { MonthNav } from '../ui/MonthNav';
import { ExportMenu } from '../ui/ExportMenu';
import {
  exportExpenseCsv, exportExpenseXlsx, exportExpensePdf, exportAuditCsv,
  type ExpenseExport,
} from '../lib/exporters';
import { currentMonth, monthLabel, nextMonthUnclamped, prevMonth } from '../lib/month';
import { GROUPS_PATH } from '../../lib/groupCode';
import { getJSON, setJSON, onLocalWrite, store } from '../lib/storage';
import { amountsHidden } from '../lib/hideAmounts';
import { reloadIfBuildIsStale } from '../../lib/chunkRecovery';
import {
  loadExpenses, saveExpenses, etToday, etMonthsWithData, computeDashboard, genExpenseId,
  isSpendingCategory, migrateCategory, splitOutflow, ET_CATS,
  type ExpenseItem, type DashResult, type DashCategory, type BudgetWarning,
  type SectionSplit,
} from '../lib/expense';
import {
  loadAuditLog, recordAudit, clearAuditLog, auditEvent, auditEdit, newBatchId, historyFor,
  AUDIT_ACTION_LABEL, AUDIT_FIELD_LABEL, AUDIT_KEY,
  type AuditEntry,
} from '../lib/expenseAudit';
import { clearDeletions, recordDeletions } from '../lib/expenseTombstones';
import AuditTrail from '../ui/AuditTrail';
import { QuickAddBar } from '../ui/QuickAddBar';
import { learnCategoryWords, type QuickAddResult } from '../lib/quickAdd';
import { computeCommitments } from '../lib/commitments';
import { weekdaysFromStart, weekStartDay, ymdLocal } from '../../lib/date';
import { haptic } from '../../lib/haptics';
import { allCategories, SECTION_LABEL, type SectionedCats, type CatKey, type BudgetStore } from '../lib/budget';
import { loadCatViewFor } from '../lib/budgetCatsMonth';
import { budgetFillPct, budgetTone, TONE_COLOR, TONE_FILL, TONE_LABEL } from '../lib/budgetStatus';
import { SECTION_COLOR, SECTION_FILL } from '../lib/sectionColors';
import { useOptionalToast } from '../ui/Toast';
import { AskAiButton } from '../ui/AskAiButton';
import { BudgetTimeline } from '../ui/BudgetTimeline';
import TransactionModal, { type GroupEntry } from '../ui/TransactionModal';
import { AddExpenseFab } from '../ui/AddExpenseFab';
import { takeShared } from '../../lib/shareInbox';
import TransactionList, { type ExportKind, type TransactionListHandle } from '../ui/TransactionList';
import { Tabs, type TabItem } from '../ui/Tabs';
import {
  computeMonthlyTrend, computeCategoryComparison, computePaymentBreakdown,
  computeDailyHeatmap, detectRecurring, computeStreaks, generateInsights,
  computeAnalyticsSummary, computeMonthForecast, frequentCategoryKeys,
  type CatMeta, type MonthForecast, type MonthlyTrend, type SpendingInsight,
} from '../lib/expenseAnalytics';
import { track } from '../../lib/analytics';
import { WalletDock } from '../ui/WalletDock';
import { BudgetLinkSwitch } from '../ui/BudgetLinkSwitch';
import { useBudgetLinked } from '../lib/budgetLink';
import { ScoreCard, ScoreBadge } from '../ui/ScoreCard';
import { BankBalanceCard } from '../ui/BankBalanceCard';
import { PanelCard } from '../ui/PanelCard';
import { computeExecutionScore, withholdEarlyGrade, type ScoreResult } from '../lib/score';
import {
  loadPanelPrefs, savePanelPrefs, togglePanel, type PanelKey, type PanelPrefs,
} from '../lib/panelPrefs';
import {
  TRIP_CARD_HIDDEN_KEY, addDays, fmtForeign, overlappingTrip, repriceTripExpenses, repriceableCount, spendMoney,
  tripDefaults, tripLabel, tripOn, tripSpendInMonth, type Trip,
} from '../lib/trips';
import { TravelBar } from '../travel/TravelBar';
import { TripSheet } from '../travel/TripSheet';
import { TripSummarySheet } from '../travel/TripSummarySheet';
import { useTrips } from '../travel/useTrips';
import { useGroupExpenseAdd } from '../lib/useGroupExpenseAdd';

/* ── Design tokens ── */

type Tab = 'overview' | 'analytics' | 'recurring' | 'history';

/**
 * How long a deleted transaction stays recoverable.
 *
 * The row leaves the list — and storage — the moment it is deleted, and Undo
 * puts the original object back verbatim rather than replaying a soft-delete
 * flag. That ordering matters: a pending deletion held only in memory is lost
 * if the tab closes mid-window, which would silently resurrect a transaction
 * the user believed was gone.
 */
const UNDO_WINDOW_MS = 10_000;

/**
 * The statement review sheet, loaded the first time someone opens it.
 *
 * It is a large surface — a parser suite, a review table, and pdf.js behind a
 * further dynamic import — and the overwhelming majority of visits to this page
 * are someone logging a coffee. Keeping it out of the Expense Tracker's chunk
 * means importing costs a moment when it is first used, and costs nothing at all
 * to everyone who never does.
 *
 * The loader is named so the Import button can call it too. A chunk fetch can
 * fail — a deploy since this tab was opened, or no connection — and `lazy`
 * turns that failure into a thrown render error, which took down the whole app
 * (see lib/chunkRecovery.ts). So the button waits for the chunk itself, and
 * only renders the sheet once it has arrived.
 */
const loadStatementImport = () => import('../ui/StatementImport');
const StatementImport = lazy(loadStatementImport);

const TAB_ITEMS: ReadonlyArray<TabItem<Tab>> = [
  { key: 'overview', label: 'Overview', icon: 'expense' },
  { key: 'analytics', label: 'Analytics', icon: 'trending' },
  { key: 'recurring', label: 'Recurring', icon: 'refresh' },
  { key: 'history', label: 'History', icon: 'clock' },
];

/* ═══════════════════════════════════════════════════════════════════════════
   Main component
   ═══════════════════════════════════════════════════════════════════════════ */

export default function ExpensePage() {
  const { cfmt, sym, code } = useCurrency();
  const { theme } = useTheme();

  const { notify } = useOptionalToast();
  const [items, setItems] = useState<ExpenseItem[]>(() => loadExpenses());
  /**
   * The ledger as last committed, ahead of the re-render. Deletes land from
   * animation timers, and two landing before React re-renders each filtered
   * the same stale `items`: the second wrote the first row back (m48).
   */
  const latestItems = useRef(items);
  useLayoutEffect(() => { latestItems.current = items; }, [items]);
  /** The change history. Written by `commit`, read only by the History tab. */
  const [audit, setAudit] = useState<AuditEntry[]>(() => loadAuditLog());
  const [selMonth, setSelMonth] = useState(currentMonth());
  /**
   * The month on screen, in a ref, so the `fx:write` subscription below always
   * re-reads categories for the month being viewed without re-subscribing on
   * every month change.
   */
  const selMonthRef = useRef(selMonth);
  // The user's own arrangement: archived categories are excluded everywhere,
  // so the picker, the totals and the reports always agree.
  const [cats, setCats] = useState<SectionedCats>(() => loadCatViewFor(currentMonth()).active);
  // The whole Budget Builder store, not just the selected month: the timeline's
  // twelve-month view paces against each month's own plan, and re-parsing the
  // store per month inside a render loop would be twelve JSON.parse calls.
  const [budgetStore, setBudgetStore] = useState<BudgetStore>(() => getJSON<BudgetStore>('fx_bb_data', {}));
  const [tab, setTab] = useState<Tab>('overview');
  /** Which optional panels this screen shows. Local display preference. */
  const [panels, setPanels] = useState<PanelPrefs>(loadPanelPrefs);
  const flipPanel = useCallback((key: PanelKey) => {
    setPanels((p) => { const next = togglePanel(p, key); savePanelPrefs(next); return next; });
  }, []);
  /** Lets the warnings panel drive the transaction list without owning its filters. */
  const listApi = useRef<TransactionListHandle | null>(null);

  const flatCats = useMemo(() => allCategories(cats), [cats]);
  /** Live category keys — the reconciliation and the score resolve through these. */
  const validKeys = useMemo(() => new Set(flatCats.map((c) => c.k)), [flatCats]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseItem | null>(null);
  /** `editing` is an unsaved copy from Duplicate, not a row in the ledger. */
  const [editingCopy, setEditingCopy] = useState(false);
  // Multi-level undo: every deletion pushes its victims (not an array
  // snapshot — snapshots can't compose across several deletes). Undo pops
  // the most recent batch and re-inserts it, so a run of mistaken deletes
  // can be walked back one by one.
  const [importing, setImporting] = useState(false);
  /** The importer's chunk is on its way: the button says so and ignores a second press. */
  const [importLoading, setImportLoading] = useState(false);
  /** A write that did not reach storage is announced once, not on every edit. */
  const warnedUnsaved = useRef(false);
  const [undoStack, setUndoStack] = useState<{ victims: ExpenseItem[]; label: string }[]>([]);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Bumped on every delete/undo to restart the countdown bar. */
  const [armToken, setArmToken] = useState(0);

  const catMeta = useMemo(() => {
    const m = new Map<string, CatMeta>();
    flatCats.forEach((c) => m.set(c.k, c));
    return m;
  }, [flatCats]);

  /* ── Travel mode (lib/trips.ts, ../travel) ── */
  const { trips, saveTrip, deleteTrip } = useTrips();
  /** The setup/edit sheet: a trip to edit, or null (with optional prefill) for a new one. */
  const [tripSheet, setTripSheet] = useState<{ trip: Trip | null; prefill?: Partial<Trip> } | null>(null);
  const [summaryId, setSummaryId] = useState<string | null>(null);
  const summaryTrip = summaryId ? trips.find((t) => t.id === summaryId) ?? null : null;
  /** The ended trip whose card was closed. Device-only. */
  const [hiddenTripCard, setHiddenTripCard] = useState<string | null>(() => store.get(TRIP_CARD_HIDDEN_KEY, '') || null);
  const labelOf = useCallback(
    (k: string) => catMeta.get(k)?.l ?? ET_CATS[k]?.l ?? k,
    [catMeta],
  );

  // Most-used categories, for the one-tap "Recent" shortcut in the add forms.
  const recentCatKeys = useMemo(
    () => frequentCategoryKeys(items, new Set(flatCats.map((c) => c.k)), 5),
    [items, flatCats]
  );

  /**
   * The category a fresh entry starts on — the one this user logs most. A
   * ledger with no history yet has none: the person chooses. Falling back to
   * the first category filed every unrecognised spend as Rent, silently
   * inflating Needs (M14).
   */
  const defaultCatKey = recentCatKeys[0] ?? '';

  /**
   * What the ledger has already taught the quick-add line.
   *
   * Derived from the whole ledger rather than the month on screen: a merchant
   * filed once in March is still the best evidence for the same merchant typed
   * in September, and scoping it to a month would make the field forget things
   * for no reason the user could see.
   */
  const learnedWords = useMemo(
    () => learnCategoryWords(items, validKeys),
    [items, validKeys]
  );

  useEffect(() => {
    const off = onLocalWrite((key, origin) => {
      // Sync merged in rows from another device. Without re-reading, this page
      // would write its older list back on the next edit and drop them.
      if (origin === 'remote' || origin === 'device') {
        if (key === 'fx_expenses') setItems(loadExpenses());
        if (key === AUDIT_KEY) setAudit(loadAuditLog());
      }
      if (key === 'fx_bb_cats' || key === 'fx_bb_catprefs' || key === 'fx_bb_cats_by_month') {
        setCats(loadCatViewFor(selMonthRef.current).active);
      }
      if (key === 'fx_bb_data') setBudgetStore(getJSON<BudgetStore>('fx_bb_data', {}));
    });
    return off;
  }, []);

  const budget = useMemo(() => readBudgetMonth(budgetStore, selMonth), [budgetStore, selMonth]);
  /** Track-only mode hides what is measured against the budget; every figure is still computed. */
  const linked = useBudgetLinked();

  /**
   * Total budget for any month, summed the same way `computeDashboard` sums it:
   * over the user's active categories only, so an archived category's stale
   * amount can never inflate the timeline's budget line.
   */
  const budgetTotalOf = useCallback(
    (m: string) => {
      const vals = budgetStore[m]?.vals ?? {};
      return flatCats.reduce((s, c) => s + Math.max(0, Number(vals[c.k]) || 0), 0);
    },
    [budgetStore, flatCats],
  );
  /** Each month's plan per category — the timeline paces bills from it. */
  const budgetValsOf = useCallback(
    (m: string): Record<string, number> => budgetStore[m]?.vals ?? {},
    [budgetStore],
  );

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
  }, []);

  /**
   * "Now", pinned to the calendar day.
   *
   * This was a bare `new Date()` evaluated on every render, and because a Date
   * is an object it was a NEW IDENTITY every render — which silently disabled
   * every `useMemo` downstream that takes it as a dependency: the generated
   * insights, the logging streaks, the month-end forecast and the commitments
   * outlook. The last of those runs `detectRecurring` over the WHOLE ledger, so
   * a single keystroke in the amount field re-grouped every transaction the
   * user has ever logged, four times over, before the character appeared.
   *
   * All five consumers — `computeDashboard`, `generateInsights`,
   * `computeStreaks`, `computeMonthForecast` and `computeCommitments` — read it
   * at day resolution only (`now.getDate()`, `ymdLocal`, `ymLocal`), so local
   * midnight of today carries every bit of information any of them uses. That
   * makes the identity stable for exactly as long as the answers are, and it
   * still rolls over on its own at midnight in a tab left open, because
   * `todayKey` is re-read on every render.
   */
  const todayKey = ymdLocal(new Date());
  const now = useMemo(() => {
    const [y, m, d] = todayKey.split('-').map(Number);
    return new Date(y, m - 1, d);
  }, [todayKey]);

  const r = computeDashboard(selMonth, items, cats, budget.vals, now, budget.income);
  // Travel mode: how much of this month's spending came from a trip, so a
  // budget that moved is never a mystery (part of `r.monthlySpent`, same filter).
  const tripShare = tripSpendInMonth(items, trips, selMonth);
  /**
   * How well this month followed the plan.
   *
   * Deliberately outside `computeDashboard`: it is a judgement about the month,
   * not one of its figures, and folding it in would mean every future dashboard
   * field silently moved the score. See lib/score.ts for the components, and for
   * why every input is a ratio rather than an amount.
   */
  const monthScore = useMemo(
    () => withholdEarlyGrade(computeExecutionScore({
      month: selMonth, items, cats, budgetVals: budget.vals, income: budget.income, now,
    }), selMonth, now),
    [selMonth, items, cats, budget.vals, budget.income, now],
  );
  /**
   * How far ahead a spend can be scheduled: twelve months.
   *
   * Beyond a year a "scheduled expense" is a plan, not a commitment, and the
   * month chips would run to a list nobody scrolls. Derived from `todayKey`
   * rather than a bare `new Date()` so it rolls over with the calendar in a tab
   * left open, like every other date on this page.
   */
  const planningHorizon = useMemo(() => {
    let m = currentMonth();
    for (let i = 0; i < 12; i += 1) m = nextMonthUnclamped(m);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-derived when the day rolls over
  }, [todayKey]);
  /**
   * Month chips: every month with data, the current month, and — while the user
   * is looking at one — the future month they navigated to, so the chip they
   * are standing on is never missing from the row.
   */
  const months = useMemo(() => {
    const set = new Set(etMonthsWithData(items, currentMonth()));
    set.add(selMonth);
    return [...set].sort();
  }, [items, selMonth]);
  /** The last day of the horizon month — what the date field will accept. */
  const scheduleLimit = useMemo(() => {
    const [y, m] = planningHorizon.split('-').map(Number);
    return ymdLocal(new Date(y, m, 0));
  }, [planningHorizon]);

  const monthTx = useMemo(
    () => items.filter((e) => (e.date || '').slice(0, 7) === selMonth),
    [items, selMonth]
  );

  /**
   * Categories belong to the month (see lib/budgetCatsMonth.ts), so opening a
   * different month re-reads the arrangement that month was planned with.
   * Without this, September's transactions would be filed against December's
   * category list.
   */
  const switchMonth = useCallback((m: string) => {
    selMonthRef.current = m;
    setSelMonth(m);
    setCats(loadCatViewFor(m).active);
  }, []);

  /**
   * The single write path for the ledger.
   *
   * `events` is required rather than optional so a future mutation cannot reach
   * storage without saying what it did — an audit trail with one unlogged code
   * path is an audit trail nobody can trust. Pass `[]` deliberately for a change
   * that genuinely records nothing (an edit that changed no field).
   */
  const commit = (
    next: ExpenseItem[],
    events: AuditEntry[],
    { allOrNothing = false }: { allOrNothing?: boolean } = {},
  ): boolean => {
    // `false` only when storage exists and refused the write (it is full).
    // With no storage at all nothing can persist, and the list already says so.
    const saved = saveExpenses(next) || !store.persistent;

    if (!saved && allOrNothing) {
      // Nothing else has been touched yet, so the ledger can go back exactly as
      // it was: on disk, in this session, and in what sync uploads next.
      saveExpenses(items);
      return false;
    }

    latestItems.current = next;
    setItems(next);
    if (events.length) setAudit(recordAudit(events));
    // Sync merges the ledger, so a row missing here means nothing to another
    // device unless the deletion is written down.
    recordDeletions(events.filter((e) => e.action === 'delete').map((e) => e.txId));
    clearDeletions(events.filter((e) => e.action === 'restore').map((e) => e.txId));

    // The change is on screen but would not survive a reload. Saying nothing
    // here is how someone loses a week of entries without ever being told.
    if (!saved && !warnedUnsaved.current) {
      warnedUnsaved.current = true;
      notify(
        'This device’s storage is full, so that change could not be saved here. Export a backup now so nothing is lost.',
        'error',
      );
    }
    return saved;
  };

  /**
   * Commit a parsed quick-add line.
   *
   * Goes through the same `commit` path and records the same `add` event as
   * every other entry route — the shortcut is in how the fields were filled,
   * never in what reaches the ledger. Returns false when the line had no
   * usable category, which is the one condition the parser cannot fix.
   */
  const addFromQuickAdd = (parsed: QuickAddResult): boolean => {
    const category = parsed.category || defaultCatKey;
    if (!category) {
      notify(flatCats.length > 0
        ? 'Name the category too, like “340 groceries”, or use Add an expense to choose one.'
        : 'Add a category in Budget Builder before logging a spend.', 'error');
      haptic('warn');
      return false;
    }
    const nowIso = new Date().toISOString();
    // On a trip, the typed amount is in the trip's currency unless the
    // category stays home — the same rule, and the same pricing, as the form.
    const travel = tripDefaults(tripOn(trips, parsed.date), category, false);
    const item: ExpenseItem = {
      id: genExpenseId(),
      ...spendMoney(parsed.amount, { ...travel, paymentMethod: parsed.paymentMethod }),
      category,
      date: parsed.date,
      ...(parsed.note ? { note: parsed.note } : {}),
      ...(parsed.paymentMethod ? { paymentMethod: parsed.paymentMethod } : {}),
      ...(parsed.tags?.length ? { tags: parsed.tags } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    commit([item, ...items], [auditEvent('add', item)]);
    track('tool_completed', { tool: 'expenses' });
    haptic('success');
    const m = parsed.date.slice(0, 7);
    if (m !== selMonth) switchMonth(m);
    return true;
  };

  const saveTransaction = (item: ExpenseItem) => {
    const before = items.find((e) => e.id === item.id);
    const next = before ? items.map((e) => (e.id === item.id ? item : e)) : [item, ...items];
    // An edit that moved nothing records nothing — `auditEdit` returns null and
    // the history stays a list of actual changes.
    const event = before ? auditEdit(before, item) : auditEvent(editingCopy ? 'duplicate' : 'add', item);
    commit(next, event ? [event] : []);
    setModalOpen(false);
    setEditing(null);
    setEditingCopy(false);
    const m = item.date.slice(0, 7);
    if (m !== selMonth) switchMonth(m);
  };

  /* ── Travel mode actions ── */

  /**
   * Save a trip from the sheet. A changed rate or fee re-prices the trip's
   * foreign spends only when the user said yes, through `commit` like any
   * other edit, so the history records every amount that moved.
   */
  const saveTripFromSheet = (trip: Trip, { reprice }: { reprice: boolean }) => {
    if (reprice) {
      const { next, changes } = repriceTripExpenses(items, trip, trip.rate, trip.feePct, new Date().toISOString());
      if (changes.length) {
        const batch = changes.length > 1 ? newBatchId() : undefined;
        const events = changes
          .map(({ before, after }) => auditEdit(before, after, { batch }))
          .filter((e): e is AuditEntry => e !== null);
        commit(next, events);
      }
    }
    saveTrip(trip);
    setTripSheet(null);
    notify(trip.start > todayKey
      ? `${tripLabel(trip)} trip saved. Travel mode turns on by itself on the first day.`
      : `Travel mode is on for ${tripLabel(trip)}.`, 'ok');
  };

  /** Coming back early: the trip ends today, and its summary opens. */
  const endTripNow = (trip: Trip) => {
    saveTrip({ ...trip, end: todayKey, updatedAt: new Date().toISOString() });
    setTripSheet(null);
    setSummaryId(trip.id);
  };

  /** "Still travelling?": one more day, unless the next trip starts then. */
  const extendTrip = (trip: Trip) => {
    const next = { ...trip, end: addDays(trip.end, 1), updatedAt: new Date().toISOString() };
    const clash = overlappingTrip(trips, next);
    if (clash) {
      notify(`Your ${tripLabel(clash)} trip starts the next day, so this one can't run longer.`, 'error');
      return;
    }
    saveTrip(next);
    notify(`${tripLabel(trip)} now ends a day later.`, 'ok');
  };

  /** "Next stop?": the next leg of a multi-country trip, starting the day after this one ends. */
  const nextStop = (trip: Trip) => {
    setSummaryId(null);
    const start = addDays(trip.end, 1);
    setTripSheet({
      trip: null,
      prefill: { start, end: addDays(start, 6), feePct: trip.feePct, homeCats: trip.homeCats },
    });
  };

  const removeTrip = (trip: Trip) => {
    deleteTrip(trip);
    setTripSheet(null);
    setSummaryId(null);
    notify('Trip deleted. Its expenses stay in your tracker.', 'ok');
  };

  const hideTripCard = (trip: Trip) => {
    store.set(TRIP_CARD_HIDDEN_KEY, trip.id);
    setHiddenTripCard(trip.id);
  };

  /** The quick-add preview's amount: both currencies when the line is a trip spend. */
  const quickAddAmountLabel = (parsed: QuickAddResult, category: string): string => {
    const travel = tripDefaults(tripOn(trips, parsed.date), category, false);
    if (!travel.ctx || !travel.paidInTrip) return cfmt(parsed.amount);
    const home = spendMoney(parsed.amount, { ...travel, paymentMethod: parsed.paymentMethod }).amount;
    return `${fmtForeign(parsed.amount, travel.ctx.currency)} = ${cfmt(home)}`;
  };

  /**
   * Duplicate opens the copy in the sheet; it reaches the ledger only when the
   * person saves it (M15). It used to be committed first, so Cancel left it
   * behind.
   */
  const duplicateTransaction = (src: ExpenseItem) => {
    const nowIso = new Date().toISOString();
    const copy: ExpenseItem = { ...src, id: genExpenseId(), date: etToday(), createdAt: nowIso, updatedAt: nowIso };
    delete copy.editCount;
    setEditing(copy);
    setEditingCopy(true);
    setModalOpen(true);
  };

  /**
   * Reopen the undo window for another {@link UNDO_WINDOW_MS} past the latest
   * delete or undo. `armToken` restarts the countdown bar's CSS animation:
   * remounting the element is what replays it, and it keeps the visible timer
   * honest without a per-frame React timer.
   */
  const armUndoExpiry = () => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setArmToken((n) => n + 1);
    undoTimer.current = setTimeout(() => setUndoStack([]), UNDO_WINDOW_MS);
  };

  const pushUndo = (victims: ExpenseItem[], label: string) => {
    setUndoStack((s) => [...s.slice(-9), { victims, label }]); // last 10 deletes
    armUndoExpiry();
  };

  const deleteTransaction = (id: string) => {
    const current = latestItems.current;
    const victim = current.find((e) => e.id === id);
    if (!victim) return;
    commit(current.filter((e) => e.id !== id), [auditEvent('delete', victim)]);
    haptic('remove');
    setModalOpen(false);
    setEditing(null);
    pushUndo([victim], victim.note || victim.merchant || 'Transaction');
  };

  const undoDelete = () => {
    const top = undoStack[undoStack.length - 1];
    if (!top) return;
    // Re-insert, skipping ids that already exist (e.g. double-click on Undo).
    const existing = new Set(items.map((e) => e.id));
    const revived = top.victims.filter((v) => !existing.has(v.id));
    if (revived.length) {
      const batch = revived.length > 1 ? newBatchId() : undefined;
      commit([...revived, ...items], revived.map((v) => auditEvent('restore', v, { batch })));
      haptic('success');
    }
    const rest = undoStack.slice(0, -1);
    setUndoStack(rest);
    if (rest.length) {
      armUndoExpiry();
    } else if (undoTimer.current) {
      clearTimeout(undoTimer.current);
    }
  };

  const openEdit = (item: ExpenseItem) => { setEditing(item); setEditingCopy(false); setModalOpen(true); };
  const openAdd = () => { setEditing(null); setAddToGroup(undefined); cameFromGroup.current = null; setModalOpen(true); };

  /**
   * A spend handed over from the ⌘K palette as `?add=<line>`.
   *
   * The palette never writes a transaction; it forwards the words the user
   * typed to this page's own quick-add line, which previews them and commits
   * through the same path as anything typed here directly. The parameter is
   * consumed immediately (replaced out of the URL) so a refresh or a shared
   * link does not re-seed the field with a spend that was already logged.
   */
  const location = useLocation();
  const navigate = useNavigate();
  const [quickSeed, setQuickSeed] = useState<{ text: string; nonce: number } | null>(null);
  const seedNonce = useRef(0);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    // `?new=1` is the home-screen widget's Add (src/tools/lib/widgetLinks.ts,
    // WIDGET_ADD_PATH): straight to the add-expense form, consumed the same
    // way so a refresh does not open it again.
    if (params.has(NEW_EXPENSE_PARAM)) {
      setTab('overview');
      setEditing(null);
      setModalOpen(true);
      params.delete(NEW_EXPENSE_PARAM);
      const q = params.toString();
      navigate({ pathname: location.pathname, search: q ? `?${q}` : '' }, { replace: true });
      return;
    }
    if (!params.has('add')) return;
    const text = params.get('add') ?? '';
    seedNonce.current += 1;
    setQuickSeed({ text, nonce: seedNonce.current });
    setTab('overview');
    params.delete('add');
    const q = params.toString();
    navigate({ pathname: location.pathname, search: q ? `?${q}` : '' }, { replace: true });
  }, [location.search, location.pathname, navigate]);

  /*
   * Groups (step 2.3): the add form can send a new spend to a group instead,
   * and `?group=<id>` (a group's own "Add an expense") opens it preselected.
   * Personal stays the default, and `saveTransaction` is unchanged.
   */
  const groupAdd = useGroupExpenseAdd(notify, () => setItems(loadExpenses()));
  const [addToGroup, setAddToGroup] = useState<string | undefined>();
  // Set when the add form was opened from a group's own "Add an expense", so saving returns there.
  const cameFromGroup = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const groupId = params.get('group');
    if (!groupId) return;
    setEditing(null);
    setAddToGroup(groupId);
    cameFromGroup.current = groupId;
    setModalOpen(true);
    params.delete('group');
    const q = params.toString();
    navigate({ pathname: location.pathname, search: q ? `?${q}` : '' }, { replace: true });
  }, [location.search, location.pathname, navigate]);
  const saveToGroup = (groupId: string, entry: GroupEntry) => {
    void groupAdd.save(groupId, entry).then((ok) => {
      if (!ok) return;
      haptic('success');
      setModalOpen(false);
      setEditing(null);
      if (cameFromGroup.current === groupId) {
        cameFromGroup.current = null;
        navigate({ pathname: GROUPS_PATH, search: `?g=${encodeURIComponent(groupId)}` });
      }
    });
  };

  /**
   * Images shared to FinatriX from another app (src/lib/shareInbox.ts) open the
   * screenshot import with them already chosen. The review is the same one a
   * chosen file gets, so nothing is saved until the user presses Import. The
   * parameter is consumed at once; the ref stops one share from being opened
   * twice when the effect runs again for the same navigation.
   */
  const [sharedFiles, setSharedFiles] = useState<File[] | null>(null);
  const handledShare = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const share = params.get('share');
    if (!share || handledShare.current === location.key) return;
    handledShare.current = location.key;
    params.delete('share');
    const q = params.toString();
    navigate({ pathname: location.pathname, search: q ? `?${q}` : '' }, { replace: true });
    if (share === 'failed') {
      notify('The shared image did not reach FinatriX. Open Import and choose it from your photos instead.', 'error');
      return;
    }
    void takeShared().then(async (files) => {
      if (!files.length) {
        notify('Nothing is waiting to import. The shared images were already opened.', 'info');
        return;
      }
      await loadStatementImport();
      setTab('overview');
      setSharedFiles(files);
      setImporting(true);
    }).catch(() => {
      notify('Import could not be loaded. Check your connection and try again.', 'error');
    });
  }, [location.search, location.pathname, location.key, navigate, notify]);

  /**
   * Take the user from an empty Analytics tab to the thing that fills it.
   *
   * Switches tab, then focuses the quick-add field on the next frame — the
   * Overview panel does not exist in the DOM until React has rendered it, so
   * focusing synchronously would find nothing and silently do nothing.
   */
  const startLogging = () => {
    setTab('overview');
    requestAnimationFrame(() => {
      const el = document.getElementById('fx-qa-input') as HTMLInputElement | null;
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
    });
  };

  /**
   * Put a deleted transaction back from its History entry.
   *
   * Long after the 10-second undo window has closed: the entry carries the
   * complete original record, so this returns the transaction exactly as it
   * was — tags, payment method and notes included — rather than a thinner copy
   * rebuilt from what the log happened to display. Restoring something that
   * already exists is a no-op, so a double tap cannot duplicate a row.
   */
  const restoreFromHistory = (item: ExpenseItem) => {
    if (items.some((e) => e.id === item.id)) return;
    commit([item, ...items], [auditEvent('restore', item)]);
    haptic('success');
    notify(`Restored “${item.merchant || item.note || 'transaction'}”.`, 'ok');
    const m = (item.date || '').slice(0, 7);
    if (m && m !== selMonth) switchMonth(m);
  };

  // Ctrl/Cmd+Z restores the most recent deletion while the undo window is
  // open. Skipped when typing so the browser's native text undo still works.
  useEffect(() => {
    if (!undoStack.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      undoDelete();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- undoDelete reads current stack/items each render
  }, [undoStack, items]);

  /**
   * A batch id when — and only when — more than one row is touched. It is what
   * lets the history collapse "deleted 12 transactions" into one line while
   * still holding all twelve, so a bulk action is both scannable and itemised.
   */
  const batchIdFor = (n: number) => (n > 1 ? newBatchId() : undefined);

  const bulkDelete = (ids: string[]) => {
    if (ids.length === 0) return;
    const set = new Set(ids);
    const current = latestItems.current;
    const victims = current.filter((e) => set.has(e.id));
    if (!victims.length) return;
    const batch = batchIdFor(victims.length);
    commit(
      current.filter((e) => !set.has(e.id)),
      victims.map((v) => auditEvent('delete', v, { batch })),
    );
    haptic('remove');
    pushUndo(victims, `${victims.length} transaction${victims.length > 1 ? 's' : ''}`);
  };

  const bulkDuplicate = (ids: string[]) => {
    const set = new Set(ids);
    const nowIso = new Date().toISOString();
    const copies = items
      .filter((e) => set.has(e.id))
      .map((e) => { const c: ExpenseItem = { ...e, id: genExpenseId(), date: etToday(), createdAt: nowIso, updatedAt: nowIso }; delete c.editCount; return c; });
    if (!copies.length) return;
    const batch = batchIdFor(copies.length);
    commit([...copies, ...items], copies.map((c) => auditEvent('duplicate', c, { batch })));
  };

  /**
   * Land a reviewed statement in the ledger.
   *
   * Everything that decides *what* is imported already happened in the review
   * sheet; by the time rows arrive here they are ordinary transactions and take
   * the ordinary write path, audit trail included. Imports are recorded as
   * `add` events under one batch id, so the History tab shows "Added 143
   * transactions" as a single, expandable line rather than burying a week of
   * manual entries under one upload.
   */
  const importTransactions = (imported: ExpenseItem[]): boolean => {
    if (!imported.length) return true;
    const batch = batchIdFor(imported.length);

    // All or nothing. An import is the one write large enough to meet a full
    // disk, and "Imported 143 transactions" over a ledger that will be empty
    // again after a reload is the worst thing this page could say. Returning
    // false keeps the review sheet open with its work intact.
    const saved = commit(
      [...imported, ...items],
      imported.map((it) => auditEvent('add', it, { batch })),
      { allOrNothing: true },
    );
    if (!saved) return false;

    haptic('success');
    track('tool_completed', { tool: 'expenses' });

    // A statement is nearly always for a month that has ended, and this page
    // opens on the current one — so the rows used to land where nobody was
    // looking, and the import looked as though it had done nothing. If none of
    // them fall in the month on screen, go to the latest month that got some.
    const count = `Imported ${imported.length} transaction${imported.length > 1 ? 's' : ''}.`;
    const landed = [...new Set(imported.map((it) => (it.date || '').slice(0, 7)).filter(Boolean))].sort();
    const latest = landed[landed.length - 1];
    if (latest && !landed.includes(selMonthRef.current)) {
      switchMonth(latest);
      notify(
        landed.length > 1
          ? `${count} Showing ${monthLabel(latest)}, the latest of the ${landed.length} months they cover.`
          : `${count} Showing ${monthLabel(latest)}, where they landed.`,
        'ok',
      );
    } else {
      notify(landed.length > 1 ? `${count} They cover ${landed.length} months.` : count, 'ok');
    }
    return true;
  };

  /**
   * Open the statement importer.
   *
   * Waits for the importer's chunk before rendering anything, for two reasons.
   * The button can then show that something is happening, where it used to sit
   * unchanged until the sheet appeared. And a chunk that fails to arrive fails
   * HERE, as a message beside a page that still works, instead of as a render
   * error that replaces the app. A stale build is cured by a reload, which
   * `reloadIfBuildIsStale` does once, after confirming there is a newer build;
   * anything else is reported.
   */
  const openImport = async () => {
    if (importLoading) return;
    setImportLoading(true);
    try {
      await loadStatementImport();
      setImporting(true);
    } catch {
      if (!(await reloadIfBuildIsStale())) {
        notify(
          typeof navigator !== 'undefined' && navigator.onLine === false
            ? 'Import needs a connection the first time it opens. Reconnect and try again.'
            : 'Import could not be loaded. Check your connection and try again.',
          'error',
        );
      }
    } finally {
      setImportLoading(false);
    }
  };

  /**
   * Apply a change to many rows at once, recording the diff of each.
   *
   * `update` returns the new version of a row; rows it leaves untouched (an
   * identical field value) produce no entry, because `auditEdit` compares the
   * two versions rather than trusting that a write happened.
   */
  const bulkEdit = (ids: string[], update: (e: ExpenseItem, nowIso: string) => ExpenseItem) => {
    const set = new Set(ids);
    const nowIso = new Date().toISOString();
    const events: AuditEntry[] = [];
    const batch = batchIdFor(ids.length);
    const next = items.map((e) => {
      if (!set.has(e.id)) return e;
      const after = update(e, nowIso);
      const event = auditEdit(e, after, { batch });
      if (event) events.push(event);
      return after;
    });
    commit(next, events);
  };

  const bulkCategory = (ids: string[], catKey: string) => {
    bulkEdit(ids, (e, nowIso) => ({
      ...e, category: catKey, updatedAt: nowIso, editCount: (e.editCount ?? 0) + 1,
    }));
  };

  const bulkAddTags = (ids: string[], tags: string[]) => {
    if (tags.length === 0) return;
    bulkEdit(ids, (e, nowIso) => ({
      ...e,
      tags: Array.from(new Set([...(e.tags ?? []), ...tags])),
      updatedAt: nowIso,
      editCount: (e.editCount ?? 0) + 1,
    }));
  };

  const catLabel = (k: string) => flatCats.find((c) => c.k === k)?.l ?? k;

  /**
   * Category label for a key recorded in the past.
   *
   * The history holds raw keys, and a key written before the V4.1 taxonomy (or
   * before a category was renamed) will not be in `flatCats`. Resolving through
   * `migrateCategory` first is the same step `computeDashboard` takes, so an old
   * entry reads as "Groceries" rather than as the bare key `grocery`.
   */
  const auditCatLabel = useCallback(
    (k: string) => {
      const resolved = migrateCategory(k, new Set(flatCats.map((c) => c.k)));
      return flatCats.find((c) => c.k === resolved)?.l ?? k;
    },
    [flatCats],
  );

  /** The whole log, flattened for the CSV — never the filtered on-screen view. */
  const exportAudit = async () => {
    try {
    const saved = await exportAuditCsv(audit.map((e) => ({
      changedAt: new Date(e.ts).toLocaleString(),
      action: AUDIT_ACTION_LABEL[e.action],
      category: auditCatLabel(e.category),
      txDate: e.date,
      amount: e.amount,
      label: e.label,
      changes: (e.changes ?? [])
        .map((c) => `${AUDIT_FIELD_LABEL[c.field]}: ${c.before ?? '—'} → ${c.after ?? '—'}`)
        .join('; '),
    })));
    if (saved === false) return;
    notify(`Exporting ${audit.length} recorded change${audit.length === 1 ? '' : 's'}…`, 'ok');
    } catch {
      notify('The export could not be created. Please try again.', 'error');
    }
  };

  const clearAudit = () => {
    clearAuditLog();
    setAudit([]);
    notify('Change history cleared. Your transactions are untouched.', 'ok');
  };

  /**
   * Map transactions to export rows. Always the whole list it is handed, and
   * merchant stays in its own field — folding it into the note duplicated it in
   * any view that renders both.
   */
  const toExportRows = (list: ExpenseItem[]) => list.map((t) => ({
    date: t.date,
    category: catLabel(t.category),
    amount: t.amount,
    note: t.note || t.notes || '',
    ...(t.merchant ? { merchant: t.merchant } : {}),
    ...(t.paymentMethod ? { paymentMethod: t.paymentMethod } : {}),
  }));

  const runExport = async (kind: ExportKind, payload: ExpenseExport) => {
    try {
      const saved = await (kind === 'csv' ? exportExpenseCsv(payload)
        : kind === 'xlsx' ? exportExpenseXlsx(payload) : exportExpensePdf(payload));
      if (saved === false) return false;
      notify(`Exported ${payload.transactions.length} transaction${payload.transactions.length === 1 ? '' : 's'}.`, 'ok');
      return true;
    } catch {
      notify('The export could not be created. Please try again.', 'error');
      return false;
    }
  };

  /**
   * Export an arbitrary selection (the list's "Export selected"). Built from
   * the passed items, not from anything the DOM rendered, so a selection that
   * spans several virtualised pages still exports in full.
   */
  const exportTransactions = (kind: ExportKind, list: ExpenseItem[], scopeLabel: string) => {
    if (list.length === 0) return;
    const byCat: Record<string, number> = {};
    list.forEach((t) => {
      const k = migrateCategory(t.category, validKeys);
      byCat[k] = (byCat[k] || 0) + t.amount;
    });
    const total = list.reduce((s, t) => s + t.amount, 0);
    const sectionOf = (k: string) => flatCats.find((c) => c.k === k)?.section ?? null;
    runExport(kind, {
      monthLabel: `${monthLabel(selMonth)} (${scopeLabel})`,
      currency: code,
      totalSpent: total,
      // The month's own rule (logged ÷ days elapsed), applied to the selection:
      // the month's figure beside a selection's total disagreed with it (m51).
      dailyAvg: r.daysElapsed > 0 ? total / r.daysElapsed : 0,
      txCount: list.length,
      budget: 0,
      // Track-only: no empty budget cards in the PDF either.
      trackOnly: !linked || undefined,
      daysInMonth: r.daysInMonth,
      breakdown: Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({
        label: catLabel(k),
        amount: v,
        pct: total > 0 ? Math.round((v / total) * 100) : 0,
        spending: isSpendingCategory({ k, section: sectionOf(k) }),
      })),
      transactions: toExportRows(list),
    });
  };

  /**
   * The month's report. `monthTx` is the complete set of transactions for the
   * selected month — never `r.recent` (an 8-row preview for the dashboard),
   * never the filtered/paginated view. Display concerns must not reach a report.
   */
  /**
   * The previous month, summarised for the PDF's comparison section.
   *
   * Keyed by the same display labels `breakdown` uses, so the two months line
   * up on the page even where a category key was migrated between them. Null
   * when the month before this one has nothing in it — a comparison against
   * zero is a chart of one bar and a "New" on every row.
   */
  const previousForExport = (): ExpenseExport['previous'] => {
    const pm = prevMonth(selMonth);
    const prevItems = items.filter((e) => (e.date || '').slice(0, 7) === pm);
    if (prevItems.length === 0) return undefined;
    const byCategory: Record<string, number> = {};
    prevItems.forEach((t) => {
      const label = catLabel(migrateCategory(t.category, new Set(flatCats.map((c) => c.k))));
      byCategory[label] = (byCategory[label] || 0) + t.amount;
    });
    return {
      label: monthLabel(pm),
      totalSpent: prevItems.reduce((s, t) => s + t.amount, 0),
      byCategory,
    };
  };

  const buildExport = (): ExpenseExport => ({
    monthLabel: monthLabel(selMonth),
    previous: previousForExport(),
    currency: code,
    totalSpent: r.monthlySpent,
    dailyAvg: r.dailyAvg,
    txCount: r.txCount,
    // Track-only: the report carries no budget, so it prints none.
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
    breakdown: r.categories.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent).map((c) => ({
      label: c.l,
      amount: c.spent,
      pct: r.monthlySpent > 0 ? Math.round((c.spent / r.monthlySpent) * 100) : 0,
      spending: isSpendingCategory(c),
    })),
    transactions: toExportRows(
      [...monthTx].sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    ),
  });

  return (
    <AiMonthScope month={selMonth}>
    <div className="fx-page">
      <style>{TAB_STYLES}</style>

      <PageHead chip="Expense Manager" chipColor="var(--orange)" icon="expense" title="Your money, tracked and understood.">
        {linked
          ? 'Categories and budgets flow from Budget Builder — log a spend and watch your Needs, Wants and Savings update live. Explore analytics to discover spending patterns.'
          : 'Categories come from Budget Builder — log a spend and watch your Needs, Wants and Savings update live. Explore analytics to discover spending patterns.'}
      </PageHead>

      <BudgetLinkSwitch />

      {tab !== 'history' && (
        <TravelBar
          trips={trips}
          items={items}
          today={todayKey}
          cfmt={cfmt}
          dismissedEnded={hiddenTripCard}
          onSetUp={() => setTripSheet({ trip: null })}
          onOpenTrip={(t) => setTripSheet({ trip: t })}
          onSummary={(t) => setSummaryId(t.id)}
          onExtend={extendTrip}
          onNextStop={nextStop}
          onDismissEnded={hideTripCard}
        />
      )}

      {tab === 'overview' && <ExpenseRecordReview items={monthTx} validKeys={validKeys} onEdit={openEdit} cfmt={cfmt} />}

      {/* Tab bar — WAI-ARIA tablist with roving tabindex + arrow-key nav. */}
      <Tabs items={TAB_ITEMS} active={tab} onChange={setTab} idBase="fx-exp" label="Expense views" />

      {/* Month nav + export. Hidden on History, which is ordered by when a
          change was made rather than by the month a spend falls in: a month
          picker that changes nothing, beside an Export that would silently
          produce the month's expenses instead of the history, is two controls
          quietly lying about their scope. History carries its own export.

          The row wraps rather than overflowing. Neither the month nav nor the
          two buttons shrink below their content, so at 320px a third control in
          one line pushed the page 79px wider than the viewport — a horizontal
          scrollbar on the whole tool, not just this row. Giving the nav a
          flex-basis it cannot reach on a small screen makes the buttons drop to
          a second line instead, with no media query to keep in sync with the
          breakpoints in tools.css. */}
      {tab !== 'history' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 240px', minWidth: 0 }} data-tour="expenses-months">
            {/* The next arrow used to stop at the current month, so a spend you
                had already scheduled for next month was unreachable: you could
                date a transaction forward, but there was no way to navigate to
                the month it landed in. It now reaches a year ahead, which is as
                far as a plan is worth making. */}
            <MonthNav
              activeMonth={selMonth}
              months={months}
              onSwitch={switchMonth}
              pastNote="Viewing past month"
              pastColor="var(--orange)"
              maxMonth={planningHorizon}
              futureNote="Planning ahead"
              futureColor="var(--blue)"
            />
          </div>
          {/* Two controls, and it stays two: the panel switches that used to sit
              here now live in the heading of the panel each one governs, which
              is both where they belong and the only place that costs this row
              nothing. A third button here put 23px of horizontal scroll on the
              whole tool at 320px. The group still wraps, as insurance. */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10,
            marginLeft: 'auto', flexWrap: 'wrap', justifyContent: 'flex-end',
            minWidth: 0,
          }} data-tour="expenses-io">
            {/* Import sits beside Export because they are the same idea in two
                directions, and someone looking for one looks here for the other. */}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ gap: 6, ...(importLoading ? { opacity: 0.6, cursor: 'progress' } : null) }}
              onClick={openImport}
              aria-busy={importLoading || undefined}
            >
              <Icon name="layers" size={15} />
              Import
            </button>
            <ExportMenu
              source="expenses"
              label="Export"
              onCsv={() => runExport('csv', buildExport())}
              onXlsx={() => runExport('xlsx', buildExport())}
              onPdf={() => runExport('pdf', buildExport())}
            />
          </div>
        </div>
      )}

      {importing && (
        <Suspense fallback={null}>
          <StatementImport
            cats={flatCats}
            existing={items}
            cfmt={cfmt}
            sym={sym}
            currencyCode={code}
            onImport={importTransactions}
            onClose={() => { setImporting(false); setSharedFiles(null); }}
            initialFiles={sharedFiles ?? undefined}
          />
        </Suspense>
      )}

      {/* Tab panels — labelled by their tab; panels hold focusable content so
          they need no tabindex of their own (APG). */}
      <div role="tabpanel" id={`fx-exp-panel-${tab}`} aria-labelledby={`fx-exp-tab-${tab}`}>
        {tab === 'overview' && (
          <OverviewTab
            r={r} items={items} monthTx={monthTx} selMonth={selMonth} flatCats={flatCats} tripShare={tripShare}
            defaultCatKey={defaultCatKey} learnedWords={learnedWords}
            cfmt={cfmt} sym={sym} now={now} catMeta={catMeta}
            addFromQuickAdd={addFromQuickAdd} quickAddAmountLabel={quickAddAmountLabel} quickSeed={quickSeed}
            openAdd={openAdd} openEdit={openEdit}
            duplicateTransaction={duplicateTransaction} deleteTransaction={deleteTransaction}
            bulkDelete={bulkDelete} bulkDuplicate={bulkDuplicate} bulkCategory={bulkCategory}
            bulkAddTags={bulkAddTags} exportTransactions={exportTransactions}
            code={code} theme={theme}
            listApi={listApi}
            panels={panels}
            onFlipPanel={flipPanel}
            score={monthScore}
            linked={linked}
            validKeys={validKeys}
            todayKey={todayKey}
            onGoToMonth={switchMonth}
          />
        )}
        {tab === 'analytics' && (
          <AnalyticsTab
            items={items} selMonth={selMonth} catMeta={catMeta}
            cfmt={cfmt} code={code} theme={theme} now={now}
            spendableBudget={r.spendableBudget}
            linked={linked}
            budgetVals={budget.vals}
            budgetTotalOf={budgetTotalOf}
            budgetValsOf={budgetValsOf}
            onStartLogging={startLogging}
          />
        )}
        {tab === 'recurring' && (
          <RecurringTab
            items={items} catMeta={catMeta} cfmt={cfmt}
            onEdit={openEdit}
          />
        )}
        {tab === 'history' && (
          <AuditTrail
            entries={audit}
            items={items}
            catLabel={auditCatLabel}
            cfmt={cfmt}
            now={now}
            onOpen={openEdit}
            onRestore={restoreFromHistory}
            onExport={exportAudit}
            onClear={clearAudit}
          />
        )}
      </div>

      {modalOpen && (
        <TransactionModal
          key={editing?.id ?? 'add'}
          editing={editing}
          cats={flatCats}
          sym={sym}
          defaultCat={defaultCatKey}
          copy={editingCopy}
          recentCats={recentCatKeys}
          learned={learnedWords}
          todayKey={todayKey}
          scheduleLimit={scheduleLimit}
          history={editing ? historyFor(audit, editing.id) : []}
          cfmt={cfmt}
          onSave={saveTransaction}
          onClose={() => { setModalOpen(false); setEditing(null); setEditingCopy(false); }}
          onDelete={deleteTransaction}
          onDuplicate={duplicateTransaction}
          trips={trips}
          homeCode={code}
          groups={groupAdd.choices}
          initialGroupId={addToGroup}
          onSaveToGroup={saveToGroup}
        />
      )}

      {tripSheet && (
        <TripSheet
          key={tripSheet.trip?.id ?? `new-${tripSheet.prefill?.start ?? ''}`}
          trip={tripSheet.trip}
          prefill={tripSheet.prefill}
          trips={trips}
          homeCode={code}
          homeSym={sym}
          cats={flatCats}
          today={todayKey}
          repriceCount={(id) => {
            const t = trips.find((x) => x.id === id);
            return t ? repriceableCount(items, t) : 0;
          }}
          onSave={saveTripFromSheet}
          onEndNow={endTripNow}
          onDelete={removeTrip}
          onClose={() => setTripSheet(null)}
        />
      )}

      {summaryTrip && (
        <TripSummarySheet
          trip={summaryTrip}
          items={items}
          today={todayKey}
          homeSym={sym}
          cfmt={cfmt}
          labelOf={labelOf}
          onEdit={(t) => { setSummaryId(null); setTripSheet({ trip: t }); }}
          onEndNow={endTripNow}
          onExtend={extendTrip}
          onNextStop={nextStop}
          onClose={() => setSummaryId(null)}
        />
      )}

      {/* Portaled like the modal: a fixed toast must never sit under an
          ancestor that animates transform (it becomes its containing block). */}
      {undoStack.length > 0 && createPortal(
        <div className="fx-tools fx-scope fx-undo" role="status" aria-live="polite">
          <style>{UNDO_STYLES}</style>
          <div className="fx-undo-body">
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Deleted “{undoStack[undoStack.length - 1].label}”.
            </span>
            <kbd aria-hidden="true">{typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z'}</kbd>
            <button type="button" className="btn btn-sm" style={{ width: 'auto', padding: '7px 16px', flexShrink: 0 }} onClick={undoDelete}>
              Undo{undoStack.length > 1 ? ` (${undoStack.length})` : ''}
            </button>
          </div>
          {/* How long is left, shown rather than implied. Decorative: the text
              above already carries the message, and the countdown is restarted
              by remounting on `armToken`. */}
          <span
            key={armToken}
            className="fx-undo-tick"
            aria-hidden="true"
            style={{ animationDuration: `${UNDO_WINDOW_MS}ms` }}
          />
        </div>,
        document.body
      )}

      {items.length > 0 && (
        <ResultExplainer
          toolId="expenses"
          tour="expenses-explainer"
          inputs={[
            { label: 'Month', value: monthLabel(selMonth) },
            { label: 'Entries recorded', value: String(r.txCount) },
            { label: 'Money out, savings included', value: cfmt(r.monthlySpent) },
            ...(linked ? [{ label: 'Budget for the month', value: r.monthlyBudget > 0 ? cfmt(r.monthlyBudget) : 'Not set' }] : []),
          ]}
          assumptions={[
            { label: 'Days elapsed', value: `${r.daysElapsed} of ${r.daysInMonth}` },
            { label: 'Savings and transfers', value: 'Counted separately, not as spending' },
            { label: 'Categories', value: 'Scoped to this month; a change here leaves earlier months alone' },
          ]}
          meaning={
            <>
              You have logged {r.txCount} {r.txCount === 1 ? 'entry' : 'entries'} totalling{' '}
              {cfmt(r.monthlySpent)} in {monthLabel(selMonth)}
              {!linked
                ? <>.</>
                : r.monthlyBudget > 0
                ? <> against a {cfmt(r.monthlyBudget)} plan — {r.budgetUsedPct}% of it, with{' '}
                    {r.isCurrentMonth
                      ? `${r.daysRemaining} ${r.daysRemaining === 1 ? 'day' : 'days'} left to cover`
                      : 'the month complete'}.</>
                : <>. There is no budget set for this month yet, so there is nothing to measure the
                    total against — the figure is a record rather than a verdict.</>}{' '}
              {r.topCategories.length > 0 && (
                <>Most of it sits in {r.topCategories[0].l}. </>
              )}
              A single month is a snapshot; the pattern that repeats across three is the thing worth
              acting on, and this page only knows what you have entered into it.
            </>
          }
        />
      )}

      {/* The year's carry-over across every category. Same store, same
          categories, so it can never disagree with the month on screen. Wider
          screens dock it beside the +; on a phone it is a button here, at the
          end of the page, so the + is the only control floating over the list. */}
      {linked && <WalletDock items={items} cats={cats} budgetStore={budgetStore} month={selMonth} />}

      {/* Add a spend from anywhere on the page, on any tab — the same sheet as
          the in-page button. Absent only when there is nothing to file a spend
          under, exactly like that button. */}
      {flatCats.length > 0 && <AddExpenseFab onAdd={openAdd} />}

      {/* No footer of its own: the tool's guide below the page closes with
          the footer line (ToolEducation), and two in a row repeated it (m133). */}
    </div>
    </AiMonthScope>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Overview Tab — preserves all existing features + adds insights & streaks
   ═══════════════════════════════════════════════════════════════════════════ */

interface OverviewProps {
  r: DashResult; items: ExpenseItem[]; monthTx: ExpenseItem[]; selMonth: string;
  /** This month's spending per trip (lib/trips.ts `tripSpendInMonth`), for the "Includes" line. */
  tripShare: ReadonlyArray<{ trip: Trip; home: number }>;
  flatCats: Array<{ k: string; l: string; ic: IconName; section: CatKey }>;
  /** The category a fresh entry starts on — the one this user logs most. */
  defaultCatKey: string;
  /** Words the ledger has taught the quick-add line. See `learnCategoryWords`. */
  learnedWords: ReadonlyMap<string, string>;
  cfmt: (n: number) => string; sym: string; now: Date;
  catMeta: Map<string, CatMeta>;
  /** Commit a parsed one-line entry. False when it could not be logged. */
  addFromQuickAdd: (parsed: QuickAddResult) => boolean;
  /** The quick-add preview's amount: both currencies for a trip spend. */
  quickAddAmountLabel: (parsed: QuickAddResult, category: string) => string;
  /** A line handed over by the ⌘K palette, to be typed into the quick-add field. */
  quickSeed: { text: string; nonce: number } | null;
  openAdd: () => void; openEdit: (item: ExpenseItem) => void;
  duplicateTransaction: (item: ExpenseItem) => void; deleteTransaction: (id: string) => void;
  bulkDelete: (ids: string[]) => void; bulkDuplicate: (ids: string[]) => void;
  bulkCategory: (ids: string[], catKey: string) => void;
  bulkAddTags: (ids: string[], tags: string[]) => void;
  exportTransactions: (kind: ExportKind, items: ExpenseItem[], scopeLabel: string) => void;
  code: string; theme: string | undefined;
  /** Imperative handle to the transaction list (used by the warnings panel). */
  listApi: RefObject<TransactionListHandle | null>;
  /** Which optional panels this screen is showing. */
  panels: PanelPrefs;
  /** Flip one panel. The switch lives in that panel's own heading. */
  onFlipPanel: (key: PanelKey) => void;
  /** How well the month followed the plan. Computed by the page — see lib/score.ts. */
  score: ScoreResult;
  /** False in "Track expenses only": nothing measured against the budget is shown. */
  linked: boolean;
  /** Live category keys, for consistent legacy-key resolution. */
  validKeys: ReadonlySet<string>;
  /** Today, `YYYY-MM-DD`. Anything after it is scheduled rather than spent. */
  todayKey: string;
  /** Open a month from a scheduled row. */
  onGoToMonth: (month: string) => void;
}

function OverviewTab({
  r, items, monthTx, selMonth, flatCats, tripShare, defaultCatKey, learnedWords,
  cfmt, sym, now, catMeta,
  addFromQuickAdd, quickAddAmountLabel, quickSeed, openAdd, openEdit, duplicateTransaction, deleteTransaction,
  bulkDelete, bulkDuplicate, bulkCategory, bulkAddTags, exportTransactions,
  code, listApi, panels, onFlipPanel, score, linked, validKeys, todayKey, onGoToMonth,
}: OverviewProps) {
  // Track-only passes no budget, so the one budget-pace insight is left out
  // and every other insight is exactly as before.
  const insightBudget = linked ? r.spendableBudget : 0;
  const insights = useMemo(
    // `spendableBudget`, never `monthlyBudget`: the pace insight compares it
    // against consumption, and the whole budget includes the savings
    // allocation the ledger's SIP is booked against.
    () => generateInsights(items, selMonth, insightBudget, catMeta, now),
    [items, selMonth, insightBudget, catMeta, now]
  );

  const streaks = useMemo(() => computeStreaks(items, now), [items, now]);

  /** A month that has not started. Every figure in it is a plan, not a record. */
  const isFutureMonth = selMonth > todayKey.slice(0, 7);

  return (
    <>
      {/* Recording a payment is why most visits happen, so it leads the page.
          It used to sit below the score, pacing, bank balance, envelope and
          trend cards — in an empty month, ten cards of zeros away. */}
      {/* Add expense — one line for the common case, one button for everything
          else.

          This card used to carry the one-line field AND a full structured form
          (amount, date, a 23-tile category grid, note, submit) — while the
          transaction list below it opened `TransactionModal`, a *richer* form
          with merchant, payment method, tags, notes and recurring. Two forms
          for one job: the shorter one was the one that could not express a
          whole transaction, and it cost roughly 700px of scroll to reach the
          list it duplicated. So the structured form is now the sheet, reached
          from here and from the list's own Add button, and there is exactly one
          place to answer each question. */}
      <div className="card">
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14 }}>Add an expense</div>

        {flatCats.length > 0 ? (
          <>
            <QuickAddBar
              cats={flatCats}
              learned={learnedWords}
              cfmt={cfmt}
              now={now}
              onAdd={addFromQuickAdd}
              amountLabel={quickAddAmountLabel}
              fallbackCategory={defaultCatKey}
              seed={quickSeed ?? undefined}
            />
            <button type="button" className="btn" onClick={openAdd} data-tour="expenses-form">
              Add an expense
            </button>
            <p className="note" style={{ marginTop: 8, marginBottom: 0 }}>
              Opens the full form — merchant, payment method, tags and notes.
              A future date schedules the spend instead of counting it today.
            </p>
          </>
        ) : (
          <div className="note">Add categories in Budget Builder to start tracking.</div>
        )}
      </div>

      {/* KPI strip.
          A month in the future holds only scheduled entries, so "Monthly spent"
          and "Budget used" would both be lies there — nothing has been spent and
          no budget has been used. The figures are identical; only the words
          change, because the words are what make them true. */}
      <div className="dash-grid" style={{ marginBottom: 12 }} data-tour="expenses-kpis">
        {linked && <Kpi v={cfmt(r.monthlyBudget)} l="Monthly budget" />}
        {/* Spending is a figure, not a warning: it stays in the ink colour
            (an orange "₹0 spent" read as a problem before anything was
            logged). Over budget is the red case, on the card beside it. */}
        {/* Everything that left the account, savings included (M10): the
            label says so rather than calling an SIP "spent". */}
        <Kpi
          v={cfmt(r.monthlySpent)}
          l={isFutureMonth ? 'Scheduled' : 'Money out'}
          sub={!isFutureMonth && r.monthlySpent - r.spendableSpent > 0.005
            ? `${cfmt(r.monthlySpent - r.spendableSpent)} of it saved or invested`
            : undefined}
        />
        {!linked ? (
          // Track-only: the month's own record in place of the budget cells.
          <>
            {!isFutureMonth && <Kpi v={cfmt(r.dailyAvg)} l="Average a day" />}
            <Kpi v={String(r.txCount)} l={r.txCount === 1 ? 'Entry' : 'Entries'} />
          </>
        ) : r.monthlyBudget > 0 ? (
          <Kpi
            v={cfmt(Math.abs(r.remaining))}
            l={r.remaining >= 0 ? (isFutureMonth ? 'Unscheduled budget' : 'Remaining budget') : 'Over budget by'}
            color={r.remaining >= 0 ? 'var(--green)' : 'var(--red)'}
          />
        ) : (
          // An empty state that says what to do, rather than "— No budget set".
          <Link to="/tools/budget" className="stat-cell fx-kpi-action">
            <span className="v">Set a budget</span>
            <span className="l">Then see what is left</span>
          </Link>
        )}
        {linked && (
          <Kpi
            v={r.monthlyBudget > 0 ? `${Math.round(r.budgetUsedPct)}%` : '—'}
            l={isFutureMonth ? 'Budget committed' : 'Budget used'}
            color={TONE_COLOR[r.tone]}
          />
        )}
      </div>
      {tripShare.length > 0 && (
        <p className="note fx-trip-share" style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '-2px 0 12px' }}>
          <Icon name="travel" size={14} aria-hidden="true" />
          <span>
            Includes{' '}
            {tripShare.map(({ trip, home }, i) => (
              <span key={trip.id}>
                {i > 0 && (i === tripShare.length - 1 ? ' and ' : ', ')}
                {cfmt(home)} from the {tripLabel(trip)} trip
              </span>
            ))}
            .
          </span>
        </p>
      )}

      {/* Month pacing & cash flow */}
      <div className="card" data-tour="expenses-pacing">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <span style={{ fontSize: 14, fontWeight: 700 }}>
            {r.isCurrentMonth ? 'Pacing & cash flow' : isFutureMonth ? 'Month plan' : 'Month summary'}
          </span>
          <AskAiButton focus={{ kind: 'overview' }} />
        </div>
        <div className="fx-metrics">
          {/* `daysRemaining` counts today (see computeDashboard), so both this
              tile and the allowance beside it describe the same span — and the
              same span the commitments card below already labels "today
              included". */}
          <Metric
            label="Days remaining"
            value={r.isCurrentMonth ? String(r.daysRemaining) : isFutureMonth ? String(r.daysInMonth) : '0'}
            note={r.isCurrentMonth ? `of ${r.daysInMonth}, today included` : isFutureMonth ? 'Not started yet' : 'Month complete'}
            accent="var(--blue)"
          />
          {linked && <Metric
            label="Daily safe spend"
            value={r.dailySafeSpend != null ? cfmt(r.dailySafeSpend) : '—'}
            note={r.dailySafeSpend == null
              ? (r.spendableBudget > 0
                  ? (isFutureMonth ? 'Starts with the month' : 'Month complete')
                  : r.monthlyBudget > 0
                    ? 'Your budget is all savings'
                    : 'Set a budget to see this')
              : r.daysRemaining === 1
                ? 'Left for today — the last day of the month'
                : 'Per day, savings excluded'}
            accent={r.spendableRemaining >= 0 ? 'var(--green)' : 'var(--red)'}
          />}
          <Metric
            label="Monthly savings"
            value={cfmt(r.monthlySavings)}
            note={r.income > 0
              ? `${Math.round((r.monthlySavings / r.income) * 100)}% of income`
              : 'Logged to savings categories'}
            accent="var(--green)"
          />
          <Metric
            label="Net cash flow"
            value={r.netCashFlow != null ? cfmt(r.netCashFlow) : '—'}
            note={r.netCashFlow == null
              ? 'Add income in Budget Builder'
              : r.netCashFlow >= 0 ? 'Income exceeds spending' : 'Spending exceeds income'}
            accent={(r.netCashFlow ?? 0) >= 0 ? 'var(--green)' : 'var(--red)'}
          />
        </div>
      </div>

      {/* How the month is going against the plan — the one figure that answers
          "am I doing well?" without the user having to read six others. */}
      {linked && <PanelCard
        title="Month score"
        subtitle={`How closely ${monthLabel(selMonth)} followed your plan`}
        on={panels.score}
        onToggle={() => onFlipPanel('score')}
        tour="expenses-score"
        badge={panels.score ? <ScoreBadge result={score} /> : undefined}
      >
        <ScoreCard
          bare
          title="Month score"
          caption={`How closely ${monthLabel(selMonth)} followed your plan`}
          result={score}
          focus={{
            kind: 'score', scope: 'execution',
            score: score.score, grade: score.gradeLabel, summary: score.headline,
          }}
        />
      </PanelCard>}

      <PanelCard
        title="Bank balance"
        subtitle={`Opening and closing balance for ${monthLabel(selMonth)}, reconciled against the ledger`}
        on={panels.bank}
        onToggle={() => onFlipPanel('bank')}
        tour="expenses-bank"
      >
        <BankBalanceCard
          bare
          month={selMonth}
          items={items}
          income={r.income}
          validKeys={validKeys}
        />
      </PanelCard>

      {/* Spends the user has already dated forward. Separate from the recurring
          detector below: those are patterns FinatriX inferred, these are
          entries the user made on purpose. */}
      <ScheduledCard
        items={items}
        todayKey={todayKey}
        catMeta={catMeta}
        cfmt={cfmt}
        onOpen={openEdit}
        onGoToMonth={onGoToMonth}
      />

      {/* What is already spoken for */}
      <CommitmentsCard
        items={items}
        catMeta={catMeta}
        month={selMonth}
        now={now}
        remainingBudget={linked && r.spendableBudget > 0 ? r.spendableRemaining : null}
        cfmt={cfmt}
      />

      {/* Budget warnings — categories at or past 80% */}
      {linked && r.warnings.length > 0 && (
        <WarningsCard warnings={r.warnings} cfmt={cfmt} onSelect={(k) => listApi.current?.focusCategory(k)} />
      )}

      {/* Streaks */}
      {streaks.length > 0 && items.length > 0 && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          {streaks.map((s) => (
            <div key={s.type} className="fx-streak">
              <Icon name={s.type === 'logging' ? 'zap' : 'sun'} size={14} style={{ color: s.current > 0 ? 'var(--gold)' : 'var(--ink3)' }} />
              <span>{s.label}</span>
            </div>
          ))}
        </div>
      )}

      {/* Spending insights */}
      {insights.length > 0 && (
        <PanelCard
          title="Spending insights"
          subtitle="What this month's figures actually say, and what to do about it"
          on={panels.insights}
          onToggle={() => onFlipPanel('insights')}
          tour="expenses-insights"
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}>
            {insights.map((ins) => (
              <InsightCard key={ins.id} insight={ins} />
            ))}
          </div>
        </PanelCard>
      )}

      {/* Needs / Wants / Savings */}
      <div className="card" data-tour="expenses-sections">
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 14 }}>Needs · Wants · Savings</div>
        <div className="grid3 fx-tiles">
          {r.sections.map((s) => {
            const tone = budgetTone(s.budget, s.spent);
            const fill = budgetFillPct(s.budget, s.spent);
            return (
              <div key={s.section} className="well">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: SECTION_COLOR[s.section] }}>{s.label}</span>
                  {linked && <span className="note">{s.budget > 0 ? `${Math.round((s.spent / s.budget) * 100)}%` : '—'}</span>}
                </div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{cfmt(s.spent)}</div>
                {linked && <div className="note" style={{ marginBottom: 8 }}>of {cfmt(s.budget)}</div>}
                {/* `aria-valuetext` says what the value is; `aria-label` says
                    what the bar is for. Without the label a screen reader
                    announces three unattributed figures in a row. */}
                {linked && <div
                  className="bar"
                  role="progressbar"
                  aria-label={`${s.label} spending against budget`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(fill)}
                  aria-valuetext={`${s.label}: ${cfmt(s.spent)} of ${cfmt(s.budget)} — ${TONE_LABEL[tone]}`}
                >
                  <div className="bar-fill" style={{ width: `${fill}%`, background: TONE_FILL[tone] }} />
                </div>}
              </div>
            );
          })}
        </div>
      </div>

      {/* Monthly trend */}
      <PanelCard
        title="Monthly trend"
        subtitle="Six months of spending, split by Needs, Wants and Savings"
        on={panels.trend}
        onToggle={() => onFlipPanel('trend')}
      >
        <TrendChart trend={r.trend} cfmt={cfmt} code={code} />
      </PanelCard>

      {/* Per-category budget health */}
      {linked && <CategoryBudgetsCard
        categories={r.categories}
        cfmt={cfmt}
        monthText={monthLabel(selMonth)}
      />}

      {/* Top categories */}
      <div className="card">
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 2 }}>Top spending categories</div>
        <p className="note" style={{ marginBottom: 10 }}>
          Real spending only — savings, investments and transfers are excluded.
        </p>
        {r.topCategories.length === 0 ? (
          <div className="note">No spending logged yet.</div>
        ) : (
          r.topCategories.map((c) => {
            const max = r.topCategories[0].spent || 1;
            return (
              <div key={c.k} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0' }}>
                <Icon name={c.ic} size={16} style={{ color: c.section ? SECTION_COLOR[c.section] : 'var(--ink2)' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.l}</span>
                    <span style={{ fontWeight: 700 }}>{cfmt(c.spent)}</span>
                  </div>
                  <div className="bar bar-sm"><div className="bar-fill" style={{ width: `${(c.spent / max) * 100}%`, background: c.section ? SECTION_FILL[c.section] : 'var(--ink3)' }} /></div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Transactions */}
      <TransactionList
        items={monthTx}
        hasAnyEver={items.length > 0}
        cats={flatCats}
        cfmt={cfmt}
        sym={sym}
        monthLabelText={monthLabel(selMonth)}
        now={now}
        apiRef={listApi}
        onAdd={openAdd}
        onEdit={openEdit}
        onDuplicate={duplicateTransaction}
        onDelete={deleteTransaction}
        onBulkDelete={bulkDelete}
        onBulkDuplicate={bulkDuplicate}
        onBulkCategory={bulkCategory}
        onBulkAddTags={bulkAddTags}
        onExport={exportTransactions}
        trackOnly={!linked}
      />
    </>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Analytics Tab
   ═══════════════════════════════════════════════════════════════════════════ */

function AnalyticsTab({
  items, selMonth, catMeta, cfmt, code, theme, now, spendableBudget, linked, budgetVals, budgetTotalOf,
  budgetValsOf, onStartLogging,
}: {
  items: ExpenseItem[]; selMonth: string; catMeta: Map<string, CatMeta>;
  cfmt: (n: number) => string; code: string; theme: string | undefined; now: Date;
  /** The budget meant to be SPENT — savings excluded. See computeMonthForecast. */
  spendableBudget: number;
  /** False in "Track expenses only": the forecast and timeline leave the budget out. */
  linked: boolean;
  /** This month's plan per category, so a bill still to land is counted once. */
  budgetVals: Record<string, number>;
  /** Total budget for any month, used by the timeline's 12-month view. */
  budgetTotalOf: (month: string) => number;
  /** Any month's plan per category, so the timeline can pace bills on their day. */
  budgetValsOf: (month: string) => Record<string, number>;
  /** Send the user to the place they can actually act — the add form. */
  onStartLogging: () => void;
}) {
  const forecast = useMemo(
    // Spendable budget, category sections and the month's plan: the projection
    // is about day-to-day spending. Savings are money moved rather than spent,
    // and a scheduled charge lands once rather than accruing — see
    // computeMonthForecast for what that fixes.
    () => computeMonthForecast({
      items, month: selMonth, now, spendableBudget, catMeta, budgetVals,
    }),
    [items, selMonth, now, spendableBudget, catMeta, budgetVals]
  );
  // Spending against the spending plan, projected by the forecast above — so
  // the chart and the card can never give two different month-end figures.
  const timelineShape = useMemo(
    () => ({ catMeta, budgetValsOf, forecast }),
    [catMeta, budgetValsOf, forecast],
  );
  const trend12 = useMemo(
    () => computeMonthlyTrend(items, selMonth, 12, catMeta),
    [items, selMonth, catMeta]
  );
  const categoryComparison = useMemo(
    () => computeCategoryComparison(items, selMonth, catMeta),
    [items, selMonth, catMeta]
  );
  const monthItems = useMemo(
    () => items.filter((e) => (e.date || '').startsWith(selMonth)),
    [items, selMonth]
  );
  const paymentBreakdown = useMemo(() => computePaymentBreakdown(monthItems), [monthItems]);
  // "Daily spending": the same consumption `splitOutflow` counts, so the
  // busiest day is never the day the SIP went out (M11).
  const heatmap = useMemo(
    () => computeDailyHeatmap(splitOutflow(items, new Set(catMeta.keys()), catMeta).consumed, selMonth, HEATMAP_WEEK_START),
    [items, selMonth, catMeta],
  );
  const summary = useMemo(() => computeAnalyticsSummary(items, catMeta), [items, catMeta]);

  if (items.length === 0) {
    return <AnalyticsPreview logged={0} onStart={onStartLogging} />;
  }

  return (
    <>
      {/* Summary stats */}
      <div className="dash-grid" style={{ marginBottom: 14 }} data-tour="expenses-analytics">
        <Kpi v={cfmt(summary.avgPerMonth)} l="Avg money out a month" />
        <Kpi v={cfmt(summary.avgPerTransaction)} l="Avg per transaction" />
        <Kpi v={String(summary.txCountAllTime)} l="Total transactions" />
        <Kpi v={`${summary.monthsTracked} mo`} l="Months tracked" />
      </div>

      {/* Month-end forecast (current month only). Shown on the 1st before
          anything is logged when history can already say what a typical month
          costs — that is exactly when the user is planning the month. */}
      {forecast.isCurrentMonth && (forecast.spentSoFar > 0 || forecast.basis.historyMonths > 0) && (
        <MonthForecastCard forecast={forecast} spendableBudget={spendableBudget} showBudget={linked} cfmt={cfmt} />
      )}

      {(summary.topMerchant || summary.topCategory) && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          {summary.topMerchant && (
            <div className="fx-streak" style={{ flex: 1 }}>
              <Icon name="briefcase" size={14} style={{ color: 'var(--gold)' }} />
              <span>Top merchant: <b>{summary.topMerchant.name}</b> ({cfmt(summary.topMerchant.total)})</span>
            </div>
          )}
          {summary.topCategory && (
            <div className="fx-streak" style={{ flex: 1 }}>
              <Icon name="pie" size={14} style={{ color: 'var(--gold)' }} />
              <span>Top spending category: <b>{summary.topCategory.label}</b> ({cfmt(summary.topCategory.total)})</span>
            </div>
          )}
        </div>
      )}

      {/* Budget timeline — spending progression against the plan */}
      <BudgetTimeline
        items={items}
        month={selMonth}
        budgetOf={budgetTotalOf}
        cfmt={cfmt}
        code={code}
        theme={theme}
        now={now}
        shape={timelineShape}
        hideBudget={!linked}
      />

      {/* 12-month spending trend */}
      <div className="card">
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>12-month spending trend</div>
        <Trend12Chart trend={trend12} cfmt={cfmt} code={code} theme={theme} />
      </div>

      {/* Daily spending heatmap. The month follows the page's month picker, so
          current, previous and any custom month all render here. */}
      <div className="card" data-tour="expenses-heatmap">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 2 }}>
          <span style={{ fontSize: 14, fontWeight: 700 }}>Daily spending — {monthLabel(selMonth)}</span>
          <AskAiButton focus={{ kind: 'heatmap' }} />
        </div>
        <p className="note" style={{ marginBottom: 12 }}>
          Darker means more spent. Select a day for its detail — use the month picker above to look at another month.
        </p>
        <Heatmap days={heatmap} cfmt={cfmt} monthText={monthLabel(selMonth)} />
      </div>

      {/* Category comparison */}
      {categoryComparison.length > 0 && (
        <div className="card">
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>Category changes vs last month</div>
          {categoryComparison.slice(0, 8).map((c) => (
            <div key={c.category} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--hair2)' }}>
              <Icon name={c.icon} size={16} style={{ color: c.section ? SECTION_COLOR[c.section] : 'var(--ink2)' }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</div>
                <div className="note" style={{ fontSize: 11 }}>{cfmt(c.currentMonth)} this month · {cfmt(c.previousMonth)} last month</div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <span style={{
                  fontSize: 12, fontWeight: 700,
                  color: c.direction === 'up' ? 'var(--red)' : c.direction === 'down' ? 'var(--green)' : c.direction === 'new' ? 'var(--blue)' : 'var(--ink3)',
                }}>
                  {c.direction === 'new' ? 'New' : c.direction === 'flat' ? '—' : `${c.direction === 'up' ? '↑' : '↓'} ${Math.abs(Math.round(c.changePct))}%`}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Payment method breakdown */}
      {paymentBreakdown.length > 0 && paymentBreakdown.some((p) => p.method !== 'Not specified') && (
        <div className="card">
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>Payment methods — {monthLabel(selMonth)}</div>
          {paymentBreakdown.map((p) => (
            <div key={p.method} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 3 }}>
                  <span style={{ fontWeight: 600 }}>{p.method}</span>
                  <span style={{ fontWeight: 700 }}>{cfmt(p.total)}</span>
                </div>
                <div className="bar" style={{ height: 5 }}>
                  <div className="bar-fill" style={{ width: `${p.pct}%`, background: 'var(--gold)' }} />
                </div>
              </div>
              <span className="note" style={{ width: 40, textAlign: 'right', flexShrink: 0 }}>{Math.round(p.pct)}%</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The Analytics tab before there is anything to analyse.
 *
 * "No data yet" is true and useless: it describes the gap without saying what
 * closing it buys, so the tab reads as broken rather than as empty. This shows
 * the actual shape of what each chart will become, names what unlocks when, and
 * puts the one action that helps — logging a spend — inside the empty state
 * instead of describing where to find it.
 *
 * The sample bars are explicitly labelled as an example and marked
 * `aria-hidden`: an illustration a screen reader announced as figures would be
 * indistinguishable from real data, which is the one thing this must never be.
 */
/** "Rent", "Rent and Phone", "Rent, Phone and 2 more" — a list a person reads. */
function listOfLabels(labels: readonly string[]): string {
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels[0]}, ${labels[1]} and ${labels.length - 2} more`;
}

/**
 * The month-end forecast, with its working on the card.
 *
 * A projection nobody can take apart is a projection nobody believes, and this
 * one is built from parts that behave completely differently: bills that have
 * landed, day-to-day spending that accrues, large purchases counted once, and
 * bills still to come. Only the day-to-day part is carried forward over the days
 * remaining — listing every part is what makes that claim checkable, and the
 * parts add up to the headline.
 */
function MonthForecastCard({ forecast: f, spendableBudget, showBudget, cfmt }: {
  forecast: MonthForecast;
  spendableBudget: number;
  /** False in "Track expenses only": the projection stands without a budget verdict. */
  showBudget: boolean;
  cfmt: (n: number) => string;
}) {
  // The projection is the same either way; only the comparison with the
  // budget, and the red it turns, belong to a linked tracker.
  const overBudget = showBudget && f.overBudget;
  const daysLeft = f.daysInMonth - f.daysElapsed;
  const paced = f.variableSoFar - f.oneOffSoFar - f.datedAhead;
  const pct = (w: number) => `${Math.round(w * 100)}%`;
  /** What day-to-day spending can run at from tomorrow and still land on budget. */
  const onBudgetPace = daysLeft > 0
    ? (spendableBudget - f.spentSoFar - f.fixedStillDue) / daysLeft
    : null;

  return (
    <div className="card" style={{ marginBottom: 14 }} data-tour="expenses-forecast">
      <style>{FORECAST_STYLES}</style>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <Icon name="trending" size={16} style={{ color: overBudget ? 'var(--red)' : 'var(--gold)' }} />
        <div style={{ fontSize: 14, fontWeight: 700 }}>Month-end forecast</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-.02em', color: overBudget ? 'var(--red)' : 'var(--ink)' }}>{cfmt(f.projected)}</span>
        <span className="note" style={{ fontSize: 12 }}>
          projected · {cfmt(f.spentSoFar)} spent over {f.daysElapsed} of {f.daysInMonth} days
        </span>
      </div>
      {f.range && (
        <p className="note fx-fc-range">
          Likely between <b>{cfmt(f.range.low)}</b> and <b>{cfmt(f.range.high)}</b> — how far
          this forecast was off on the same day of your last {f.range.monthsTested} months.
        </p>
      )}

      <ul className="fx-fc-parts">
        {f.fixedSoFar > 0 && (
          <li><span>Bills already paid</span><b>{cfmt(f.fixedSoFar)}</b></li>
        )}
        {paced > 0 && (
          <li><span>Day-to-day spending so far</span><b>{cfmt(paced)}</b></li>
        )}
        {f.oneOffSoFar > 0 && (
          <li><span>Large one-off purchases, counted once</span><b>{cfmt(f.oneOffSoFar)}</b></li>
        )}
        {f.datedAhead > 0 && (
          <li><span>Already dated later this month</span><b>{cfmt(f.datedAhead)}</b></li>
        )}
        {daysLeft > 0 && (
          <li>
            <span>Next {daysLeft} {daysLeft === 1 ? 'day' : 'days'}, at {cfmt(Math.round(f.remainingDailyRate))} a day</span>
            <b>{cfmt(Math.round(f.variableStillExpected))}</b>
          </li>
        )}
        {f.fixedStillDue > 0 && (
          <li>
            <span>Bills still to come — {listOfLabels(f.stillDueLabels)}</span>
            <b>{cfmt(f.fixedStillDue)}</b>
          </li>
        )}
      </ul>

      <p className="note fx-fc-basis">
        {f.basis.historyMonths > 0 && f.basis.typicalDailyRate != null
          ? <>Blends this month&rsquo;s pace of {cfmt(Math.round(f.dailyRunRate))} a day with your usual {cfmt(Math.round(f.basis.typicalDailyRate))} from {f.basis.historyMonths} tracked months. This month counts for {pct(f.basis.weightOnThisMonth)} of the days ahead, and more each day.</>
          : <>Based on this month&rsquo;s pace alone. With two full months logged, the forecast blends in your usual pace, which makes early-month forecasts much steadier.</>}
      </p>

      {showBudget && f.vsBudgetPct != null && (
        <div style={{ marginTop: 12 }}>
          <div className="bar" style={{ height: 7 }}>
            <div className="bar-fill" style={{ width: `${Math.min(100, f.vsBudgetPct)}%`, background: f.overBudget ? 'var(--red)' : 'var(--green)' }} />
          </div>
          <div className="note" style={{ fontSize: 11.5, marginTop: 6 }}>
            {f.overBudget
              ? <>
                  On track to exceed your spending budget by {cfmt(f.projected - spendableBudget)} ({f.vsBudgetPct}%).
                  {' '}{onBudgetPace != null && onBudgetPace > 0
                    ? <>Keeping day-to-day spending to about <b>{cfmt(Math.floor(onBudgetPace))} a day</b> from tomorrow lands you on budget.</>
                    : <>Bills and spending already logged use up the budget, so the rest of the month is about limiting the overshoot.</>}
                  {' '}Savings are excluded, and scheduled bills are counted once.
                </>
              : f.range && f.range.high > spendableBudget
                ? `Projected to use ${f.vsBudgetPct}% of your ${cfmt(spendableBudget)} spending budget. The top of the likely range goes over, so there is little room for surprises.`
                : f.vsBudgetPct >= 90
                  ? `Projected to use ${f.vsBudgetPct}% of your ${cfmt(spendableBudget)} spending budget — on track, with little to spare.`
                  : `Projected to use ${f.vsBudgetPct}% of your ${cfmt(spendableBudget)} spending budget — comfortably on track.`}
          </div>
        </div>
      )}
    </div>
  );
}

function AnalyticsPreview({ logged, onStart }: { logged: number; onStart: () => void }) {
  const milestones = [
    { at: 1, label: 'Payment methods & daily heatmap', icon: 'pie' as IconName },
    { at: 5, label: 'Top merchants and category mix', icon: 'briefcase' as IconName },
    { at: 10, label: 'Month-end forecast and pacing', icon: 'trending' as IconName },
    { at: 30, label: 'Recurring detection and month-on-month trends', icon: 'refresh' as IconName },
  ];

  return (
    <div className="card fx-apv" data-tour="expenses-analytics">
      <style>{ANALYTICS_PREVIEW_STYLES}</style>

      <div className="fx-apv-head">
        <Icon name="trending" size={22} style={{ color: 'var(--gold)' }} />
        <div>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Your analytics start here</div>
          <p className="note" style={{ margin: '3px 0 0' }}>
            Every spend you log adds to these. Nothing below is real yet — it is what this
            tab becomes once you start.
          </p>
        </div>
      </div>

      {/* A sample of the real chart, drawn from fixed values. */}
      <div className="fx-apv-chart" aria-hidden="true">
        {[38, 62, 45, 78, 55, 88].map((h, i) => (
          <span key={i} className="fx-apv-bar" style={{ height: `${h}%`, animationDelay: `${i * 70}ms` }} />
        ))}
      </div>
      <p className="note fx-apv-caption">Example only — a six-month trend, split into Needs, Wants and Savings.</p>

      <ul className="fx-apv-list">
        {milestones.map((m) => {
          const done = logged >= m.at;
          return (
            <li key={m.at} className={`fx-apv-item${done ? ' is-done' : ''}`}>
              <Icon
                name={done ? 'check' : m.icon}
                size={15}
                style={{ color: done ? 'var(--green)' : 'var(--ink3)', flexShrink: 0 }}
                aria-hidden="true"
              />
              <span className="fx-apv-label">{m.label}</span>
              <span className="fx-apv-at">
                {done ? 'Ready' : `${m.at} transaction${m.at === 1 ? '' : 's'}`}
              </span>
            </li>
          );
        })}
      </ul>

      <button type="button" className="btn btn-sm fx-apv-cta" onClick={onStart}>
        Log your first expense
      </button>
    </div>
  );
}

const FORECAST_STYLES = `
.fx-tools .fx-fc-parts{list-style:none;margin:12px 0 0;padding:10px 0 0;border-top:1px solid var(--hair2);
  display:grid;gap:7px;}
.fx-tools .fx-fc-parts li{display:flex;align-items:baseline;justify-content:space-between;gap:12px;
  font-size:12px;color:var(--ink2);}
.fx-tools .fx-fc-parts b{color:var(--ink);font-weight:700;white-space:nowrap;}
.fx-tools .fx-fc-range{margin:6px 0 0;font-size:12px;line-height:1.5;}
.fx-tools .fx-fc-range b{color:var(--ink);font-weight:700;white-space:nowrap;}
.fx-tools .fx-fc-basis{margin:10px 0 0;font-size:11.5px;line-height:1.5;}
`;

const ANALYTICS_PREVIEW_STYLES = `
.fx-tools .fx-apv-head{display:flex;gap:12px;align-items:flex-start;margin-bottom:16px;}
.fx-tools .fx-apv-chart{display:flex;align-items:flex-end;gap:8px;height:120px;padding:0 4px;
  border-bottom:1px solid var(--hair2);}
.fx-tools .fx-apv-bar{flex:1;border-radius:5px 5px 0 0;
  background:linear-gradient(180deg,color-mix(in srgb,var(--gold) 42%,transparent),color-mix(in srgb,var(--gold) 12%,transparent));
  border:1px solid color-mix(in srgb,var(--gold) 30%,transparent);border-bottom:none;
  transform-origin:bottom;animation:fxApvGrow 300ms cubic-bezier(.2,.9,.3,1) both;}
@keyframes fxApvGrow{from{transform:scaleY(.05);opacity:0}to{transform:scaleY(1);opacity:1}}
.fx-tools .fx-apv-caption{margin:8px 0 16px;font-size:11px;}
.fx-tools .fx-apv-list{list-style:none;margin:0 0 16px;padding:0;display:grid;gap:2px;}
.fx-tools .fx-apv-item{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;
  background:var(--well);border:1px solid var(--well-border);}
.fx-tools .fx-apv-item.is-done{border-color:color-mix(in srgb,var(--green) 35%,transparent);}
.fx-tools .fx-apv-label{flex:1;min-width:0;font-size:12.5px;font-weight:600;color:var(--ink2);}
.fx-tools .fx-apv-at{font-size:11px;font-weight:700;color:var(--ink3);flex-shrink:0;}
.fx-tools .fx-apv-item.is-done .fx-apv-at{color:var(--green);}
.fx-tools .fx-apv-cta{width:auto;min-width:180px;}
@media (max-width:480px){
  .fx-tools .fx-apv-chart{height:88px;}
  .fx-tools .fx-apv-cta{width:100%;}
}
@media (prefers-reduced-motion:reduce){.fx-tools .fx-apv-bar{animation:none;}}
`;

/* ═══════════════════════════════════════════════════════════════════════════
   Recurring Tab
   ═══════════════════════════════════════════════════════════════════════════ */

function RecurringTab({
  items, catMeta, cfmt, onEdit,
}: {
  items: ExpenseItem[]; catMeta: Map<string, CatMeta>;
  cfmt: (n: number) => string;
  onEdit: (item: ExpenseItem) => void;
}) {
  const patterns = useMemo(() => detectRecurring(items, catMeta), [items, catMeta]);
  const recurringItems = useMemo(() => items.filter((e) => e.recurring).sort((a, b) => b.date.localeCompare(a.date)), [items]);
  const validKeys = useMemo(() => new Set(catMeta.keys()), [catMeta]);
  // The estimate is called spending, so savings, investments and transfers
  // are listed but not added in (m65) — `splitOutflow`'s rule.
  const { totalMonthly, setAsideMonthly } = useMemo(() => {
    let spend = 0, aside = 0;
    for (const p of patterns) {
      if (isSpendingCategory({ k: p.category, section: catMeta.get(p.category)?.section ?? null })) spend += p.estimatedMonthly;
      else aside += p.estimatedMonthly;
    }
    return { totalMonthly: spend, setAsideMonthly: aside };
  }, [patterns, catMeta]);

  if (patterns.length === 0 && recurringItems.length === 0) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '40px 20px' }} data-tour="expenses-recurring">
        <Icon name="refresh" size={40} style={{ color: 'var(--ink3)', marginBottom: 12 }} />
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>No recurring expenses detected</div>
        <p className="note" style={{ maxWidth: 340, margin: '0 auto' }}>
          Mark transactions as recurring when adding them, or log the same expense across multiple months for automatic detection.
        </p>
      </div>
    );
  }

  return (
    <>
      {/* Summary. Only once a pattern exists: before that every figure is a
          ₹0 that reads as a broken total (m52). */}
      {patterns.length > 0 ? (
        <>
          <div className="dash-grid" style={{ marginBottom: setAsideMonthly > 0 ? 8 : 14 }} data-tour="expenses-recurring">
            <Kpi v={cfmt(totalMonthly)} l="Est. monthly recurring spending" color="var(--orange)" />
            <Kpi v={String(patterns.length)} l="Recurring patterns" />
            <Kpi v={cfmt(totalMonthly * 12)} l="Est. annual recurring spending" />
          </div>
          {setAsideMonthly > 0 && (
            <p className="note" style={{ margin: '0 0 14px' }}>
              Savings, investments and transfers ({cfmt(setAsideMonthly)} a month) are listed below but not counted as spending.
            </p>
          )}
        </>
      ) : (
        <p className="note" style={{ margin: '0 0 14px' }} data-tour="expenses-recurring">
          A spend becomes a pattern, with a monthly estimate, once it repeats.
        </p>
      )}

      {/* Detected patterns */}
      {patterns.length > 0 && (
        <div className="card">
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>Detected patterns</div>
          {patterns.map((p, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: i < patterns.length - 1 ? '1px solid var(--hair2)' : 'none' }}>
              <div style={{
                width: 36, height: 36, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'color-mix(in srgb, var(--gold) 12%, transparent)',
              }}>
                <Icon name={p.icon} size={17} style={{ color: 'var(--gold)' }} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, overflowWrap: 'anywhere' }}>{p.merchant || p.label}</div>
                <div className="note" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>
                  {p.label}{p.merchant ? ` · ${p.merchant}` : ''} · {p.monthsDetected} months detected
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{cfmt(p.estimatedMonthly)}</div>
                <div className="note" style={{ fontSize: 11 }}>/ month</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Explicitly marked recurring transactions */}
      {recurringItems.length > 0 && (
        <div className="card">
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 10 }}>Marked as recurring ({recurringItems.length})</div>
          {recurringItems.slice(0, 20).map((e) => {
            const meta = catMeta.get(migrateCategory(e.category, validKeys));
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => onEdit(e)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 4px', width: '100%',
                  background: 'none', border: 'none', borderBottom: '1px solid var(--hair2)',
                  cursor: 'pointer', textAlign: 'left', color: 'inherit', font: 'inherit', borderRadius: 6,
                }}
              >
                <Icon name={meta?.ic ?? 'other'} size={15} style={{ color: meta?.section ? SECTION_COLOR[meta.section] : 'var(--ink2)' }} />
                <span style={{ flex: 1, fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {e.merchant || e.note || meta?.l || 'Recurring'}
                </span>
                <span className="note" style={{ fontSize: 11 }}>{fmtDate(e.date)}</span>
                <span style={{ fontSize: 13, fontWeight: 700, flexShrink: 0 }}>{cfmt(e.amount)}</span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Shared sub-components
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Spends the user has dated forward.
 *
 * A future-dated transaction was always allowed and never surfaced anywhere:
 * it disappeared into a month the tracker would not navigate to, and reappeared
 * on the first of that month with no record of when it had been decided. This
 * card is where a scheduled spend lives until its month arrives.
 *
 * It is deliberately NOT the recurring detector below. Those are patterns
 * FinatriX inferred from history and might be wrong about; these are entries
 * the user made on purpose, and they are already in the ledger — counted in
 * their own month's totals, and in nobody else's. The card says so, because a
 * figure that is "already counted, just not yet" is exactly the sort of thing a
 * person needs told rather than left to work out.
 */
function ScheduledCard({
  items, todayKey, catMeta, cfmt, onOpen, onGoToMonth,
}: {
  items: ExpenseItem[];
  todayKey: string;
  catMeta: Map<string, CatMeta>;
  cfmt: (n: number) => string;
  onOpen: (item: ExpenseItem) => void;
  onGoToMonth: (month: string) => void;
}) {
  const scheduled = useMemo(
    () => items
      .filter((e) => (e.date || '') > todayKey)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '')),
    [items, todayKey],
  );

  const byMonth = useMemo(() => {
    const map = new Map<string, ExpenseItem[]>();
    for (const e of scheduled) {
      const m = (e.date || '').slice(0, 7);
      const list = map.get(m);
      if (list) list.push(e);
      else map.set(m, [e]);
    }
    return [...map.entries()];
  }, [scheduled]);

  if (scheduled.length === 0) return null;

  const total = scheduled.reduce((sum, e) => sum + e.amount, 0);

  return (
    <div className="card">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 4 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>Scheduled</div>
        <span className="pill pill-mute">
          {scheduled.length} {scheduled.length === 1 ? 'entry' : 'entries'} · {cfmt(total)}
        </span>
      </div>
      <p className="note" style={{ marginBottom: 12 }}>
        Dated ahead of today. Each one already counts toward its own month — never toward this one.
      </p>

      {byMonth.map(([month, rows]) => (
        <div key={month} className="fx-sched-group">
          <div className="fx-sched-mh">
            <button
              type="button"
              className="fx-sched-mb"
              onClick={() => onGoToMonth(month)}
              aria-label={`Open ${monthLabel(month)}`}
            >
              {monthLabel(month)}
            </button>
            <span className="note">{cfmt(rows.reduce((sum, e) => sum + e.amount, 0))}</span>
          </div>
          {rows.map((e) => {
            const meta = catMeta.get(e.category);
            const label = e.merchant || e.note || meta?.l || 'Scheduled spend';
            return (
              <button
                key={e.id}
                type="button"
                className="fx-sched-row"
                onClick={() => onOpen(e)}
                aria-label={`Edit ${label}, ${cfmt(e.amount)}, ${e.date}`}
              >
                <Icon
                  name={meta?.ic ?? 'clock'}
                  size={15}
                  style={{ color: meta ? SECTION_COLOR[meta.section] : 'var(--ink3)', flexShrink: 0 }}
                />
                <span className="fx-sched-l">{label}</span>
                <span className="fx-sched-d">{e.date.slice(8, 10)} {monthLabel(month).split(' ')[0].slice(0, 3)}</span>
                <span className="fx-sched-a">{cfmt(e.amount)}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Kpi({ v, l, color, sub }: { v: string; l: string; color?: string; sub?: string }) {
  return (
    <div className="stat-cell">
      <div className="v" style={color ? { color } : undefined}>{v}</div>
      <div className="l">{l}</div>
      {sub && <div className="l" style={{ marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

/** A labelled figure with a supporting line — the dashboard's secondary tier. */
function Metric({ label, value, note, accent }: { label: string; value: string; note: string; accent: string }) {
  return (
    <div className="fx-metric" style={{ ['--m-accent' as string]: accent }}>
      <div className="fx-metric-l">{label}</div>
      <div className="fx-metric-v">{value}</div>
      <div className="fx-metric-n">{note}</div>
    </div>
  );
}

/**
 * Categories that need attention. Each row is a button: pressing it filters the
 * transaction list to that category and scrolls to it, so "Food is at 92%"
 * leads straight to the transactions that made it 92%.
 */
/**
 * "Still to come" — the recurring bills this month has not seen yet, and what
 * they leave genuinely free.
 *
 * The pacing card above divides the remaining spendable budget by the days
 * left, which quietly assumes none of it is spoken for. This is the counterweight:
 * it names what is still due and shows the smaller, truer number beside it. It
 * adds a figure rather than changing that one, because the gap between the two
 * is the thing worth learning.
 *
 * Renders nothing at all when there is nothing to say — a past month, or a
 * ledger with no monthly pattern in it yet.
 */
function CommitmentsCard({
  items, catMeta, month, now, remainingBudget, cfmt,
}: {
  items: ExpenseItem[];
  catMeta: Map<string, CatMeta>;
  month: string;
  now: Date;
  /** Spendable budget − spend against it, or null when none is set. */
  remainingBudget: number | null;
  cfmt: (n: number) => string;
}) {
  const outlook = useMemo(
    () => computeCommitments(items, catMeta, month, now, remainingBudget),
    [items, catMeta, month, now, remainingBudget],
  );

  if (!outlook.applicable || outlook.bills.length === 0) return null;

  const free = outlook.free;
  const short = free != null && free < 0;

  return (
    <div className="card" data-tour="expenses-commitments">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Still to come this month</span>
        <span className="note" style={{ fontSize: 12 }}>
          {outlook.bills.length} recurring {outlook.bills.length === 1 ? 'bill' : 'bills'} · {cfmt(outlook.committed)}
        </span>
      </div>

      {free != null && (
        <div className="fx-metrics" style={{ marginBottom: 12 }}>
          <Metric
            label="Already spoken for"
            value={cfmt(outlook.committed)}
            note="Detected from your own logged history"
            accent="var(--orange)"
          />
          <Metric
            label={short ? 'Short by' : 'Free to spend'}
            value={cfmt(Math.abs(free))}
            note={short ? 'Bills due exceed what is left' : 'After the bills below'}
            accent={short ? 'var(--red)' : 'var(--green)'}
          />
          <Metric
            label="Free per day"
            value={outlook.freePerDay != null && outlook.freePerDay > 0 ? cfmt(outlook.freePerDay) : cfmt(0)}
            note={`Across ${outlook.daysLeft} ${outlook.daysLeft === 1 ? 'day' : 'days'} left, today included`}
            accent={short ? 'var(--red)' : 'var(--green)'}
          />
        </div>
      )}

      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {outlook.bills.map((bill) => (
          <li
            key={bill.key}
            style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '9px 0', borderTop: '1px solid var(--hair2)' }}
          >
            <Icon name={bill.icon} size={16} style={{ color: 'var(--ink3)', flex: '0 0 auto' }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 13, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {bill.merchant || bill.label}
              </span>
              <span className="note" style={{ fontSize: 11.5 }}>
                {bill.merchant ? `${bill.label} · ` : ''}usually the {ordinal(bill.day)}
              </span>
            </span>
            <span style={{ fontSize: 13, fontWeight: 600, fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' }}>
              {cfmt(bill.amount)}
            </span>
          </li>
        ))}
      </ul>

      <p className="note" style={{ fontSize: 11.5, marginTop: 10 }}>
        Estimated from expenses you logged in earlier months. A bill whose usual day has already
        passed without being logged is left out rather than guessed at.
      </p>
    </div>
  );
}

/** 1st, 2nd, 3rd, 4th … for a day of the month. */
function ordinal(day: number): string {
  const rem100 = day % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${day}th`;
  return `${day}${['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;
}

function WarningsCard({
  warnings, cfmt, onSelect,
}: {
  warnings: BudgetWarning[];
  cfmt: (n: number) => string;
  onSelect: (k: string) => void;
}) {
  const over = warnings.filter((w) => w.tone === 'over').length;
  return (
    <div className="card fx-warn-card" data-tour="expenses-warnings">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
        <Icon name="warn" size={16} style={{ color: over > 0 ? 'var(--red)' : 'var(--orange)' }} />
        <div style={{ fontSize: 14, fontWeight: 700 }}>Budget warnings</div>
        <span className="fx-warn-count">{warnings.length}</span>
      </div>
      <p className="note" style={{ marginBottom: 10 }}>
        {over > 0
          ? `${over} ${over === 1 ? 'category is' : 'categories are'} over budget, and others are approaching their limit.`
          : 'These categories are approaching their limit this month.'}
      </p>
      <ul className="fx-warn-list">
        {warnings.slice(0, 6).map((w) => {
          const color = TONE_COLOR[w.tone];
          const pct = Math.round(w.pct);
          return (
            <li key={w.k}>
              <button
                type="button"
                className="fx-warn-row"
                onClick={() => onSelect(w.k)}
                aria-label={`${w.label}: ${pct}% of budget used, ${cfmt(w.spent)} of ${cfmt(w.budget)}. Show these transactions.`}
              >
                <Icon name={w.ic} size={16} style={{ color, flexShrink: 0 }} />
                <span className="fx-warn-name">{w.label}</span>
                <span className="fx-warn-bar" aria-hidden="true">
                  <span style={{ width: `${budgetFillPct(w.budget, w.spent)}%`, background: color }} />
                </span>
                <span className="fx-warn-pct" style={{ color }}>{pct}%</span>
                <span className="fx-warn-tag" style={{ color }}>{TONE_LABEL[w.tone]}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function InsightCard({ insight }: { insight: SpendingInsight }) {
  const toneColor: Record<string, string> = {
    ok: 'var(--green)', info: 'var(--blue)', warn: 'var(--orange)', tip: 'var(--gold)',
  };
  const color = toneColor[insight.tone] || 'var(--ink2)';
  return (
    <div style={{
      display: 'flex', gap: 12, padding: '10px 12px', borderRadius: 12,
      background: `color-mix(in srgb, ${color} 6%, transparent)`,
      border: `1px solid color-mix(in srgb, ${color} 20%, transparent)`,
    }}>
      <Icon name={insight.icon} size={18} style={{ color, flexShrink: 0, marginTop: 1 }} />
      {/* A merchant is one long word as often as not (M39). */}
      <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)', marginBottom: 2 }}>{insight.title}</div>
        <div style={{ fontSize: 12, color: 'var(--ink2)', lineHeight: 1.5 }}>{insight.body}</div>
        {/* The takeaway, always on screen.
            It used to be behind the assistant button below: the card stated an
            observation and the "so what" cost a round trip, a daily quota and a
            wait — so most people never read it. This line is derived from the
            same figures as the body, so it is instant, offline and identical
            every time. The button is now for going deeper, not for finishing
            the sentence. */}
        <div className="fx-insight-do">
          <Icon name="zap" size={12} style={{ color, flexShrink: 0, marginTop: 2 }} />
          <span>{insight.action}</span>
        </div>
        {/* Pulled left so the sparkle lines up with the body text above it. */}
        <div style={{ marginTop: 6, marginLeft: -10 }}>
          <AskAiButton
            focus={{ kind: 'insight', id: insight.id, title: insight.title, body: `${insight.body} ${insight.action}` }}
            label="Explain in more depth"
          />
        </div>
      </div>
    </div>
  );
}

/* ── Category budgets, with a sort the user controls ── */

type CatSort = 'section' | 'spent' | 'budget' | 'over' | 'name';

const CAT_SORTS: ReadonlyArray<{ key: CatSort; label: string }> = [
  { key: 'spent', label: 'Most spent' },
  { key: 'section', label: 'Needs · Wants · Savings' },
  { key: 'over', label: 'Closest to limit' },
  { key: 'budget', label: 'Largest budget' },
  { key: 'name', label: 'Name (A–Z)' },
];

/** Display preference, not data — deliberately outside SYNC_KEYS. */
const CAT_SORT_KEY = 'fx_exp_catsort';

const SECTION_ORDER: Record<string, number> = { needs: 0, wants: 1, save: 2 };

function sortCategories(list: DashCategory[], sort: CatSort): DashCategory[] {
  const rows = [...list];
  switch (sort) {
    case 'name':
      return rows.sort((a, b) => a.l.localeCompare(b.l));
    case 'budget':
      return rows.sort((a, b) => b.budget - a.budget || b.spent - a.spent);
    case 'over':
      // A category with no budget has no "limit" to be close to, so it sorts
      // last rather than sharing 0% with a category that is genuinely untouched.
      return rows.sort((a, b) => {
        const ap = a.budget > 0 ? a.pct : -1;
        const bp = b.budget > 0 ? b.pct : -1;
        return bp - ap || b.spent - a.spent;
      });
    case 'section':
      return rows.sort((a, b) => {
        // Uncategorised spend has no section and belongs after all three,
        // not silently folded into Needs.
        const as = a.section ? SECTION_ORDER[a.section] : 3;
        const bs = b.section ? SECTION_ORDER[b.section] : 3;
        return as - bs || b.spent - a.spent;
      });
    case 'spent':
    default:
      return rows.sort((a, b) => b.spent - a.spent);
  }
}

/**
 * Per-category budget health.
 *
 * Sorting by section is the reason this exists: the card lists every category
 * the month touched, and "how are my Needs doing?" was unanswerable without
 * reading the whole list and remembering which key sat in which section. When
 * that sort is active the sections are labelled, because a grouped list with no
 * headings is just a differently-ordered list.
 */
function CategoryBudgetsCard({
  categories, cfmt, monthText,
}: {
  categories: DashCategory[];
  cfmt: (n: number) => string;
  monthText: string;
}) {
  const [sort, setSort] = useState<CatSort>(() => {
    const saved = getJSON<string>(CAT_SORT_KEY, 'spent');
    return CAT_SORTS.some((s) => s.key === saved) ? (saved as CatSort) : 'spent';
  });

  const changeSort = (next: CatSort) => {
    setSort(next);
    setJSON(CAT_SORT_KEY, next);
  };

  const shown = useMemo(
    () => sortCategories(categories.filter((c) => c.budget > 0 || c.spent > 0), sort),
    [categories, sort],
  );

  // Section headings are only meaningful — and only honest — under the section
  // sort; anywhere else the same heading would sit above a non-contiguous run.
  let lastSection: string | null | undefined;

  return (
    <div className="card" data-tour="expenses-catbudgets">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 700 }}>Category budgets</div>
        {shown.length > 1 && (
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
            <label className="note" htmlFor="fx-catsort" style={{ fontWeight: 600 }}>Sort</label>
            <select
              id="fx-catsort"
              className="fs"
              style={{ width: 'auto', minWidth: 150, height: 34, fontSize: 'max(12px, var(--field-min-fs))' }}
              value={sort}
              onChange={(e) => changeSort(e.target.value as CatSort)}
            >
              {CAT_SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </div>
        )}
      </div>
      {shown.length === 0 ? (
        <div className="note">No budgets or spending yet for {monthText}.</div>
      ) : (
        shown.map((c) => {
          const heading = sort === 'section' && c.section !== lastSection
            ? (lastSection = c.section, c.section)
            : null;
          return (
            <div key={c.k}>
              {sort === 'section' && heading !== null && (
                <div
                  className="note"
                  style={{
                    fontWeight: 700, marginTop: 10, marginBottom: 2,
                    color: c.section ? SECTION_COLOR[c.section] : 'var(--ink3)',
                    textTransform: 'uppercase', letterSpacing: '.04em', fontSize: 11,
                  }}
                >
                  {c.section ? SECTION_LABEL[c.section] : 'Uncategorised'}
                </div>
              )}
              <CategoryRow c={c} cfmt={cfmt} />
            </div>
          );
        })
      )}
    </div>
  );
}

function CategoryRow({ c, cfmt }: { c: DashCategory; cfmt: (n: number) => string }) {
  // One tone drives the pill, the bar and the exported status — see budgetStatus.ts.
  const color = TONE_COLOR[c.tone];
  const fill = budgetFillPct(c.budget, c.spent);
  return (
    <div style={{ padding: '9px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 5 }}>
        <Icon name={c.ic} size={16} style={{ color: c.section ? SECTION_COLOR[c.section] : 'var(--ink2)' }} />
        <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{c.l}</span>
        {/* Icon-only: a labelled pill on every category row would shout over
            the figures it sits beside. The accessible name still names it. */}
        <AskAiButton focus={{ kind: 'category', key: c.k, label: c.l }} iconOnly />
        <span className="pill" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color, fontSize: 11 }}>
          {TONE_LABEL[c.tone]}
        </span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink2)', marginBottom: 4 }}>
        <span>{cfmt(c.spent)} spent</span>
        {c.budget > 0 ? <span>{cfmt(Math.abs(c.remaining))} {c.remaining >= 0 ? 'left' : 'over'} · budget {cfmt(c.budget)}</span> : <span>no budget set</span>}
      </div>
      <div
        className="bar"
        style={{ height: 6 }}
        role="progressbar"
        aria-label={`${c.l} spending against budget`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fill)}
        aria-valuetext={c.budget > 0
          ? `${cfmt(c.spent)} of ${cfmt(c.budget)} — ${TONE_LABEL[c.tone]}`
          : `${cfmt(c.spent)} spent, no budget set`}
      >
        <div className="bar-fill" style={{ width: `${fill}%`, background: color }} />
      </div>
    </div>
  );
}

/* ── Charts ── */

/* ══════════════════════════════════════════════════════════════════════════
   Stacked trend charts

   Both trend charts show the same thing at different ranges, so the segment
   construction, the in-bar labels and the text alternative live here once
   rather than twice.
   ══════════════════════════════════════════════════════════════════════════ */

/** The shape both `TrendPoint` and `MonthlyTrend` already satisfy. */
interface StackablePoint {
  label: string;
  spent: number;
  split: SectionSplit;
}

/** Bottom-to-top segment order, matching the Needs · Wants · Savings card. */
const SECTION_SERIES: readonly { key: SectionSeriesKey; label: string }[] = [
  { key: 'needs', label: SECTION_LABEL.needs },
  { key: 'wants', label: SECTION_LABEL.wants },
  { key: 'save', label: SECTION_LABEL.save },
  { key: 'unassigned', label: 'Unassigned' },
];

/**
 * Opacity of a segment's fill. The bar this replaced was a translucent wash
 * under a full-strength 1px outline, which is what let the card's own glow show
 * through and gave it the glass look — the section colours inherit exactly that
 * treatment rather than flattening into three opaque blocks.
 */
const SEGMENT_FILL_ALPHA = 0.55;

/**
 * `#rrggbb` → `#rrggbbaa`. Canvas understands 8-digit hex, so this needs no
 * colour parsing. Anything not a plain 6-digit hex (a token that resolved to
 * `rgb()`, say) is handed back untouched and simply stays opaque.
 */
function withAlpha(color: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return color + Math.round(alpha * 255).toString(16).padStart(2, '0');
}

/**
 * A corner can only be as round as its segment is tall.
 *
 * Chart.js clamps `borderRadius` to half the bar, which quietly turns a short
 * segment into a pill — and a stack of pills reads as loose chips rather than
 * one bar. That is what the card looked like on a phone, where the plot is
 * ~90px tall and a month's Needs slice can be under 20px. Capping at a third of
 * the segment keeps it a bar at every size, and leaves the desktop bars (100px+
 * tall) at the full radius they already had.
 */
function cappedRadius(base: number, chart: Chart, value: number): number {
  const y = chart.scales?.y;
  if (!y || value <= 0) return 0;
  const height = Math.abs(y.getPixelForValue(0) - y.getPixelForValue(value));
  return Math.max(0, Math.min(base, Math.floor(height / 3)));
}

/**
 * One dataset per section.
 *
 * `unassigned` is dropped unless it carries something — it is the rare case
 * (spend on a category that was since deleted), and an always-present empty
 * series would put a fourth entry in every legend for nothing.
 *
 * Corners are rounded on the outside of the stack only: the topmost and
 * bottommost segments that actually carry a value for that month. Rounding
 * every segment would put a notch at each internal boundary and break the
 * single-bar silhouette; skipping it entirely would square off a bar that was
 * round before.
 */
function buildSectionDatasets(points: StackablePoint[], radius: number, scope: Element | null) {
  const fills = getSectionFills(scope);
  const series = SECTION_SERIES.filter(
    (s) => s.key !== 'unassigned' || points.some((p) => p.split.unassigned > 0),
  );
  /** Indices into `series` of the lowest and highest non-empty segment. */
  const ends = points.map((p) => {
    const filled = series.map((s, i) => (p.split[s.key] > 0 ? i : -1)).filter((i) => i >= 0);
    return { first: filled[0] ?? -1, last: filled[filled.length - 1] ?? -1 };
  });

  return series.map((s, seriesIndex) => ({
    label: s.label,
    data: points.map((p) => p.split[s.key]),
    backgroundColor: withAlpha(fills[s.key], SEGMENT_FILL_ALPHA),
    borderColor: fills[s.key],
    borderWidth: 1,
    // Draw all four sides, so each section reads as its own pane of glass
    // instead of the bottom edge being dropped as Chart.js does by default.
    borderSkipped: false as const,
    // Chart.js leaves 28% of each slot empty by default. Reclaiming most of it
    // is what lets a figure fit inside a bar on a phone, where six months of a
    // ~250px plot otherwise gives each bar about 33px to work with.
    categoryPercentage: 0.9,
    barPercentage: 0.94,
    borderRadius: (ctx: { dataIndex: number; chart: Chart }) => {
      const end = ends[ctx.dataIndex];
      const r = cappedRadius(radius, ctx.chart, points[ctx.dataIndex]?.split[s.key] ?? 0);
      const top = end?.last === seriesIndex ? r : 0;
      const bottom = end?.first === seriesIndex ? r : 0;
      return { topLeft: top, topRight: top, bottomLeft: bottom, bottomRight: bottom };
    },
    stack: 'spend',
  }));
}

/**
 * Minimum segment box, in px, that can hold a label without it spilling.
 *
 * The text is 10px, but the box also carries a 1px border and a rounded corner
 * that eats into the ends, so a 15px segment fits the glyphs and still reads as
 * crowded. 20 is the point where the figure sits inside its own colour.
 */
const LABEL_MIN_HEIGHT = 20;
const LABEL_SIDE_PADDING = 6;

/**
 * Draws each segment's amount inside the segment.
 *
 * Chart.js has no built-in data labels, and `chartjs-plugin-datalabels` is a
 * dependency for the one feature used here — this is the public plugin API
 * instead.
 *
 * Takes the SHORT formatter: a bar is about 35px wide at six months in a card,
 * where "₹22,125" cannot fit but "₹22K" can. The exact figure is a hover away
 * in the tooltip and is always in the text alternative, so the in-bar label is
 * there to make the split legible at a glance, not to be the record.
 *
 * Segments still too short or too narrow are skipped rather than allowed to
 * spill across a boundary — on a phone a small Wants segment is routinely that
 * thin, and an unreadable overlap is worse than a figure shown elsewhere.
 */
function segmentLabels(fmt: (n: number) => string, ink: string): Plugin<'bar'> {
  return {
    id: 'fxSegmentLabels',
    afterDatasetsDraw(chart) {
      // Hide amounts: the bars keep their shape, the figures go.
      if (amountsHidden()) return;
      const { ctx } = chart;
      ctx.save();
      ctx.font = '600 10px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      chart.data.datasets.forEach((ds, di) => {
        const meta = chart.getDatasetMeta(di);
        if (meta.hidden) return;
        meta.data.forEach((el, i) => {
          const value = Number(ds.data[i]) || 0;
          if (value <= 0) return;
          const bar = el as unknown as { x: number; y: number; base: number; width: number };
          const height = Math.abs(bar.base - bar.y);
          if (height < LABEL_MIN_HEIGHT) return;
          const text = fmt(value);
          if (ctx.measureText(text).width + LABEL_SIDE_PADDING > bar.width) return;
          ctx.fillText(text, bar.x, (bar.y + bar.base) / 2);
        });
      });
      ctx.restore();
    },
  };
}

/**
 * Text alternative for the stacked chart.
 *
 * A bare <canvas> is an empty element to a screen reader, and this chart is the
 * only place the month-by-month split appears — without this the information
 * does not exist for a non-visual user (WCAG 1.1.1). Built from the same points
 * the canvas is given, so the two can never describe different numbers.
 */
function stackedTrendSummary(points: StackablePoint[], cfmt: (n: number) => string): string {
  if (points.length === 0) return 'Spending trend chart. No spending recorded yet.';
  const described = points.map((p) => {
    if (p.spent <= 0) return `${p.label} nothing`;
    const parts = SECTION_SERIES.filter((s) => p.split[s.key] > 0).map(
      (s) => `${s.label} ${cfmt(p.split[s.key])}`,
    );
    return `${p.label} ${cfmt(p.spent)} total (${parts.join(', ')})`;
  });
  return `Stacked bar chart of spending by month, split into Needs, Wants and Savings: ${described.join('; ')}.`;
}

/** Tooltip callbacks shared by both charts: per-section value plus the total. */
function stackedTooltipCallbacks(points: StackablePoint[], cfmt: (n: number) => string) {
  return {
    label: (c: { dataset: { label?: string }; raw: unknown }) =>
      ` ${c.dataset.label}: ${cfmt(c.raw as number)}`,
    footer: (items: { dataIndex: number }[]) => {
      const p = points[items[0]?.dataIndex ?? 0];
      return p ? `Total ${cfmt(p.spent)}` : '';
    },
  };
}

function TrendChart({ trend, cfmt, code }: { trend: DashResult['trend']; cfmt: (n: number) => string; code: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const { theme } = useTheme();
  // `hidden` (Hide amounts) rebuilds the chart without value labels.
  const { cfmtSh, hidden } = useCurrency();
  const labels = useMemo(() => trend.map((t) => t.label), [trend]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = el.getContext('2d'); } catch { ctx = null; }
    if (!ctx) return;
    const ct = getChartTheme(theme);
    chartRef.current = new Chart(el, {
      type: 'bar',
      data: { labels, datasets: buildSectionDatasets(trend, 6, el) },
      plugins: [segmentLabels(cfmtSh, ct.onSection)],
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
        plugins: {
          legend: { display: true, position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'rect', padding: 12, boxWidth: 8, boxHeight: 8, font: { size: 11 }, color: ct.tick } },
          tooltip: { backgroundColor: ct.tooltipBg, borderColor: ct.tooltipBorder, borderWidth: 1, titleColor: ct.tooltipTitle, bodyColor: ct.tooltipBody, footerColor: ct.tooltipTitle, callbacks: stackedTooltipCallbacks(trend, cfmt) },
        },
        scales: {
          x: { stacked: true, ticks: { color: ct.tick, font: { size: 10 } }, grid: { display: false } },
          y: { stacked: true, ticks: { display: !hidden, color: ct.tick, font: { size: 10 }, maxTicksLimit: 6, callback: (v) => cfmtSh(v as number) }, grid: { color: ct.grid } },
        },
      },
    });
    return () => { chartRef.current?.destroy(); chartRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, theme, hidden]);

  useEffect(() => {
    const ch = chartRef.current;
    if (!ch) return;
    ch.data.labels = labels;
    ch.data.datasets = buildSectionDatasets(trend, 6, ref.current);
    if (ch.options.plugins?.tooltip) {
      ch.options.plugins.tooltip.callbacks = stackedTooltipCallbacks(trend, cfmt);
    }
    ch.update();
  }, [labels, trend, cfmt]);

  const summary = useMemo(() => stackedTrendSummary(trend, cfmt), [trend, cfmt]);

  return (
    <div className="fx-trend-canvas">
      <canvas ref={ref} role="img" aria-label={summary} />
    </div>
  );
}

function Trend12Chart({ trend, cfmt, code, theme }: { trend: MonthlyTrend[]; cfmt: (n: number) => string; code: string; theme: string | undefined }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  // `hidden` (Hide amounts) rebuilds the chart without value labels.
  const { cfmtSh, hidden } = useCurrency();
  const labels = useMemo(() => trend.map((t) => t.label), [trend]);
  const avgData = useMemo(() => {
    const avg = trend.length > 0 ? trend.reduce((s, t) => s + t.spent, 0) / trend.length : 0;
    return trend.map(() => avg);
  }, [trend]);

  /**
   * Stacked segments plus the average line. The line is built here rather than
   * in `buildSectionDatasets` because it is this chart's own idea, and it must
   * stay out of the `spend` stack or it would be added to the bar height.
   *
   * Its colour was `var(--gold)`, which canvas cannot resolve — the line has
   * been painting as default black in both themes. It gets the literal token
   * value now.
   *
   * A callback rather than a memo because the section fills are read off the
   * live canvas, which does not exist yet on the first render.
   */
  const buildDatasets = useCallback((scope: Element | null) => [
    ...buildSectionDatasets(trend, 5, scope).map((d) => ({ ...d, order: 2 })),
    {
      label: 'Average', data: avgData, type: 'line' as const, borderColor: '#E3B341',
      borderWidth: 2, borderDash: [6, 3], pointRadius: 0, fill: false, order: 1,
    },
  ], [trend, avgData]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try { ctx = el.getContext('2d'); } catch { ctx = null; }
    if (!ctx) return;
    const ct = getChartTheme(theme === 'light' ? 'light' : 'dark');
    chartRef.current = new Chart(el, {
      type: 'bar',
      data: { labels, datasets: buildDatasets(el) },
      plugins: [segmentLabels(cfmtSh, ct.onSection)],
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
        plugins: {
          legend: { display: true, position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'rect', padding: 12, boxWidth: 8, boxHeight: 8, font: { size: 11 }, color: ct.tick } },
          tooltip: { backgroundColor: ct.tooltipBg, borderColor: ct.tooltipBorder, borderWidth: 1, titleColor: ct.tooltipTitle, bodyColor: ct.tooltipBody, footerColor: ct.tooltipTitle, callbacks: stackedTooltipCallbacks(trend, cfmt) },
        },
        scales: {
          x: { stacked: true, ticks: { color: ct.tick, font: { size: 10 } }, grid: { display: false } },
          y: { stacked: true, ticks: { display: !hidden, color: ct.tick, font: { size: 10 }, maxTicksLimit: 6, callback: (v) => cfmtSh(v as number) }, grid: { color: ct.grid } },
        },
      },
    });
    return () => { chartRef.current?.destroy(); chartRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, theme, hidden]);

  useEffect(() => {
    const ch = chartRef.current;
    if (!ch) return;
    ch.data.labels = labels;
    ch.data.datasets = buildDatasets(ref.current);
    if (ch.options.plugins?.tooltip) {
      ch.options.plugins.tooltip.callbacks = stackedTooltipCallbacks(trend, cfmt);
    }
    ch.update();
  }, [labels, buildDatasets, trend, cfmt]);

  // Text alternative for the same reason as TrendChart above. The average line
  // is called out explicitly because it is a second dataset a sighted user can
  // read straight off the chart.
  const summary = useMemo(() => {
    if (trend.length === 0) return 'Monthly spending chart. No spending recorded yet.';
    return `Across ${trend.length} months, average ${cfmt(avgData[0] ?? 0)}. `
      + stackedTrendSummary(trend, cfmt);
  }, [trend, avgData, cfmt]);

  return (
    <div className="fx-trend-canvas">
      <canvas ref={ref} role="img" aria-label={summary} />
    </div>
  );
}

/* ── Daily heatmap ── */

/** The reader's first weekday, as on the Calendar (m131). */
const HEATMAP_WEEK_START = weekStartDay();
const DOW_LABELS = weekdaysFromStart(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], HEATMAP_WEEK_START);

/**
 * Intensity ceiling for a day's swatch.
 *
 * The day number sits on top of the swatch, and `var(--ink)` is a light colour
 * in the dark theme. Alpha-compositing the orange above ~0.58 over a dark card
 * lifts the background enough that light text drops under 4.5:1 — so the scale
 * stops there rather than trading legibility for saturation. Under 0.58 the
 * range is still a ~5× ratio, which reads clearly as "darker means more".
 */
const HEATMAP_MAX_ALPHA = 0.55;
const HEATMAP_MIN_ALPHA = 0.12;

/**
 * Calendar-style spending intensity for the selected month.
 *
 * Every day is a real button, so the detail is reachable by keyboard and
 * announced by a screen reader — a `<div title>` is neither. The detail lands in
 * a fixed readout under the grid rather than in a floating tooltip: the grid
 * scrolls horizontally on narrow screens, and anything absolutely positioned
 * inside a scroll container is clipped the moment it needs to escape upward.
 * The readout also survives a tap, which a hover tooltip does not.
 */
function Heatmap({ days, cfmt, monthText }: {
  days: ReturnType<typeof computeDailyHeatmap>;
  cfmt: (n: number) => string;
  monthText: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const maxAmt = Math.max(...days.map((d) => d.amount), 1);
  const maxWeek = days.length > 0 ? Math.max(...days.map((d) => d.week)) : 0;
  const shown = days.find((d) => d.date === active) ?? null;
  const busiest = days.reduce<typeof days[number] | null>(
    (best, d) => (d.amount > (best?.amount ?? 0) ? d : best), null);

  return (
    <div className="fx-hm">
      <style>{HEATMAP_STYLES}</style>

      <div className="fx-hm-scroll">
        <div
          className="fx-hm-grid"
          role="group"
          aria-label={`Daily spending for ${monthText}`}
          style={{ gridTemplateColumns: `32px repeat(${maxWeek + 1}, 1fr)` }}
        >
          {DOW_LABELS.map((d, i) => (
            <div key={d} className="fx-hm-dow" style={{ gridColumn: 1, gridRow: i + 1 }} aria-hidden="true">{d}</div>
          ))}
          {days.map((d) => {
            const alpha = d.amount > 0
              ? HEATMAP_MIN_ALPHA + (d.amount / maxAmt) * (HEATMAP_MAX_ALPHA - HEATMAP_MIN_ALPHA)
              : 0;
            const dayNum = parseInt(d.date.split('-')[2], 10);
            return (
              <button
                key={d.date}
                type="button"
                className={`fx-hm-cell${active === d.date ? ' is-active' : ''}`}
                style={{
                  gridColumn: d.week + 2,
                  gridRow: d.dow + 1,
                  background: d.amount > 0 ? `rgba(232, 131, 61, ${alpha})` : 'var(--fill-04)',
                }}
                title={`${dayNum} ${monthText}: ${cfmt(d.amount)}, ${d.txCount} transaction${d.txCount === 1 ? '' : 's'}`}
                aria-label={`${dayNum} ${monthText}: ${cfmt(d.amount)}, ${d.txCount} transaction${d.txCount === 1 ? '' : 's'}`}
                aria-pressed={active === d.date}
                // Hover previews for a mouse only. A tap fires the emulated
                // mouseenter and focus first, so a toggling click then cleared
                // the day it had just shown (M12): a press always selects.
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(d.date); }}
                onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive((cur) => (cur === d.date ? null : cur)); }}
                onFocus={() => setActive(d.date)}
                onBlur={() => setActive((cur) => (cur === d.date ? null : cur))}
                onClick={() => setActive(d.date)}
              >
                {dayNum}
              </button>
            );
          })}
        </div>
      </div>

      <div className="fx-hm-foot">
        {/* The readout is not a live region: it updates on every cell the pointer
            crosses, and announcing each one would bury the cell the user
            actually landed on. The button's own label carries that. */}
        <p className="fx-hm-read">
          {shown
            ? <>
                <b>{parseInt(shown.date.split('-')[2], 10)} {monthText}</b> · {cfmt(shown.amount)}
                {' · '}{shown.txCount} transaction{shown.txCount === 1 ? '' : 's'}
              </>
            : busiest && busiest.amount > 0
              ? <>Busiest day: <b>{parseInt(busiest.date.split('-')[2], 10)} {monthText}</b> · {cfmt(busiest.amount)}</>
              : <>No spending logged this month.</>}
        </p>
        <div className="fx-hm-legend" aria-hidden="true">
          <span>Less</span>
          {[0, 0.25, 0.5, 0.75, 1].map((v) => (
            <span
              key={v}
              className="fx-hm-swatch"
              style={{
                background: v === 0
                  ? 'var(--fill-04)'
                  : `rgba(232,131,61,${HEATMAP_MIN_ALPHA + v * (HEATMAP_MAX_ALPHA - HEATMAP_MIN_ALPHA)})`,
              }}
            />
          ))}
          <span>More</span>
        </div>
      </div>
    </div>
  );
}

const HEATMAP_STYLES = `
.fx-tools .fx-hm-scroll{overflow-x:auto;}
.fx-tools .fx-hm-grid{display:grid;gap:3px;min-width:280px;}
.fx-tools .fx-hm-dow{font-size:11px;color:var(--ink3);display:flex;align-items:center;font-weight:600;}
.fx-tools .fx-hm-cell{aspect-ratio:1;min-height:28px;border-radius:5px;border:1px solid transparent;padding:0;
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;font-family:inherit;
  color:var(--ink);cursor:pointer;transition:border-color .12s,transform .12s;}
@media (hover: hover) and (pointer: fine){
.fx-tools .fx-hm-cell:hover{border-color:var(--hair);}}
.fx-tools .fx-hm-cell.is-active{border-color:var(--gold);}
.fx-tools .fx-hm-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:10px;flex-wrap:wrap;}
.fx-tools .fx-hm-read{font-size:12px;color:var(--ink2);margin:0;min-height:18px;}
.fx-tools .fx-hm-legend{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--ink3);margin-left:auto;}
.fx-tools .fx-hm-swatch{width:12px;height:12px;border-radius:3px;display:inline-block;}
@media (prefers-reduced-motion:reduce){.fx-tools .fx-hm-cell{transition:none;}}
`;

/* ── Helpers ── */

function fmtDate(d: string): string {
  const dt = new Date(d + 'T00:00:00');
  if (isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/* ── Undo toast styles ── */

const UNDO_STYLES = `
.fx-undo{position:fixed;left:50%;bottom:calc(22px + var(--fx-bottomnav-h,0px) + var(--fx-safe-bottom));transform:translateX(-50%);
  z-index:var(--z-undo);border-radius:14px;overflow:hidden;
  background:var(--card-solid,#1c1c1f);border:1px solid var(--hair2);color:var(--ink);
  box-shadow:0 20px 50px -18px rgba(0,0,0,.7);font-size:13px;max-width:calc(100vw - 32px);
  animation:fxUndoIn .28s cubic-bezier(0.23, 1, 0.32, 1) both;}
.fx-undo-body{display:flex;align-items:center;gap:14px;padding:12px 14px 12px 18px;}
@keyframes fxUndoIn{from{opacity:0;transform:translate(-50%,14px)}to{opacity:1;transform:translate(-50%,0)}}
.fx-undo kbd{font-family:'Geist Mono',ui-monospace,monospace;font-size:11px;color:var(--ink3);
  border:1px solid var(--hair2);border-radius:5px;padding:1px 5px;}
.fx-undo-tick{display:block;height:3px;background:var(--gold);transform-origin:left center;
  animation-name:fxUndoTick;animation-timing-function:linear;animation-fill-mode:forwards;}
@keyframes fxUndoTick{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){
  .fx-undo{animation:none;}
  /* The global reduce rule collapses every animation to ~0ms, which would show
     the bar as already expired. Hiding it is honest; the toast's own dismissal
     still tells the user when the window closes. */
  .fx-undo-tick{display:none;}
}
`;

/* ── Tab styles ── */

const TAB_STYLES = `
.fx-sched-group{margin-bottom:10px;}
.fx-sched-group:last-child{margin-bottom:0;}
.fx-sched-mh{display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:6px 0;border-bottom:1px solid var(--hair2);}
.fx-sched-mb{background:none;border:none;padding:4px 0;margin:-4px 0;font-family:inherit;font-size:11px;font-weight:700;
  letter-spacing:.05em;text-transform:uppercase;color:var(--ink2);cursor:pointer;}
@media (hover: hover) and (pointer: fine){
.fx-sched-mb:hover{color:var(--gold);text-decoration:underline;}}
.fx-sched-row{display:flex;align-items:center;gap:10px;width:100%;padding:9px 6px;background:none;
  border:none;border-bottom:1px solid var(--hair2);font-family:inherit;text-align:left;cursor:pointer;
  color:var(--ink);border-radius:8px;}
.fx-sched-row:last-child{border-bottom:none;}
@media (hover: hover) and (pointer: fine){
.fx-sched-row:hover{background:var(--fill-04);}}
.fx-sched-l{flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-sched-d{font-size:11px;color:var(--ink3);font-weight:600;flex-shrink:0;font-variant-numeric:tabular-nums;}
.fx-sched-a{font-size:13px;font-weight:700;flex-shrink:0;font-variant-numeric:tabular-nums;}
.fx-insight-do{display:flex;gap:6px;align-items:flex-start;font-size:12px;font-weight:600;
  color:var(--ink);line-height:1.5;margin-top:7px;}
.fx-tabs{display:flex;gap:4px;margin-bottom:14px;background:var(--well);border-radius:14px;padding:4px;border:1px solid var(--well-border);}
.fx-tab{display:inline-flex;align-items:center;gap:7px;padding:10px 16px;border-radius:11px;border:none;background:transparent;
  color:var(--ink2);font-size:13px;font-weight:600;font-family:inherit;cursor:pointer;flex:1;justify-content:center;
  transition:background-color var(--ctl-trans),color var(--ctl-trans),box-shadow var(--ctl-trans);}
@media (hover: hover) and (pointer: fine){
.fx-tab:hover{color:var(--ink);background:var(--fill-04);}}
.fx-tab.active{background:var(--card);color:var(--ink);box-shadow:0 1px 3px rgba(0,0,0,.08);}
/* Four tabs have to share a phone's width. Each gives up padding, then its
   icon, before the bar is allowed to grow — and the bar scrolls rather than
   pushing the page wider, because the exact text width depends on a font this
   stylesheet cannot measure. The page must never scroll sideways. */
@media (max-width:480px){
  .fx-tabs{overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none;}
  .fx-tabs::-webkit-scrollbar{display:none;}
  .fx-tab{padding:9px 6px;font-size:13px;gap:4px;min-width:0;white-space:nowrap;}
}
@media (pointer:coarse){.fx-tab{min-height:44px;}}
@media (max-width:400px){.fx-tab svg{display:none;}}
.fx-streak{display:inline-flex;align-items:center;gap:7px;padding:8px 14px;border-radius:10px;min-width:0;overflow-wrap:anywhere;
  background:var(--well);border:1px solid var(--well-border);font-size:12px;font-weight:600;color:var(--ink2);}

/* Secondary metric tier — pacing & cash flow */
.fx-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;}
.fx-metric{position:relative;background:var(--well);border:1px solid var(--well-border);border-radius:13px;padding:13px 14px 13px 16px;overflow:hidden;}
.fx-metric::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--m-accent,var(--gold));}
.fx-metric-l{font-size:11px;font-weight:600;letter-spacing:.03em;text-transform:uppercase;color:var(--ink3);}
.fx-metric-v{font-size:20px;font-weight:700;letter-spacing:-.02em;margin-top:5px;color:var(--ink);}
.fx-metric-n{font-size:11.5px;color:var(--ink2);margin-top:3px;line-height:1.45;}

/* Budget warnings */
.fx-warn-card{border-color:color-mix(in srgb,var(--orange) 30%,var(--hair2));}
.fx-warn-count{font-size:11px;font-weight:700;padding:2px 8px;border-radius:980px;
  background:color-mix(in srgb,var(--orange) 14%,transparent);color:var(--orange);}
.fx-warn-list{list-style:none;margin:0;padding:0;display:grid;gap:4px;}
.fx-warn-row{display:flex;align-items:center;gap:10px;width:100%;padding:9px 10px;border-radius:11px;border:1px solid transparent;
  background:transparent;color:inherit;font-family:inherit;cursor:pointer;text-align:left;transition:background .15s,border-color .15s;}
@media (hover: hover) and (pointer: fine){
.fx-warn-row:hover{background:var(--fill-04);border-color:var(--hair2);}}
.fx-warn-name{flex:1;min-width:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.fx-warn-bar{flex:0 0 82px;height:6px;border-radius:6px;background:var(--well);overflow:hidden;display:block;}
.fx-warn-bar > span{display:block;height:100%;border-radius:6px;}
.fx-warn-pct{font-size:12.5px;font-weight:700;flex-shrink:0;width:38px;text-align:right;}
.fx-warn-tag{font-size:11px;font-weight:700;flex-shrink:0;width:74px;text-align:right;}
@media(max-width:480px){
  .fx-warn-bar{display:none;}
  .fx-warn-tag{display:none;}
}
@media (prefers-reduced-motion:reduce){.fx-warn-row{transition:none;}}
`;
