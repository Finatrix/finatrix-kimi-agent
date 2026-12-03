import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import ExpensePage from '../tools/pages/ExpensePage';

function renderPage() {
  return render(
    <MemoryRouter>
      <CurrencyProvider>
        <ExpensePage />
      </CurrencyProvider>
    </MemoryRouter>
  );
}

/**
 * Log one spend through the page's only structured route.
 *
 * The Overview tab used to carry its own inline form; it now carries the
 * one-line quick-add plus a button onto the same sheet the transaction list
 * opens, so there is a single place to answer each question.
 */
function openAddSheet(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Add an expense' }));
  const dialog = screen.getByRole('dialog');
  // A fresh ledger has no default category (M14), so choose one, as a person must.
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rent (Needs)' }));
  return dialog;
}

function addSpend(amount: string) {
  const dialog = openAddSheet();
  fireEvent.change(within(dialog).getByLabelText(/^Amount/), { target: { value: amount } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));
}

describe('ExpensePage (React) — dashboard wiring', () => {
  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  it('renders the dashboard header, KPIs and an export control', () => {
    renderPage();
    expect(screen.getByText('Your money, tracked and understood.')).toBeInTheDocument();
    expect(screen.getByText(/Export ▾/)).toBeInTheDocument();
    expect(screen.getByText('Monthly budget')).toBeInTheDocument();
    expect(screen.getByText('Money out')).toBeInTheDocument();
    // No budget: the slot is the action that fills it, not a dash.
    expect(screen.getByRole('link', { name: /Set a budget/ })).toHaveAttribute('href', '/tools/budget');
    // Needs / Wants / Savings summary block from Budget Builder sections.
    expect(screen.getByText('Needs · Wants · Savings')).toBeInTheDocument();
  });

  it('logs an expense that flows into Monthly spent and Top categories', () => {
    renderPage();
    addSpend('500');

    // Spent rolls up into the category chosen.
    const top = screen.getByText('Top spending categories').closest('.card') as HTMLElement;
    expect(within(top).getByText('Rent')).toBeInTheDocument();
    // The transactions list shows it too.
    const txList = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txList).getAllByText('₹500').length).toBeGreaterThan(0);
  });

  /**
   * Audit regression guard (P2): submitting the add form with no amount used
   * to return silently — nothing shown, nothing announced, focus unmoved — so
   * the page looked broken. A rejected submission must always say why.
   */
  it('rejects an empty amount out loud instead of doing nothing', () => {
    renderPage();
    const before = localStorage.getItem('fx_expenses');

    const dialog = openAddSheet();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/enter an amount/i);

    // The field is marked invalid, points at the message, and takes focus back.
    const amount = within(dialog).getByLabelText(/^Amount/);
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(amount).toHaveAccessibleDescription(/enter an amount/i);
    expect(amount).toHaveFocus();

    // …and nothing was written.
    expect(localStorage.getItem('fx_expenses')).toBe(before);
  });

  it('clears the rejection as soon as the amount is corrected, then saves', () => {
    renderPage();
    const dialog = openAddSheet();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    const amount = within(dialog).getByLabelText(/^Amount/);
    fireEvent.change(amount, { target: { value: '250' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(amount).toHaveAttribute('aria-invalid', 'false');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));
    const txList = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txList).getAllByText('₹250').length).toBeGreaterThan(0);
  });

  it('rejects a zero amount — it says nothing and still occupies the ledger', () => {
    renderPage();
    addSpend('0');
    expect(screen.getByRole('alert')).toHaveTextContent(/amount other than 0/i);
    expect(localStorage.getItem('fx_expenses')).toBeNull();
  });

  /**
   * Negative amounts are a deliberate capability, not an oversight: a refund,
   * reimbursement or cashback credit belongs to the category it reverses, so
   * netting it there is what keeps that category's total honest. This used to
   * be clamped to zero and rejected.
   */
  it('accepts a negative amount so a refund can be logged against its category', () => {
    renderPage();
    addSpend('-500');

    expect(screen.queryByRole('alert')).toBeNull();
    const saved = JSON.parse(localStorage.getItem('fx_expenses') ?? '[]');
    expect(saved).toHaveLength(1);
    expect(saved[0].amount).toBe(-500);
  });

  it('nets a refund against an earlier spend in the same category', () => {
    renderPage();
    addSpend('1200');
    addSpend('-200');

    const saved = JSON.parse(localStorage.getItem('fx_expenses') ?? '[]');
    expect(saved.map((e: { amount: number }) => e.amount).sort((a: number, b: number) => a - b))
      .toEqual([-200, 1200]);
    // Rendered with a real minus sign (U+2212), the same treatment every other
    // negative figure in the tools gets.
    const txList = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txList).getAllByText('−₹200').length).toBeGreaterThan(0);
  });

  it("reflects a Budget Builder allocation as this category's budget", () => {
    const now = new Date();
    const m = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    localStorage.setItem('fx_bb_data', JSON.stringify({ [m]: { vals: { rent: 20000 } } }));
    renderPage();
    const cat = screen.getByText('Category budgets').closest('.card') as HTMLElement;
    expect(within(cat).getByText('Rent')).toBeInTheDocument();
    expect(within(cat).getByText(/budget ₹20,000/)).toBeInTheDocument();
  });

  it('edits a transaction in place without creating a duplicate', () => {
    renderPage();
    // A Rent expense of 500.
    addSpend('500');

    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txCard).getByText('1 in ' + new Date().toLocaleString('en', { month: 'long', year: 'numeric' }))).toBeTruthy();

    // Open the edit modal via the row action.
    fireEvent.click(within(txCard).getByLabelText('Edit Rent'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Edit transaction')).toBeInTheDocument();

    // Change the amount and save.
    fireEvent.change(within(dialog).getByLabelText(/^Amount \(₹\)$/), { target: { value: '750' } });
    fireEvent.click(within(dialog).getByText('Save changes'));

    // Still exactly one transaction; monthly spent reflects the edit.
    expect(within(txCard).getByText(/^1 in /)).toBeTruthy();
    const spentCell = screen.getByText('Money out').closest('.stat-cell') as HTMLElement;
    expect(within(spentCell).getByText('₹750')).toBeInTheDocument();
  });

  it('deletes a transaction (after its exit animation) and can undo it', async () => {
    renderPage();
    addSpend('500');

    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByLabelText('Delete Rent'));

    // The row animates out first, and is hidden from assistive tech immediately
    // so a screen reader never announces a row that is on its way out.
    await waitFor(() => expect(within(txCard).queryByLabelText('Delete Rent')).toBeNull());
    const undo = screen.getByText('Undo');
    fireEvent.click(undo);

    // Transaction is restored.
    expect(within(txCard).getByLabelText('Delete Rent')).toBeInTheDocument();
  });

  function seedTwo() {
    const now = new Date();
    const m = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    localStorage.setItem('fx_expenses', JSON.stringify([
      { id: 't1', amount: 300, category: 'eating_out', date: `${m}-05`, merchant: 'Blue Bottle', note: 'coffee' },
      { id: 't2', amount: 1200, category: 'groceries', date: `${m}-06`, merchant: 'BigBasket', tags: ['weekly'] },
    ]));
  }

  it('searches transactions instantly by merchant', () => {
    seedTwo();
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txCard).getByText('Blue Bottle')).toBeInTheDocument();
    expect(within(txCard).getByText('BigBasket')).toBeInTheDocument();

    fireEvent.change(within(txCard).getByLabelText('Search transactions'), { target: { value: 'bigbasket' } });
    expect(within(txCard).queryByText('Blue Bottle')).toBeNull();
    expect(within(txCard).getByText('BigBasket')).toBeInTheDocument();
  });

  it('multi-selects and bulk-deletes with undo', async () => {
    seedTwo();
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;

    fireEvent.click(within(txCard).getByText('Select'));
    fireEvent.click(within(txCard).getByLabelText('Select all shown'));
    fireEvent.click(within(txCard).getByText('Delete'));

    // Both gone; undo restores them.
    await waitFor(() => expect(within(txCard).queryByText('Blue Bottle')).toBeNull());
    fireEvent.click(screen.getByText('Undo'));
    expect(within(txCard).getByText('Blue Bottle')).toBeInTheDocument();
    expect(within(txCard).getByText('BigBasket')).toBeInTheDocument();
  });

  /**
   * Unlike its neighbours this assertion is about WHERE the seeded dates fall
   * relative to today, so it is the one test in the suite that cannot read the
   * real clock: seedTwo() writes the 5th and 6th, which are "Earlier this
   * month" for most of the month but "Upcoming" on the 1st–4th. Pinning to the
   * 20th puts them behind both today and the start of the current week, which
   * is what the "Earlier this month" band actually means. Fake timers are
   * scoped to this test — the suite's other cases await real-timer waitFor.
   */
  it('groups transactions into a timeline', () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-07-20T09:00:00'));
    try {
      seedTwo();
      renderPage();
      const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
      expect(within(txCard).getByText('Earlier this month')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a first-run empty state with a CTA', () => {
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    expect(within(txCard).getByText('Start tracking your spending')).toBeInTheDocument();
    expect(within(txCard).getByRole('button', { name: /Add your first transaction/ })).toBeInTheDocument();
  });

  /* ── Regression: “Transactions → Add” modal submission ──────────────────
     The add-transaction dialog must always expose a working, visible submit
     path: open via “+ Add”, validate inline, save on form submission (button
     click or Enter’s implicit submit), persist, and update the list. */

  it('adds a transaction through the “+ Add” modal and persists it', () => {
    seedTwo();
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;

    fireEvent.click(within(txCard).getByText('+ Add'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Add a transaction')).toBeInTheDocument();

    // A visible, correctly-labelled primary submit control exists.
    const submit = within(dialog).getByRole('button', { name: 'Add transaction' });
    expect(submit).toHaveAttribute('type', 'submit');

    fireEvent.change(within(dialog).getByLabelText(/^Amount \(₹\)$/), { target: { value: '249.99' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Groceries (Needs)' }));
    fireEvent.click(submit);

    // Modal closes; the new transaction is in the list and persisted.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(txCard).getByText(/3 in /)).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem('fx_expenses') || '[]');
    expect(stored).toHaveLength(3);
    expect(stored[0].amount).toBe(249.99);
    expect(stored[0].category).toBe('groceries');
  });

  it('submits the modal form on Enter (implicit form submission)', () => {
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByRole('button', { name: /Add your first transaction/ }));
    const dialog = screen.getByRole('dialog');

    const amount = within(dialog).getByLabelText(/^Amount \(₹\)$/);
    fireEvent.change(amount, { target: { value: '75.5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Groceries (Needs)' }));
    // Enter in a single-line input triggers the form’s submit event natively;
    // jsdom doesn’t implement implicit submission, so fire it on the form.
    fireEvent.submit(amount.closest('form') as HTMLFormElement);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(JSON.parse(localStorage.getItem('fx_expenses') || '[]')[0].amount).toBe(75.5);
  });

  it('blocks an invalid modal submit with an inline error and saves nothing', () => {
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByRole('button', { name: /Add your first transaction/ }));
    const dialog = screen.getByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));

    // Modal stays open, each error is announced, nothing was written.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Enter an amount. Use a minus sign for a refund.', 'Choose a category.',
    ]);
    expect(within(dialog).getByLabelText(/^Amount \(₹\)$/)).toHaveAttribute('aria-invalid', 'true');
    expect(localStorage.getItem('fx_expenses')).toBeNull();
  });

  it('never files a spend under a category nobody chose (M14)', () => {
    renderPage();
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByRole('button', { name: /Add your first transaction/ }));
    const dialog = screen.getByRole('dialog');
    // A fresh ledger has no history, so nothing is preselected — not Rent.
    expect(within(dialog).queryAllByRole('button', { pressed: true })).toEqual([]);

    fireEvent.change(within(dialog).getByLabelText(/^Amount \(₹\)$/), { target: { value: '40' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a category.');
    expect(localStorage.getItem('fx_expenses')).toBeNull();

    // Choosing one clears the message and saves under it.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Eating Out (Wants)' }));
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add transaction' }));
    expect(JSON.parse(localStorage.getItem('fx_expenses') || '[]')[0].category).toBe('eating_out');
  });

  it('confirms deletion from the edit modal, deletes, and restores via undo', () => {
    renderPage();
    addSpend('500');

    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByLabelText('Edit Rent'));
    const dialog = screen.getByRole('dialog');

    // Footer Delete opens the confirmation layer (viewport-fixed since QA
    // pass 2 — it must exist and be reachable regardless of card scroll).
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = screen.getByRole('alertdialog');
    expect(within(confirm).getByText('Delete this transaction?')).toBeInTheDocument();

    // Cancel keeps the transaction.
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(JSON.parse(localStorage.getItem('fx_expenses') || '[]')).toHaveLength(1);

    // Confirmed delete removes it and closes the modal…
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(JSON.parse(localStorage.getItem('fx_expenses') || '[]')).toHaveLength(0);

    // …and Undo restores it, persisted.
    fireEvent.click(screen.getByText('Undo'));
    expect(JSON.parse(localStorage.getItem('fx_expenses') || '[]')).toHaveLength(1);
    expect(within(txCard).getByLabelText('Edit Rent')).toBeInTheDocument();
  });

  it('closes the edit modal on Escape', () => {
    renderPage();
    addSpend('500');
    const txCard = screen.getByText('Transactions').closest('.card') as HTMLElement;
    fireEvent.click(within(txCard).getByLabelText('Edit Rent'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
