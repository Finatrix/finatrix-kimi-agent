import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import { ToastProvider } from '../tools/ui/Toast';
import ExpensePage from '../tools/pages/ExpensePage';
import type { ExpenseItem } from '../tools/lib/expense';
import type { BudgetStore } from '../tools/lib/budget';

/**
 * Expense Tracker fixes for 2.0.1 that live in the page itself: what a total
 * is labelled, which "spending" insights leave savings out, future months,
 * the recurring summary, the heatmap readout on touch, row amounts, the
 * keyboard hint, and deletes that survive leaving the page.
 *
 * The clock is pinned at the TOP LEVEL: the module graph reads the date at import.
 */
vi.useFakeTimers({ shouldAdvanceTime: true });
vi.setSystemTime(new Date(2026, 4, 15, 12, 0, 0)); // 15 May 2026

const CM = '2026-05';
let seq = 0;
const tx = (date: string, category: string, amount: number, extra: Partial<ExpenseItem> = {}): ExpenseItem =>
  ({ id: `t${++seq}`, date, category, amount, ...extra });

function seed(items: ExpenseItem[]) {
  localStorage.setItem('fx_expenses', JSON.stringify(items));
  const store: BudgetStore = { [CM]: { vals: {}, income: '100000', n: '50', w: '30', s: '20' } };
  localStorage.setItem('fx_bb_data', JSON.stringify(store));
}

function renderPage() {
  return render(
    <MemoryRouter>
      <CurrencyProvider>
        <ToastProvider>
          <ExpensePage />
        </ToastProvider>
      </CurrencyProvider>
    </MemoryRouter>,
  );
}

const txCard = () => screen.getByText('Transactions').closest('.card') as HTMLElement;
const stored = () => JSON.parse(localStorage.getItem('fx_expenses') || '[]') as ExpenseItem[];

beforeEach(() => { localStorage.clear(); cleanup(); });

describe('what the headline total contains (M10)', () => {
  it('calls all outflow "Money out" and says how much of it was saved or invested', () => {
    seed([tx(`${CM}-02`, 'groceries', 1584), tx(`${CM}-03`, 'stocks', 1511)]);
    renderPage();
    const cell = screen.getByText('Money out').closest('.stat-cell') as HTMLElement;
    expect(cell).toHaveTextContent('₹3,095');
    expect(cell).toHaveTextContent('₹1,511 of it saved or invested');
  });

  it('adds no saved line when nothing was set aside', () => {
    seed([tx(`${CM}-02`, 'groceries', 900)]);
    renderPage();
    const cell = screen.getByText('Money out').closest('.stat-cell') as HTMLElement;
    expect(cell).not.toHaveTextContent(/saved or invested/);
  });
});

describe('a month that has not started (m54)', () => {
  it('counts every day as remaining instead of calling it complete', () => {
    seed([tx('2026-06-04', 'rent', 20000)]);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next month' }));
    expect(screen.queryByText('Month complete')).toBeNull();
    expect(screen.getByText('Not started yet')).toBeInTheDocument();
  });
});

describe('Analytics: "spending" insights leave savings out (M11)', () => {
  it('names a spending category as the top one, and a spending day as the busiest', () => {
    seed([
      tx(`${CM}-04`, 'loan_invest', 2595),
      tx(`${CM}-05`, 'groceries', 300),
      tx(`${CM}-06`, 'eating_out', 120),
    ]);
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Analytics/ }));
    expect(screen.getByText(/Top spending category:/).parentElement).toHaveTextContent('Groceries');
    // The heatmap's day 4 holds only the investment, so it reads as no spending.
    expect(screen.getByRole('button', { name: /^4 May 2026: ₹0, 0 transactions/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^5 May 2026: ₹300, 1 transaction$/ })).toBeInTheDocument();
  });
});

describe('the heatmap readout (M12)', () => {
  it('keeps a pressed day selected instead of toggling it off again', () => {
    seed([tx(`${CM}-05`, 'groceries', 300)]);
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Analytics/ }));
    const day = screen.getByRole('button', { name: /^5 May 2026:/ });
    // A tap: the browser's emulated hover and focus land first, then the click.
    fireEvent.pointerEnter(day, { pointerType: 'touch' });
    fireEvent.focus(day);
    fireEvent.click(day);
    expect(day).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(day);
    expect(day).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the Recurring tab (m52, m65)', () => {
  it('shows a note, not ₹0 totals, before any pattern exists', () => {
    seed([tx(`${CM}-01`, 'rent', 20000, { recurring: true })]);
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Recurring/ }));
    expect(screen.queryByText(/Est\. monthly recurring/)).toBeNull();
    expect(screen.getByText(/once it repeats/)).toBeInTheDocument();
  });

  it('counts recurring spending only, and names the savings it leaves out', () => {
    seed([
      tx('2026-04-01', 'rent', 20000, { recurring: true }), tx(`${CM}-01`, 'rent', 20000, { recurring: true }),
      tx('2026-04-03', 'stocks', 5000, { recurring: true, merchant: 'SIP' }),
      tx(`${CM}-03`, 'stocks', 5000, { recurring: true, merchant: 'SIP' }),
    ]);
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Recurring/ }));
    const monthly = screen.getByText('Est. monthly recurring spending').closest('.stat-cell') as HTMLElement;
    expect(monthly).toHaveTextContent('₹20,000');
    expect(screen.getByText(/Savings, investments and transfers \(₹5,000 a month\)/)).toBeInTheDocument();
  });
});

describe('transaction rows', () => {
  it('keep the paise that were typed (m55)', () => {
    seed([tx(`${CM}-05`, 'groceries', 1200.5, { merchant: 'Market' })]);
    renderPage();
    expect(within(txCard()).getByText('₹1,200.50')).toBeInTheDocument();
  });
});

describe('the keyboard hint in the add sheet (m60)', () => {
  const real = window.matchMedia;
  afterEach(() => { window.matchMedia = real; });

  it('is left out on a touch screen', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Add an expense' }));
    expect(within(screen.getByRole('dialog')).queryByText(/to save,/)).toBeNull();
  });

  it('is shown where there is a mouse and keyboard', () => {
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(pointer: fine)' })) as typeof window.matchMedia;
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Add an expense' }));
    expect(within(screen.getByRole('dialog')).getByText(/to save,/)).toBeInTheDocument();
  });
});

describe('deletes during the exit animation (m48)', () => {
  it('keeps the first row deleted when a second is deleted before it lands', async () => {
    seed([tx(`${CM}-05`, 'groceries', 300, { merchant: 'Alpha' }), tx(`${CM}-06`, 'groceries', 400, { merchant: 'Beta' })]);
    renderPage();
    fireEvent.click(within(txCard()).getByLabelText(/^Delete Alpha/));
    fireEvent.click(within(txCard()).getByLabelText(/^Delete Beta/));
    await waitFor(() => expect(stored()).toHaveLength(0));
  });

  it('still deletes when the page is left mid-animation', () => {
    seed([tx(`${CM}-05`, 'groceries', 300, { merchant: 'Alpha' }), tx(`${CM}-06`, 'groceries', 400, { merchant: 'Beta' })]);
    const view = renderPage();
    fireEvent.click(within(txCard()).getByLabelText(/^Delete Alpha/));
    act(() => view.unmount());
    expect(stored().map((e) => e.merchant)).toEqual(['Beta']);
  });
});
