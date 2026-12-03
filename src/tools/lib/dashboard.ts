import { hasBudgetEvidence } from './budgetEvidence';
/**
 * Unified dashboard data layer.
 *
 * Reads each tool's saved state (localStorage) and derives one connected
 * snapshot for the dashboard. It NEVER re-implements a formula — it calls the
 * exact same compute functions the tools use (computeBudget, computeGoalPlanner,
 * computeInvestMatch, …) so every number on the dashboard matches its tool to
 * the rupee. Everything is defensive: a tool that was never opened simply
 * reports `done: false`, and the UI shows a guiding empty state instead of a
 * fabricated figure. Pure/read-only; no writes, no side effects.
 */
import { ymLocal } from '../../lib/date';
import { store, getJSON } from './storage';
import { currentMonth } from './month';
import { computeBudget, allCategories, type BudgetStore } from './budget';
import { loadCatViewFor } from './budgetCatsMonth';
import { loadExpenses, migrateCategory, splitOutflow, ET_CATS } from './expense';
import { computeGoalPlanner, type GoalResult } from './goals';
import { computeInvestMatch, IM_RL, type ImAnswers } from './investmatch';
import { investAnswerError } from './comparisonAssist';
import { buildProfile, calcWealth } from './lifemap';
import { readActivity } from './activity';
import { budgetLinked } from './budgetLink';
import { changeBetween, computeNetWorth, hasForeignAccounts, loadAccounts, netWorthSeries, type Change } from './netWorth';
import { loadMarket, marketFor } from './markets';
import { converterTo, effectiveRates } from './fx';
import { lifeMapReadiness } from './planningAutomation';

export type PillarId = 'budget' | 'expenses' | 'goals' | 'investmatch' | 'parksmart' | 'peercompare' | 'lifemap';

export interface Pillar {
  id: PillarId;
  label: string;
  href: string;
  /** The user has meaningfully used this tool. */
  done: boolean;
  /** One-line status shown under the pillar. */
  detail: string;
}

export interface SpendSlice {
  key: string;
  label: string;
  amount: number;
}

export interface DashboardSnapshot {
  currency: string;
  hasAnyData: boolean;
  activeCount: number;
  totalPillars: number;

  /** 0–100, or null when there's nothing to score yet. */
  healthScore: number | null;
  healthLabel: string;
  /** Human methodology line, e.g. "Based on 3 of 6 areas you've set up." */
  healthBasis: string;

  income: number | null;
  monthlySpend: number | null;
  /** The part of `monthlySpend` saved, invested or transferred (`splitOutflow`). */
  monthlySetAside: number | null;
  /** Needs and wants only — `monthlySpend` less what was set aside. */
  monthlySpending: number | null;
  netCashflow: number | null;
  savingsRatePct: number | null;
  /**
   * False when the Expense Tracker is set to "Track expenses only"
   * (lib/budgetLink.ts): Home leaves out the plan's figures and nudges, and
   * the insights below carry none of them.
   */
  budgetLinked: boolean;

  goal: {
    name: string;
    target: number;
    years: number;
    /** The first return path's contribution — kept for parity with the Goal Planner's first card. */
    monthlySip: number;
    /**
     * The contribution across every return path, lowest to highest.
     *
     * The dashboard used to show `monthlySip` alone, and the first path is the
     * most aggressive one: the smallest monthly figure, presented without its
     * 14% return assumption as if it were THE plan. The Goal Planner shows all
     * paths as equals, so the summary of it now does too.
     */
    monthlyRange: { low: number; high: number };
    progressPct: number;
  } | null;
  /**
   * The current balance sheet, or null when nothing has been recorded.
   *
   * Deliberately NOT a pillar and not part of the health score: those two
   * describe how much of the journey has been set up, and quietly adding an
   * eighth area would change what every existing score meant without anything
   * about the user's finances having changed.
   */
  netWorth: {
    month: string;
    net: number;
    assets: number;
    liabilities: number;
    /** Against the previous month, when there is one to compare with. */
    change: Change | null;
    /** Some balances are in another currency, so the figure depends on exchange rates. */
    converted: boolean;
  } | null;
  invest: {
    profile: string; monthly: number; projected: number; years: number;
    alloc: Array<{ label: string; pct: number }>;
    /** Older complete records have no verified currency/market provenance. */
    provenance: 'confirmed' | 'legacy';
  } | null;
  /**
   * LifeMap's baseline projection to age 60 — no decisions applied.
   *
   * Like `netWorth`, deliberately NOT a pillar contribution and not part of the
   * health score: it is a projection rather than something the user has set up,
   * and folding a modelled figure into a score that describes real progress
   * would make the score partly fictional.
   */
  lifemap: { age: number; surplus: number; projected: number; gap: number } | null;
  topCategories: SpendSlice[];

  insights: Array<{ tone: 'ok' | 'info' | 'warn'; text: string }>;
  pillars: Pillar[];
  nextAction: { href: string; label: string; reason: string } | null;
  /** Earned/locked milestones — motivating, and strictly derived from state. */
  achievements: Array<{ id: string; label: string; desc: string; earned: boolean }>;
  /** Cross-tool "do this next" suggestions beyond the single next action. */
  recommendations: Array<{ href: string; label: string; reason: string }>;
  /** Real, timestamped tool activity (most-recent first). */
  recentActivity: Array<{ id: string; label: string; href: string; ts: number }>;
  updatedAt: number;
}

const ACTIVITY_META: Record<string, { label: string; href: string }> = {
  fx_bb_data: { label: 'Budget', href: '/tools/budget' },
  fx_expenses: { label: 'Expense Tracker', href: '/tools/expenses' },
  fx_goals: { label: 'Goal Planner', href: '/tools/goals' },
  fx_investmatch: { label: 'InvestMatch', href: '/tools/investmatch' },
  fx_parksmart: { label: 'ParkSmart', href: '/tools/parksmart' },
  fx_peercompare: { label: 'PeerCompare', href: '/tools/peercompare' },
  fx_lifemap: { label: 'LifeMap', href: '/tools/lifemap' },
  fx_networth: { label: 'Net Worth', href: '/tools/networth' },
};

const GOAL_KEYS = { name: 'gp-name', target: 'gp-target', years: 'gp-years', existing: 'gp-existing', inflate: 'gp-inflate' } as const;

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/**
 * The saved goal, run through the Goal Planner's own engine with `market`'s
 * assumptions. Null when no valid goal is saved.
 *
 * One reader for every surface that summarises the goal — the dashboard card
 * and FinatriX AI — so they cannot disagree about which goal, which inputs or
 * which assumptions.
 */
export function readSavedGoal(market = marketFor(loadMarket())): GoalResult | null {
  const g = getJSON<Record<string, string | boolean>>('fx_goals', {});
  const targetToday = num(g[GOAL_KEYS.target]);
  if (targetToday < 1000) return null;
  const res = computeGoalPlanner({
    name: String(g[GOAL_KEYS.name] ?? 'Your goal'),
    targetToday,
    years: num(g[GOAL_KEYS.years]) || 10,
    existing: num(g[GOAL_KEYS.existing]),
    inflate: g[GOAL_KEYS.inflate] != null ? Boolean(g[GOAL_KEYS.inflate]) : true,
  }, market.goals.inflation, market.goals.paths);
  return res.valid && res.results.length ? res : null;
}

function healthLabelFor(score: number): string {
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Strong';
  if (score >= 60) return 'Healthy';
  if (score >= 40) return 'Building';
  return 'Getting started';
}

/** Read the whole picture. Safe to call on every render (cheap, synchronous). */
export function readDashboard(): DashboardSnapshot {
  const market = marketFor(loadMarket());
  const currency = store.get('fx_currency', 'INR') || 'INR';
  const cm = currentMonth();

  /**
   * The user's live categories, resolved once for the whole snapshot.
   *
   * "Top categories" used to label rows from `ET_CATS` alone — the RETIRED
   * pre-V4.1 table (`food`, `grocery`, `bills`…). Since the merge, transactions
   * are stored under Budget Builder's keys (`eating_out`, `groceries`,
   * `utilities`…), only four of which happen to collide with the old table. Every
   * other category — and every category the user created themselves — therefore
   * fell through to the `?? 'Other'` fallback, so the unified dashboard's
   * flagship card read "Other, Other, Other, Other" for anyone with modern data.
   *
   * `ET_CATS` is kept as the fallback because it is still the only source of a
   * readable name for a genuinely legacy key that no longer maps anywhere.
   */
  // Month-aware: a category the user removed for a later month must not
  // reappear in this month's figures, and vice versa. See budgetCatsMonth.ts.
  const catView = loadCatViewFor(cm).active;
  const flatCats = allCategories(catView);
  const validCatKeys = new Set(flatCats.map((c) => c.k));
  const catLabels = new Map(flatCats.map((c) => [c.k, c.l]));

  // ── Budget ──────────────────────────────────────────────────────────────
  let income: number | null = null;
  let savingsRatePct: number | null = null;
  let budgetDone = false;
  let budgetScore = 0;
  const budgetTips: Array<{ tone: 'ok' | 'info' | 'warn'; text: string }> = [];
  try {
    const bstore = getJSON<BudgetStore>('fx_bb_data', {});
    const months = Object.keys(bstore).sort();
    const bkey = bstore[cm] ? cm : months[months.length - 1];
    const bdata = bkey ? bstore[bkey] : undefined;
    if (bdata) {
      const r = computeBudget(
        { incomeRaw: bdata.income, needsRaw: bdata.n, wantsRaw: bdata.w, saveRaw: bdata.s, vals: bdata.vals },
        catView,
      );
      // "Meaningfully used" = they entered spending or changed income off the seed.
      const touched = hasBudgetEvidence(bdata.income, r.spent);
      if (touched) {
        budgetDone = true;
        income = r.income;
        savingsRatePct = r.income > 0 ? Math.round((r.sT / r.income) * 100) : 0;
        budgetScore = Math.max(0, Math.min(100, Math.round(((savingsRatePct ?? 0) / 20) * 100)));
        if (!r.pos) budgetScore = Math.min(budgetScore, 35);
        r.tips.slice(0, 1).forEach((t) => budgetTips.push({ tone: t[0] === 'warn' ? 'warn' : t[0] === 'ok' ? 'ok' : 'info', text: t[1] }));
      }
    }
  } catch { /* budget stays empty */ }

  // ── Expenses ────────────────────────────────────────────────────────────
  let monthlySpend: number | null = null;
  /** Needs + wants only — what the trend insight is allowed to call "spending". */
  let thisMonthConsumed: number | null = null;
  let prevMonthConsumed: number | null = null;
  /** Savings, investments and transfers — reported, never warned about. */
  let thisMonthSetAside: number | null = null;
  let prevMonthSetAside: number | null = null;
  let expensesDone = false;
  let expenseScore = 0;
  const topCategories: SpendSlice[] = [];
  try {
    const items = loadExpenses();
    if (items.length > 0) {
      expensesDone = true;
      const monthItems = items.filter((e) => (e.date || '').slice(0, 7) === cm);
      monthlySpend = monthItems.reduce((s, e) => s + num(e.amount), 0);
      // Previous calendar month (YYYY-MM) — for an honest spend-trend signal.
      const [cy, cmo] = cm.split('-').map(Number);
      const pd = new Date(cy, (cmo - 1) - 1, 1);
      const prevKey = ymLocal(pd);
      const prevItems = items.filter((e) => (e.date || '').slice(0, 7) === prevKey);

      // The trend insight below compares CONSUMPTION, not outflow. `monthlySpend`
      // stays the whole outflow because the KPI it feeds is labelled "spent
      // this month" against the whole budget — but a month where more money
      // left the account because more of it went into savings is not a month of
      // higher spending, and saying so drove a warning and a push notification
      // at a user whose day-to-day spending had not moved.
      const sectionOf = new Map(flatCats.map((c) => [c.k, { section: c.section }]));
      const thisSplit = splitOutflow(monthItems, validCatKeys, sectionOf);
      thisMonthConsumed = thisSplit.consumedTotal;
      thisMonthSetAside = thisSplit.setAsideTotal;
      if (prevItems.length > 0) {
        const prevSplit = splitOutflow(prevItems, validCatKeys, sectionOf);
        prevMonthConsumed = prevSplit.consumedTotal;
        prevMonthSetAside = prevSplit.setAsideTotal;
      }
      // Keys are migrated before summing, exactly as computeDashboard does, so a
      // legacy `food` row and a current `eating_out` row are one slice rather
      // than two competing ones.
      const byCat: Record<string, number> = {};
      monthItems.forEach((e) => {
        const k = migrateCategory(e.category, validCatKeys);
        byCat[k] = (byCat[k] || 0) + num(e.amount);
      });
      Object.entries(byCat)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .forEach(([key, amount]) => topCategories.push({
          key,
          label: catLabels.get(key) ?? ET_CATS[key]?.l ?? 'Other',
          amount,
        }));
      if (income && income > 0 && monthlySpend > 0) {
        const ratio = monthlySpend / income;
        expenseScore = Math.max(0, Math.min(100, Math.round((1 - Math.max(0, ratio - 0.5) / 0.5) * 100)));
      } else {
        expenseScore = 70;
      }
    }
  } catch { /* expenses stay empty */ }

  const netCashflow = income != null && monthlySpend != null ? income - monthlySpend : null;

  // ── Goals ───────────────────────────────────────────────────────────────
  let goal: DashboardSnapshot['goal'] = null;
  let goalsDone = false;
  let goalScore = 0;
  try {
    const res = readSavedGoal(market);
    if (res) {
      goalsDone = true;
      const monthly = res.results.map((p) => Math.round(p.monthly));
      const progressPct = res.target > 0 ? Math.max(0, Math.min(100, Math.round((res.existing / res.target) * 100))) : 0;
      goal = {
        name: res.name,
        target: res.target,
        years: res.years,
        monthlySip: monthly[0],
        monthlyRange: { low: Math.min(...monthly), high: Math.max(...monthly) },
        progressPct,
      };
      goalScore = Math.min(100, 50 + Math.round(progressPct * 0.5));
    }
  } catch { /* goals stay empty */ }

  // ── InvestMatch ─────────────────────────────────────────────────────────
  let invest: DashboardSnapshot['invest'] = null;
  let investDone = false;
  let investScore = 0;
  try {
    const saved = getJSON<{ a?: ImAnswers; market?: string; currency?: string }>('fx_investmatch', {});
    const matchingContext = (saved.market == null || saved.market === market.id)
      && (saved.currency == null || saved.currency === currency);
    // A partial record is not a completed plan. Filling it with example answers
    // manufactures a contribution in Calendar and LifeMap as well as here.
    if (matchingContext && saved.a && typeof saved.a === 'object' && !Array.isArray(saved.a)
      && !investAnswerError(saved.a)) {
      const ans = saved.a;
      const res = computeInvestMatch(ans, market.invest);
      if (!res.tooLow) {
        investDone = true;
        invest = {
          profile: IM_RL[res.effRisk] ?? 'Moderate',
          monthly: ans.monthly,
          projected: Math.round(res.fv),
          years: res.years,
          alloc: res.alloc.map((a) => ({ label: a.n, pct: a.p })),
          provenance: saved.market === market.id && saved.currency === currency ? 'confirmed' : 'legacy',
        };
        const share = ans.income > 0 ? ans.monthly / ans.income : 0;
        investScore = Math.min(100, 80 + Math.round(Math.min(share, 0.2) / 0.2 * 20));
      }
    }
  } catch { /* invest stays empty */ }

  // ── ParkSmart / PeerCompare (presence only) ──────────────────────────────
  const parkUsed = (() => { try { const s = getJSON<Record<string, string>>('fx_parksmart', {}); return num(s['ps-amount']) > 0; } catch { return false; } })();
  const peerUsed = (() => { try { const s = getJSON<Record<string, string>>('fx_peercompare', {}); return Object.keys(s).length > 0; } catch { return false; } })();

  /**
   * LifeMap's baseline projection.
   *
   * Presence alone was all the dashboard knew about LifeMap, which made the
   * product's most distinctive tool the only one whose output never reached the
   * page that is meant to be the user's financial home. It runs through LifeMap's
   * OWN `buildProfile` and `calcWealth`, so the figure on the dashboard is the
   * figure on the tool.
   *
   * Deliberately the baseline: no decisions applied, which is what `[]` and an
   * empty `applied` set produce (both are only ever read to add the bonus of an
   * ACTIVATED decision). Carrying a user's activated decisions here would show a
   * number that depends on toggles they set once and cannot see from this page.
   */
  const lifemap = (() => {
    try {
      const f = getJSON<Record<string, string>>('fx_lifemap', {});
      if (!Object.keys(f).length || lifeMapReadiness(f).length) return null;
      const age = num(f['lm-age']);
      const income = num(f['lm-income']);
      if (age <= 0 || income <= 0) return null;
      const profile = buildProfile({
        name: f['lm-name'] ?? '', age, income, expenses: num(f['lm-expenses']),
        savings: num(f['lm-savings']), emergency: num(f['lm-emergency']), invest: num(f['lm-invest']),
        sipYn: f['lm-sip-yn'] === 'yes', sip: num(f['lm-sip']),
        debtYn: f['lm-debt-yn'] === 'yes', debtTotal: num(f['lm-debt-total']), debtEmi: num(f['lm-debt-emi']),
        career: f['lm-career'] ?? 'other', goals: [],
      });
      const disciplined = calcWealth(profile, [], new Set(), 60, true);
      const impulsive = calcWealth(profile, [], new Set(), 60, false);
      return {
        age: profile.age,
        surplus: profile.income - profile.expenses,
        projected: disciplined,
        gap: Math.abs(disciplined - impulsive),
      };
    } catch {
      return null;
    }
  })();
  const lifeUsed = lifemap !== null
    || (() => { try { return Object.keys(getJSON<Record<string, unknown>>('fx_lifemap', {})).length > 0; } catch { return false; } })();

  // ── Net worth (read through the tool's own model, never re-derived) ──────
  const netWorth = (() => {
    try {
      const accounts = loadAccounts();
      if (!accounts.length) return null;
      const options = { displayCurrency: currency, convert: converterTo(currency, effectiveRates()) };
      const snapshot = computeNetWorth(accounts, cm, options);
      const series = netWorthSeries(accounts, cm, options);
      const prior = series.length > 1 ? series[series.length - 2] : null;
      return {
        month: cm,
        net: snapshot.net,
        assets: snapshot.assets,
        liabilities: snapshot.liabilities,
        change: prior ? changeBetween(prior.net, snapshot.net) : null,
        converted: hasForeignAccounts(accounts, currency),
      };
    } catch {
      return null;
    }
  })();

  // ── Pillars (the financial journey) ──────────────────────────────────────
  const pillars: Pillar[] = [
    { id: 'budget', label: 'Budget', href: '/tools/budget', done: budgetDone, detail: budgetDone && income ? 'Income & plan set' : 'Plan your 50/30/20' },
    { id: 'expenses', label: 'Track spending', href: '/tools/expenses', done: expensesDone, detail: expensesDone ? 'Logging expenses' : 'Log your first expense' },
    { id: 'goals', label: 'Set a goal', href: '/tools/goals', done: goalsDone, detail: goalsDone && goal ? goal.name : 'Work back to a monthly amount' },
    { id: 'investmatch', label: 'Invest', href: '/tools/investmatch', done: investDone, detail: investDone && invest ? `${invest.profile} illustration` : 'Illustrate a mix for your risk' },
    { id: 'parksmart', label: 'Compare cash options', href: '/tools/parksmart', done: parkUsed, detail: parkUsed ? 'Cash options explored' : 'Compare short-term, post-tax returns' },
    { id: 'peercompare', label: 'Benchmark', href: '/tools/peercompare', done: peerUsed, detail: peerUsed ? 'Compared to peers' : 'See where you stand' },
    { id: 'lifemap', label: 'Plan life', href: '/tools/lifemap', done: lifeUsed, detail: lifeUsed ? 'Life simulated' : 'Simulate your whole journey' },
  ];
  const activeCount = pillars.filter((p) => p.done).length;
  const totalPillars = pillars.length;
  const hasAnyData = activeCount > 0;

  // ── Health score (transparent: average of the areas actually set up) ─────
  const parts: number[] = [];
  if (budgetDone) parts.push(budgetScore);
  if (expensesDone) parts.push(expenseScore);
  if (goalsDone) parts.push(goalScore);
  if (investDone) parts.push(investScore);
  if (parkUsed) parts.push(75);
  if (peerUsed) parts.push(75);
  if (lifeUsed) parts.push(75);
  const healthScore = parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) / parts.length) : null;
  const healthLabel = healthScore == null ? 'Not started' : healthLabelFor(healthScore);
  const healthBasis = healthScore == null
    ? 'Complete your first tool to see your score.'
    : `Based on ${parts.length} of ${totalPillars} areas you've set up.`;

  // ── Insights (honest, derived — reuse the tools' own guidance) ───────────
  const linked = budgetLinked();
  const insights: DashboardSnapshot['insights'] = [];
  // The planned savings rate and Budget Builder's tips come from the budget,
  // so a track-only user is not given them.
  if (linked && savingsRatePct != null) {
    if (savingsRatePct >= 20) insights.push({ tone: 'ok', text: `You're saving ${savingsRatePct}% of income — at or above the 20% target.` });
    else if (savingsRatePct > 0) insights.push({ tone: 'info', text: `You're saving ${savingsRatePct}% of income. Nudging toward 20% compounds meaningfully.` });
  }
  if (netCashflow != null) {
    if (netCashflow < 0) insights.push({ tone: 'warn', text: 'You spent more than you earned this month. Trimming one want gets you back to positive.' });
    else if (netCashflow > 0 && income) insights.push({ tone: 'ok', text: `Positive cashflow this month — ${Math.round((netCashflow / income) * 100)}% of income is unspent.` });
  }
  // Saving more is good news, and it is reported before any spend trend so it
  // cannot be crowded out by the three-insight cap.
  if (thisMonthSetAside != null && prevMonthSetAside != null && prevMonthSetAside > 0
      && thisMonthSetAside > 0 && insights.length < 3) {
    const savedPct = Math.round(((thisMonthSetAside - prevMonthSetAside) / prevMonthSetAside) * 100);
    if (savedPct >= 15) {
      insights.push({ tone: 'ok', text: `You set aside ${savedPct}% more than last month — money working for you, not money gone.` });
    }
  }
  // Spend trend vs last month — CONSUMPTION only, and only when both months
  // have data. Comparing raw outflow made a bigger SIP read as overspending.
  if (thisMonthConsumed != null && prevMonthConsumed != null && prevMonthConsumed > 0 && insights.length < 3) {
    const deltaPct = Math.round(((thisMonthConsumed - prevMonthConsumed) / prevMonthConsumed) * 100);
    if (deltaPct >= 15) insights.push({ tone: 'warn', text: `Spending is up ${deltaPct}% vs last month — worth a quick look at what changed.` });
    else if (deltaPct <= -15) insights.push({ tone: 'ok', text: `Spending is down ${Math.abs(deltaPct)}% vs last month — nice discipline.` });
  }
  if (linked) budgetTips.forEach((t) => { if (insights.length < 3) insights.push(t); });
  if (goal && goal.progressPct > 0 && insights.length < 3) insights.push({ tone: 'info', text: `${goal.name} is ${goal.progressPct}% funded — keep the SIP running to stay on track.` });

  // ── Next best action ─────────────────────────────────────────────────────
  // Track-only: planning a budget is never the step suggested next.
  const firstTodo = pillars.find((p) => !p.done && (linked || p.id !== 'budget'));
  const nextAction = firstTodo
    ? { href: firstTodo.href, label: firstTodo.label, reason: firstTodo.detail }
    : null;

  // ── Achievements (earned strictly from real state) ───────────────────────
  const achievements = [
    { id: 'start', label: 'First step', desc: 'Set up your first tool', earned: activeCount >= 1 },
    { id: 'saver', label: 'Steady saver', desc: 'Save 20%+ of income', earned: (savingsRatePct ?? 0) >= 20 },
    { id: 'positive', label: 'In the black', desc: 'Positive monthly cashflow', earned: netCashflow != null && netCashflow >= 0 },
    { id: 'goal', label: 'Goal-setter', desc: 'Define a financial goal', earned: !!goal },
    { id: 'investor', label: 'Investor', desc: 'Create an investing plan', earned: !!invest },
    { id: 'connected', label: 'Connected', desc: 'Use four or more tools', earned: activeCount >= 4 },
  ];

  // ── Connected recommendations (cross-tool, honest) ───────────────────────
  const recommendations: DashboardSnapshot['recommendations'] = [];
  if (netCashflow != null && netCashflow < 0) recommendations.push({ href: '/tools/budget', label: 'Rebalance your budget', reason: 'You spent more than you earned this month.' });
  if ((savingsRatePct ?? 100) < 10 && income != null) recommendations.push({ href: '/tools/budget', label: 'Find room to save', reason: 'Your savings rate is under 10%.' });
  if ((savingsRatePct ?? 0) >= 15 && !goal) recommendations.push({ href: '/tools/goals', label: 'Give your savings a target', reason: "You're saving well — a goal turns it into a plan." });
  // Worded as an illustration, never an outcome: "reach it faster" claimed a
  // result no assumed return can promise, and "match a portfolio" read as a
  // recommendation the tool explicitly does not make.
  if (goal && !invest) recommendations.push({ href: '/tools/investmatch', label: 'See how a goal could be invested', reason: 'Compare illustrative investment mixes for your timeline.' });
  if (invest && !goal) recommendations.push({ href: '/tools/goals', label: 'Give your investing a destination', reason: 'A goal keeps your SIP on track.' });
  if (income != null && monthlySpend == null) recommendations.push({ href: '/tools/expenses', label: 'See where your money goes', reason: 'Track a few days of spending.' });

  // ── Recent activity (real timestamps) ────────────────────────────────────
  const recentActivity = readActivity()
    .filter((e) => ACTIVITY_META[e.key])
    .map((e) => ({ id: e.key, label: ACTIVITY_META[e.key].label, href: ACTIVITY_META[e.key].href, ts: e.ts }));

  return {
    currency,
    hasAnyData,
    activeCount,
    totalPillars,
    healthScore,
    healthLabel,
    healthBasis,
    income,
    monthlySpend,
    monthlySetAside: thisMonthSetAside,
    monthlySpending: thisMonthConsumed,
    netCashflow,
    savingsRatePct,
    budgetLinked: linked,
    goal,
    invest,
    netWorth,
    lifemap,
    topCategories,
    insights: insights.slice(0, 3),
    pillars,
    nextAction,
    achievements,
    // Track-only: no "rebalance your budget" or "find room to save" nudges.
    recommendations: recommendations.filter((r) => linked || r.href !== '/tools/budget').slice(0, 2),
    recentActivity,
    updatedAt: Date.now(),
  };
}
