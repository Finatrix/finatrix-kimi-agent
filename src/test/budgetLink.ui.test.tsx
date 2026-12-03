import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import ExpensePage from '../tools/pages/ExpensePage';
import DashboardPage from '../tools/pages/DashboardPage';
import { AuthProvider } from '../context/AuthContext';
import Onboarding from '../pages/Onboarding';
import { BudgetTimeline } from '../tools/ui/BudgetTimeline';
import { BUDGET_LINK_KEY, budgetLinked, setBudgetLinked } from '../tools/lib/budgetLink';
import type { ExpenseItem } from '../tools/lib/expense';

/**
 * F4 — "Track expenses only", as the user sees it: the switch, what the
 * Expense Tracker hides and keeps in each mode, and the onboarding choice.
 */

// Mid-month, with a rent bill detected from three earlier months, so the
// commitments card ("Still to come") and the forecast both have something to say.
const NOW = new Date('2026-08-10T09:00:00');
const CM = '2026-08';
let seq = 0;
const tx = (date: string, category: string, amount: number): ExpenseItem => ({ id: `t${seq++}`, date, category, amount });

function seed() {
  localStorage.setItem('fx_bb_data', JSON.stringify({
    [CM]: { income: '80000', n: '50', w: '30', s: '20', vals: { rent: 24000, groceries: 1000, eating_out: 3000, emergency: 5000 } },
  }));
  localStorage.setItem('fx_expenses', JSON.stringify([
    ...['2026-05', '2026-06', '2026-07'].map((m) => tx(`${m}-20`, 'rent', 24000)),
    tx(`${CM}-02`, 'groceries', 1500), // over its ₹1,000 budget → a budget warning
    tx(`${CM}-03`, 'eating_out', 600),
    tx(`${CM}-04`, 'emergency', 2000),
  ]));
}

function renderPage() {
  return render(<MemoryRouter><CurrencyProvider><ExpensePage /></CurrencyProvider></MemoryRouter>);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  localStorage.clear();
  cleanup();
  seq = 0;
});
afterEach(() => vi.useRealTimers());

const BUDGET_UI = ['Monthly budget', 'Budget used', 'Daily safe spend', 'Month score', 'Budget warnings', 'Free to spend', 'Free per day'];

describe('Expense Tracker budget link switch', () => {
  it('is a labelled radio group, linked by default', () => {
    seed();
    renderPage();
    const group = screen.getByRole('radiogroup', { name: 'Expense Tracker' });
    expect(within(group).getByRole('radio', { name: 'Linked to budget' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: 'Track expenses only' })).toHaveAttribute('aria-checked', 'false');
    // One tab stop: the checked option.
    expect(within(group).getByRole('radio', { name: 'Track expenses only' })).toHaveAttribute('tabindex', '-1');
    for (const text of BUDGET_UI) expect(screen.getAllByText(text).length).toBeGreaterThan(0);
  });

  it('track-only hides every budget figure and keeps the spending', () => {
    seed();
    renderPage();
    const before = within(screen.getByText('Money out').closest('.stat-cell') as HTMLElement).getByText('₹4,100').textContent;

    fireEvent.click(screen.getByRole('radio', { name: 'Track expenses only' }));

    expect(budgetLinked()).toBe(false);
    expect(screen.getByRole('radio', { name: 'Track expenses only' })).toHaveAttribute('aria-checked', 'true');
    // The change is said in words, in a polite live region.
    expect(screen.getByText('Budget figures are hidden. Totals, categories and trends stay.')).toHaveAttribute('aria-live', 'polite');

    for (const text of BUDGET_UI) expect(screen.queryByText(text)).toBeNull();
    expect(screen.queryByText(/Remaining budget|Over budget by|Set a budget/)).toBeNull();
    expect(screen.queryByText(/Category budgets|budget health/i)).toBeNull();
    expect(screen.queryByRole('progressbar', { name: /spending against budget/ })).toBeNull();

    // Kept: the same money-out total, the month's own record, categories,
    // the bills still to come, insights and the transactions.
    const money = screen.getByText('Money out').closest('.stat-cell') as HTMLElement;
    expect(within(money).getByText('₹4,100').textContent).toBe(before);
    expect(screen.getByText('Average a day')).toBeInTheDocument();
    expect(screen.getByText('Entries')).toBeInTheDocument();
    expect(screen.getByText('Top spending categories')).toBeInTheDocument();
    expect(screen.getByText('Still to come this month')).toBeInTheDocument();
    expect(screen.getByText('Needs · Wants · Savings')).toBeInTheDocument();
    expect(screen.getByText('Monthly savings')).toBeInTheDocument();
  });

  it('an empty month does not promise budget figures in track-only', () => {
    // Spending in an earlier month only, so this month's list is empty.
    localStorage.setItem('fx_expenses', JSON.stringify([tx('2026-07-20', 'rent', 24000)]));
    const { unmount } = renderPage();
    expect(screen.getByText(/see your budget health and insights/)).toBeTruthy();
    unmount();
    setBudgetLinked(false);
    renderPage();
    expect(screen.getByText(/see your totals and insights update/)).toBeTruthy();
    expect(screen.queryByText(/budget health/)).toBeNull();
  });

  it('switches with the arrow keys and back again', () => {
    seed();
    renderPage();
    const group = screen.getByRole('radiogroup', { name: 'Expense Tracker' });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(budgetLinked()).toBe(false);
    expect(screen.getByRole('radio', { name: 'Track expenses only' })).toHaveFocus();
    fireEvent.keyDown(group, { key: 'ArrowLeft' });
    expect(budgetLinked()).toBe(true);
    expect(screen.getByText('Monthly budget')).toBeInTheDocument();
  });

  it('follows a choice that arrives from another device while the page is open', () => {
    seed();
    renderPage();
    act(() => setBudgetLinked(false));
    expect(screen.queryByText('Monthly budget')).toBeNull();
  });

  it('analytics: the forecast and timeline lose the budget, keep the projection', () => {
    seed();
    setBudgetLinked(false);
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Analytics/ }));
    expect(screen.getByText('Month-end forecast')).toBeInTheDocument();
    expect(screen.queryByText(/spending budget/)).toBeNull();
    expect(screen.getByText('Spending timeline')).toBeInTheDocument();
    expect(screen.queryByText('Budget timeline')).toBeNull();
    expect(screen.getByText('Daily spending — August 2026')).toBeInTheDocument();
  });
});

describe('BudgetTimeline without the budget', () => {
  it('drops the budget line, its legend and the pacing verdict', () => {
    const items = [tx(`${CM}-02`, 'groceries', 1500)];
    const props = { items, month: CM, budgetOf: () => 10000, cfmt: (n: number) => `₹${n}`, code: 'INR', theme: 'dark', now: NOW };
    const { unmount } = render(<BudgetTimeline {...props} />);
    expect(screen.getByText('Budget pace')).toBeInTheDocument();
    unmount();
    render(<BudgetTimeline {...props} hideBudget />);
    expect(screen.queryByText('Budget pace')).toBeNull();
    expect(screen.queryByText(/ahead|behind|on pace/)).toBeNull();
    expect(screen.getByRole('img').getAttribute('aria-label')).not.toMatch(/Budget/);
    expect(screen.getByText('Spent')).toBeInTheDocument();
  });
});

describe('onboarding choice', () => {
  function walkTo(step: 'tracker') {
    render(<MemoryRouter><Onboarding /></MemoryRouter>);
    const income = screen.getByLabelText(/Monthly income/);
    fireEvent.change(income, { target: { value: '50000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    if (step === 'tracker') expect(screen.getByRole('heading', { name: 'How should your Expense Tracker work?' })).toBeInTheDocument();
  }

  it('offers both modes, linked selected, and saves "Track expenses only"', () => {
    walkTo('tracker');
    const group = screen.getByRole('radiogroup', { name: 'How should your Expense Tracker work?' });
    expect(within(group).getByRole('radio', { name: /Linked to budget/ })).toBeChecked();
    fireEvent.click(within(group).getByRole('radio', { name: /Track expenses only/ }));
    expect(within(group).getByRole('radio', { name: /Track expenses only/ })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' })); // → market
    fireEvent.click(screen.getByRole('button', { name: 'Continue' })); // → goal
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(budgetLinked()).toBe(false);
    expect(screen.getByText(/Expense Tracker is set to track expenses only\./)).toBeInTheDocument();
  });

  it('skipping keeps "Linked to budget" and writes nothing', () => {
    walkTo('tracker');
    fireEvent.click(screen.getByRole('radio', { name: /Track expenses only/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' })); // the tracker step
    fireEvent.click(screen.getByRole('button', { name: 'Skip' })); // market
    fireEvent.click(screen.getByRole('button', { name: 'Skip' })); // goal → done
    expect(screen.getByRole('heading', { name: 'Your dashboard is ready.' })).toBeInTheDocument();
    expect(budgetLinked()).toBe(true);
    expect(localStorage.getItem(BUDGET_LINK_KEY)).toBeNull();
  });
});

describe('Home dashboard tiles', () => {
  it('track-only shows actual spending in place of the plan’s savings rate', () => {
    seed();
    const view = () => render(<MemoryRouter><AuthProvider><CurrencyProvider><DashboardPage /></CurrencyProvider></AuthProvider></MemoryRouter>);
    const { unmount } = view();
    const kpis = () => screen.getByRole('group', { name: 'Key figures' });
    expect(within(kpis()).getByText('Planned savings rate')).toBeInTheDocument();
    expect(within(kpis()).getByText('Budgeted income')).toBeInTheDocument();
    unmount();

    setBudgetLinked(false);
    view();
    expect(within(kpis()).queryByText('Planned savings rate')).toBeNull();
    expect(within(kpis()).queryByText(/Budgeted/)).toBeNull();
    const spending = within(kpis()).getByText('Spending').parentElement as HTMLElement;
    // ₹1,500 groceries + ₹600 eating out; the ₹2,000 emergency transfer is set aside.
    expect(within(spending).getByText('₹2,100')).toBeInTheDocument();
    expect(within(kpis()).getByText('Money out')).toBeInTheDocument();
    expect(screen.queryByText(/budgeted income/)).toBeNull();
  });
});
