import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUDGET_LINK_KEY, budgetLinked, setBudgetLinked, subscribeBudgetLinked } from '../tools/lib/budgetLink';
import { mergeBudgetLink, mergeCloudBlob, parseBudgetLink } from '../tools/lib/syncMerge';
import { SYNC_KEYS } from '../tools/cloudSync';
import { parseBackup, restoreBackup } from '../tools/lib/backupRestore';
import { store } from '../tools/lib/storage';
import { readDashboard } from '../tools/lib/dashboard';
import { buildNotifications, clearNotificationState } from '../tools/lib/notifications';
import { DEFAULT_REMINDER_PREFS, planReminders, type ReminderContext } from '../tools/lib/reminders';
import { buildWidgetPayload } from '../tools/lib/widgetData';
import { BUILTIN_CATS } from '../tools/lib/budget';
import { currentMonth } from '../tools/lib/month';
import { buildSnapshot, type SnapshotInput } from '../tools/ai/context';
import { financialInsights } from '../tools/ai/briefing';
import { buildUserMessage } from '../tools/ai/prompts';
import { buildFocusDetail } from '../tools/ai/focusData';
import { focusWithoutBudget, snapshotJson, TRACKING_ONLY_GAP, withoutBudget } from '../tools/ai/trackOnly';
import { ask, askForMonthlyReview } from '../tools/ai/assistant';
import { describeFocus, focusAriaLabel } from '../tools/ai/focus';
import { buildExpenseExport } from '../tools/lib/reports';
import { chapterCopy, meetsNeeds } from '../tour/dom';
import expensesChapter from '../tour/chapters/expenses';

const transport = vi.hoisted(() => vi.fn());
vi.mock('../lib/ai/transport', () => ({ requestCompletion: transport }));

/**
 * F4 — "Track expenses only". The setting, how it syncs, and every place that
 * must stop showing a budget figure while it is on. Nothing here may change a
 * total: each check pairs a hidden budget figure with a spending figure that
 * stays exactly as it was.
 */

const link = (mode: 'linked' | 'track', at: string) => JSON.stringify({ mode, at });

beforeEach(() => {
  localStorage.clear();
});

describe('the setting', () => {
  it('is linked to the budget by default, and for anything that is not a valid choice', () => {
    expect(budgetLinked()).toBe(true);
    localStorage.setItem(BUDGET_LINK_KEY, 'not json');
    expect(budgetLinked()).toBe(true);
    localStorage.setItem(BUDGET_LINK_KEY, JSON.stringify({ mode: 'off' }));
    expect(budgetLinked()).toBe(true);
  });

  it('stores the choice with the time it was made', () => {
    setBudgetLinked(false, new Date('2026-12-03T10:00:00Z'));
    expect(budgetLinked()).toBe(false);
    expect(JSON.parse(localStorage.getItem(BUDGET_LINK_KEY)!)).toEqual({ mode: 'track', at: '2026-12-03T10:00:00.000Z' });
    setBudgetLinked(true);
    expect(budgetLinked()).toBe(true);
  });

  it('follows a write that arrives from elsewhere, such as cloud sync, with no cache to go stale', () => {
    const seen = vi.fn();
    const off = subscribeBudgetLinked(seen);
    store.set(BUDGET_LINK_KEY, link('track', '2026-12-03T10:00:00Z'));
    expect(budgetLinked()).toBe(false);
    expect(seen).toHaveBeenCalled();
    off();
  });

  it('is synced', () => {
    expect(SYNC_KEYS).toContain(BUDGET_LINK_KEY);
  });
});

describe('syncMerge rule', () => {
  const NOW = Date.parse('2026-12-03T10:00:00Z');
  const early = link('track', '2026-12-01T10:00:00Z');
  const late = link('linked', '2026-12-02T10:00:00Z');
  /** This device holds a choice the cloud has not taken yet. */
  const changedHere = { localChanged: true, now: NOW };
  const pending = new Set([BUDGET_LINK_KEY]);

  it('keeps the later of a choice made here and the cloud’s, whichever side holds it', () => {
    expect(mergeBudgetLink(early, late, changedHere)).toBe(late);
    expect(mergeBudgetLink(late, early, changedHere)).toBe(late);
  });

  it('lets the cloud’s copy stand when this device has nothing new to save', () => {
    // The local copy came from an earlier sync; the cloud holds the latest saved choice.
    expect(mergeBudgetLink(late, early, { now: NOW })).toBe(early);
  });

  it('never lets a stamp from a clock that runs ahead beat a choice made here', () => {
    const daysAhead = link('linked', '2026-12-10T10:00:00Z');
    expect(mergeBudgetLink(early, daysAhead, changedHere)).toBe(early);
    // Two clocks a few minutes apart still count.
    const minutesAhead = link('linked', '2026-12-03T10:03:00Z');
    expect(mergeBudgetLink(early, minutesAhead, changedHere)).toBe(minutesAhead);
  });

  it('keeps the cloud copy on a tie, and whichever side is valid when one is not', () => {
    const other = link('linked', '2026-12-01T10:00:00Z');
    expect(mergeBudgetLink(early, other, changedHere)).toBe(other);
    expect(mergeBudgetLink(null, early)).toBe(early);
    expect(mergeBudgetLink(early, null)).toBe(early);
    expect(mergeBudgetLink('garbage', early)).toBe(early);
    expect(mergeBudgetLink(early, 'garbage', changedHere)).toBe(early);
    expect(parseBudgetLink('{"mode":"track"}')).toEqual({ mode: 'track', at: 0 });
  });

  it('in a sync, a choice waiting here is pushed only when it is the later one', () => {
    const newer = mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: late }, { [BUDGET_LINK_KEY]: early }, { pending, now: NOW });
    expect(newer.merged[BUDGET_LINK_KEY]).toBe(late);
    expect(newer.aheadKeys).toEqual([BUDGET_LINK_KEY]);
    const older = mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: early }, { [BUDGET_LINK_KEY]: late }, { pending, now: NOW });
    expect(older.merged[BUDGET_LINK_KEY]).toBe(late);
    expect(older.aheadKeys).toEqual([]);
  });

  it('in a sync, a copy already saved gives way, so a fast clock cannot keep undoing newer choices', () => {
    // Saved earlier by a device whose clock runs days ahead.
    const fast = link('track', '2026-12-10T10:00:00Z');
    const { merged, aheadKeys } = mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: fast }, { [BUDGET_LINK_KEY]: late }, { now: NOW });
    expect(merged[BUDGET_LINK_KEY]).toBe(late);
    expect(aheadKeys).toEqual([]);
  });

  it('a guest’s choice joins the account only when it is the later one', () => {
    const guest = (local: string, remote: string) => mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: local }, { [BUDGET_LINK_KEY]: remote }, { keepLocalOnly: true, now: NOW }).merged[BUDGET_LINK_KEY];
    expect(guest(late, early)).toBe(late);
    expect(guest(early, late)).toBe(late);
  });

  it('survives an older app that drops the key when it saves, and clearing it here still clears it', () => {
    // An app from before this setting pushed its row without the key.
    const kept = mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: early }, {}, { now: NOW });
    expect(kept.merged[BUDGET_LINK_KEY]).toBe(early);
    expect(kept.aheadKeys).toEqual([BUDGET_LINK_KEY]);
    // "Clear finance data" on this device is a pending removal.
    const cleared = mergeCloudBlob([BUDGET_LINK_KEY], { [BUDGET_LINK_KEY]: null }, { [BUDGET_LINK_KEY]: early }, { pending, now: NOW });
    expect(cleared.merged[BUDGET_LINK_KEY]).toBeUndefined();
    expect(cleared.aheadKeys).toEqual([BUDGET_LINK_KEY]);
  });

  it('round-trips through a backup, and a damaged value is refused', () => {
    const doc = (v: unknown) => JSON.stringify({ app: 'FinatriX', kind: 'backup', version: 1, exportedAt: '2026-12-03T10:00:00Z', data: { [BUDGET_LINK_KEY]: v } });
    const ok = parseBackup(doc({ mode: 'track', at: '2026-12-03T10:00:00Z' }));
    expect(ok.ok && ok.backup.values[BUDGET_LINK_KEY]).toBe(link('track', '2026-12-03T10:00:00Z'));
    expect(parseBackup(doc({ mode: 'sometimes' })).ok).toBe(false);
  });

  it('restoring a backup is choosing that mode now, so the restored choice is the one that syncs', () => {
    setBudgetLinked(true, new Date('2026-12-02T10:00:00Z'));
    const doc = JSON.stringify({ app: 'FinatriX', kind: 'backup', version: 1, exportedAt: '2026-11-01T10:00:00Z', data: { [BUDGET_LINK_KEY]: { mode: 'track', at: '2026-11-01T10:00:00Z' } } });
    const parsed = parseBackup(doc);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(restoreBackup(parsed.backup, new Date('2026-12-04T09:00:00Z')).ok).toBe(true);
    expect(budgetLinked()).toBe(false);
    expect(JSON.parse(localStorage.getItem(BUDGET_LINK_KEY)!)).toEqual({ mode: 'track', at: '2026-12-04T09:00:00.000Z' });
  });
});

describe('Home snapshot, notifications, reminders and widgets', () => {
  const CM = currentMonth();
  function seed() {
    // A plan that saves 25% of income, and a month of spending against it.
    localStorage.setItem('fx_bb_data', JSON.stringify({
      [CM]: { income: '40000', n: '50', w: '30', s: '20', vals: { rent: 15000, groceries: 5000, emergency: 10000 } },
    }));
    localStorage.setItem('fx_expenses', JSON.stringify([
      { id: '1', amount: 15000, category: 'rent', date: `${CM}-01` },
      { id: '2', amount: 2000, category: 'groceries', date: `${CM}-01` },
      { id: '3', amount: 3000, category: 'emergency', date: `${CM}-01` },
    ]));
  }
  beforeEach(() => clearNotificationState());

  it('Home keeps every spending figure and drops the plan’s savings rate and tips', () => {
    seed();
    const linked = readDashboard();
    expect(linked.budgetLinked).toBe(true);
    expect(linked.insights.some((i) => /You're saving \d+% of income/.test(i.text))).toBe(true);

    setBudgetLinked(false);
    const track = readDashboard();
    expect(track.budgetLinked).toBe(false);
    expect(track.insights.some((i) => /You're saving \d+% of income/.test(i.text))).toBe(false);
    expect(track.recommendations.every((r) => r.href !== '/tools/budget')).toBe(true);
    // Spending figures are the same in both modes.
    expect(track.monthlySpend).toBe(linked.monthlySpend);
    expect(track.monthlySetAside).toBe(linked.monthlySetAside);
    expect(track.monthlySpending).toBe(17000);
    expect(track.topCategories).toEqual(linked.topCategories);
  });

  it('notifications leave out the planned savings rate', () => {
    seed();
    expect(buildNotifications().some((n) => n.id.startsWith('savings-strong'))).toBe(true);
    setBudgetLinked(false);
    expect(buildNotifications().some((n) => n.id.startsWith('savings-strong'))).toBe(false);
  });

  it('the weekly reminder does not mention a budget', () => {
    const now = new Date(2026, 9, 7, 10, 0, 0);
    const prefs = { ...DEFAULT_REMINDER_PREFS, enabled: true, morning: false, midday: false };
    const ctx: ReminderContext = { expenses: [], upcoming: [], overspent: false };
    const sunday = (c: ReminderContext) => planReminders(now, prefs, c).find((p) => p.at.getDay() === 0);
    expect(sunday(ctx)?.body).toMatch(/budget/);
    expect(sunday({ ...ctx, budgetLinked: false })?.body).toBe('See how this month’s spending is going.');
  });

  it('Home never suggests planning a budget as the next step', () => {
    expect(readDashboard().nextAction?.href).toBe('/tools/budget');
    setBudgetLinked(false);
    expect(readDashboard().nextAction?.href).toBe('/tools/expenses');
  });

  it('morning and midday sayings never send someone to a budget', () => {
    const prefs = { ...DEFAULT_REMINDER_PREFS, enabled: true, morning: true, midday: true };
    const sayings = (budgetLinked: boolean) => {
      const out: string[] = [];
      // A year of days reaches every saying in both lists.
      for (let d = 0; d < 366; d += 1) {
        const now = new Date(2026, 0, 1 + d, 5, 0, 0);
        for (const p of planReminders(now, prefs, { expenses: [], upcoming: [], overspent: false, budgetLinked })) {
          if (p.kind === 'morning' || p.kind === 'midday') out.push(p.body);
        }
      }
      return out;
    };
    expect(sayings(true).some((b) => /\bbudget\b/i.test(b))).toBe(true);
    const track = sayings(false);
    expect(track.length).toBeGreaterThan(0);
    expect(track.some((b) => /\bbudget\b/i.test(b))).toBe(false);
  });

  it('the Reports export carries no budget, and the same spending', () => {
    seed();
    const linked = buildExpenseExport(CM)!;
    expect(linked.budget).toBeGreaterThan(0);
    expect(linked.categoryBudgets?.length).toBeGreaterThan(0);
    setBudgetLinked(false);
    const track = buildExpenseExport(CM)!;
    expect(track.budget).toBe(0);
    expect(track.trackOnly).toBe(true);
    expect(track.budgetUsedPct).toBeUndefined();
    expect(track.categoryBudgets).toBeUndefined();
    expect(track.breakdown).toEqual(linked.breakdown);
    expect(track.txCount).toBe(linked.txCount);
    expect(track.dailyAvg).toBe(linked.dailyAvg);
  });

  it('widgets carry no free-per-day amount and no "set a budget" prompt', () => {
    const now = new Date(2026, 2, 15, 14, 30);
    const input = {
      items: [{ id: 'a', date: '2026-03-02', category: 'groceries', amount: 300 }],
      cats: BUILTIN_CATS,
      budgetStore: { '2026-03': { vals: { groceries: 600 }, income: '5000', n: '50', w: '30', s: '20' } },
      currency: 'INR', hidden: false, lockScreenAmounts: false, now,
    };
    expect(buildWidgetPayload(input).days.length).toBeGreaterThan(0);
    const p = buildWidgetPayload({ ...input, trackOnly: true });
    expect(p.days).toEqual([]);
    expect(p.noBudget).toBe(false);
  });
});

describe('AI snapshot', () => {
  const tx = (date: string, amount: number, category = 'groceries') => ({ id: `${date}-${category}-${amount}`, date, category, amount });
  const input: SnapshotInput = {
    month: '2026-03', now: new Date(2026, 2, 15), currency: 'INR', cats: BUILTIN_CATS,
    items: [tx('2026-03-02', 900), tx('2026-03-12', 500, 'emergency'), tx('2026-02-02', 200)],
    budgetStore: { '2026-03': { income: '5000', n: '50', w: '30', s: '20', vals: { groceries: 600, emergency: 500, rent: 1200 } } },
  };

  beforeEach(() => {
    transport.mockReset();
    transport.mockResolvedValue({ ok: true, content: JSON.stringify({ answer: 'An explanation.', mode: 'data' }), model: 'test' });
    localStorage.setItem('fx_ai_consent', '1');
  });

  it('hands the model no budget figure, and every spending figure unchanged', () => {
    const full = buildSnapshot(input);
    const s = withoutBudget(full);
    const data = JSON.parse(snapshotJson(s));
    for (const key of ['totalBudget', 'remaining', 'spendableBudget', 'spendableRemaining', 'percentOfBudgetUsed', 'budgetStatus', 'dailySafeSpend']) {
      expect(data).not.toHaveProperty(key);
    }
    for (const c of data.categories) {
      expect(c).not.toHaveProperty('budget');
      expect(c).not.toHaveProperty('percentOfBudget');
      expect(c.spent).toBeGreaterThan(0);
    }
    // Rent is only in the plan: a budget line, not spending.
    expect(data.categories.some((c: { name: string }) => c.name === 'Rent')).toBe(false);
    expect(data.gaps[0]).toBe(TRACKING_ONLY_GAP);
    expect(data.gaps.some((g: string) => /No budget is set/.test(g))).toBe(false);
    expect(data.trackingOnly).toBe(true);
    // Spending is exactly what the linked snapshot says.
    expect(data.totalSpent).toBe(full.totalSpent);
    expect(data.spentOnNeedsAndWants).toBe(full.spentOnNeedsAndWants);
    expect(data.projectedMonthEnd).toBe(full.projectedMonthEnd);
    // A linked snapshot is serialised exactly as before.
    expect(snapshotJson(full)).toBe(JSON.stringify(full));
  });

  it('the briefing does not judge spending against a plan or ask for one', () => {
    // ₹900 of groceries against a ₹600 spending plan.
    const over = { ...input, budgetStore: { '2026-03': { income: '5000', n: '50', w: '30', s: '20', vals: { groceries: 600, emergency: 500 } } } };
    expect(financialInsights(buildSnapshot(over)).map((i) => i.title)).toContain('Recorded spending exceeds the plan');
    const titles = financialInsights(withoutBudget(buildSnapshot(over))).map((i) => i.title);
    expect(titles).not.toContain('Set a spending plan');
    expect(titles).not.toContain('Recorded spending exceeds the plan');
  });

  it('strips the budget from a focus, and drops focuses that are only about the budget', () => {
    const cat = focusWithoutBudget(buildFocusDetail({ kind: 'category', key: 'groceries', label: 'Groceries' }, input))!;
    expect(cat).not.toHaveProperty('budget');
    expect(cat).not.toHaveProperty('remaining');
    expect(cat.spent).toBe(900);
    const tl = focusWithoutBudget(buildFocusDetail({ kind: 'timeline', granularity: 'weekly' }, input))!;
    expect(tl).not.toHaveProperty('totalBudget');
    expect((tl.points as Array<Record<string, unknown>>).every((p) => !('plannedByThen' in p) && !('cumulativePct' in p))).toBe(true);
    expect(focusWithoutBudget({ kind: 'score', score: 70 })).toBeNull();
    expect(focusWithoutBudget({ kind: 'wallet' })).toBeNull();
  });

  it('ask() sends the track-only snapshot when the setting is on, and the full one otherwise', async () => {
    await ask({ ...input, question: 'Where did my money go?' });
    expect(transport.mock.calls[0][0].user).toContain('"totalBudget"');

    setBudgetLinked(false);
    await ask({ ...input, question: 'Where did my money go?' });
    const user: string = transport.mock.calls[1][0].user;
    expect(user).not.toContain('"totalBudget"');
    expect(user).not.toContain('"dailySafeSpend"');
    expect(user).toContain(TRACKING_ONLY_GAP);
    expect(user).toContain('"spentOnNeedsAndWants"');
    // The system prompt is pinned by hash on the server and never changes.
    expect(transport.mock.calls[1][0].system).toBe(transport.mock.calls[0][0].system);
  });

  it('calls the timeline a spending timeline, with nothing to ask about a budget', () => {
    const tl = { kind: 'timeline', granularity: 'weekly' } as const;
    expect(describeFocus(tl).title).toBe('Budget timeline');
    const track = describeFocus(tl, false);
    const overview = describeFocus({ kind: 'overview' }, false);
    expect(track.title).toBe('Spending timeline');
    for (const text of [track.title, track.subtitle, ...track.prompts, overview.subtitle, ...overview.prompts, focusAriaLabel(tl, false)]) {
      expect(text).not.toMatch(/budget/i);
    }
  });

  it('ask() names the timeline as the screen shows it, and the monthly review asks for no budget adherence', async () => {
    setBudgetLinked(false);
    await ask({ ...input, question: 'Why?', focus: { kind: 'timeline', granularity: 'weekly' } });
    expect(transport.mock.calls[0][0].user).toContain('The user is looking at: Spending timeline');
    await askForMonthlyReview({ ...input });
    expect(transport.mock.calls[1][0].user).toContain('monthly financial review');
    expect(transport.mock.calls[1][0].user).not.toContain('Budget adherence');
    setBudgetLinked(true);
    await askForMonthlyReview({ ...input });
    expect(transport.mock.calls[2][0].user).toContain('Budget adherence');
  });

  it('serialises the track-only snapshot into the user message without budget keys', () => {
    const msg = buildUserMessage(withoutBudget(buildSnapshot(input)), 'Hi');
    expect(msg).not.toContain('"spendableBudget"');
    expect(msg).toContain('"totalSpent"');
  });
});

describe('tour', () => {
  const env = { native: false, signedIn: true, hasData: true, wide: true };
  const shown = (trackOnly: boolean) => expensesChapter.steps.filter((st) => meetsNeeds(st.needs, { ...env, trackOnly }));

  it('shows one version of each Expense Tracker step, by mode', () => {
    const linked = shown(false).map((st) => st.id);
    const track = shown(true).map((st) => st.id);
    expect(linked).toEqual(expect.arrayContaining(['kpis', 'pacing', 'score', 'timeline', 'good']));
    expect(linked.some((id) => id.endsWith('-track'))).toBe(false);
    expect(track).toEqual(expect.arrayContaining(['kpis-track', 'pacing-track', 'timeline-track', 'good-track']));
    expect(track).not.toEqual(expect.arrayContaining(['kpis']));
    expect(track.some((id) => ['kpis', 'pacing', 'score', 'warnings', 'catbudgets', 'timeline', 'good'].includes(id))).toBe(false);
    // Absent means linked, so a chapter run without the setting is unchanged.
    expect(expensesChapter.steps.filter((st) => meetsNeeds(st.needs, env)).map((st) => st.id)).toEqual(linked);
  });

  it('the hub tagline and intro say nothing about a budget in track-only, and are unchanged when linked', () => {
    const track = chapterCopy(expensesChapter, true);
    expect(`${track.tagline} ${track.introBody}`).not.toMatch(/budget|safe to spend/i);
    expect(track.tagline).not.toBe(expensesChapter.tagline);
    expect(chapterCopy(expensesChapter, false)).toEqual({
      tagline: expensesChapter.tagline,
      introBody: expensesChapter.intro.body,
    });
    expect(expensesChapter.intro.body).toMatch(/Budget Builder/);
  });

  it('no step shown in track-only talks about a budget (the Budget Builder tool may be named)', () => {
    for (const st of shown(true)) {
      expect(`${st.title} ${st.body}`).not.toMatch(/budget(?! Builder)|safe to spend|month score/i);
    }
  });
});
