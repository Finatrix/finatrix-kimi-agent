import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import TransactionModal, { type FlatCat } from '../tools/ui/TransactionModal';
import type { ExpenseItem } from '../tools/lib/expense';
import {
  DEFAULT_HOME_CATS, everydayCategory, summarizeTrip, tripDefaults, tripTagDefault, type Trip,
} from '../tools/lib/trips';

/**
 * "Add to ‹trip›": everyday costs logged during a trip (rent, bills, savings…)
 * stay out of its totals unless the person ticks them in, and saved data is
 * never re-tagged.
 */

// New spends are dated today, so today is pinned inside the trip (top level, not per test).
vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date(2026, 11, 2, 12));

const NOW = '2026-11-24T10:00:00.000Z';
const trip: Trip = {
  id: 'trip_dubai', name: 'Dubai trip', place: 'United Arab Emirates', currency: 'AED', homeCurrency: 'INR',
  start: '2026-12-01', end: '2026-12-05', rate: 24, rateSource: 'live', rateAsOf: '2026-11-24',
  homeCats: [...DEFAULT_HOME_CATS], createdAt: NOW, updatedAt: NOW,
};

// The Budget Builder's own categories, as the form receives them.
const cats: FlatCat[] = [
  { k: 'rent', l: 'Rent', ic: 'rent', section: 'needs' },
  { k: 'utilities', l: 'Utilities / Bills', ic: 'bills', section: 'needs' },
  { k: 'insurance', l: 'Insurance', ic: 'shield', section: 'needs' },
  { k: 'groceries', l: 'Groceries', ic: 'grocery', section: 'needs' },
  { k: 'transport', l: 'Transport', ic: 'transport', section: 'needs' },
  { k: 'eating_out', l: 'Eating Out', ic: 'dining', section: 'wants' },
  { k: 'shopping', l: 'Shopping', ic: 'shopping', section: 'wants' },
  { k: 'loan_invest', l: 'Investment for Loan', ic: 'emi', section: 'save' },
  { k: 'stocks', l: 'Stocks / Equity', ic: 'trending', section: 'save' },
  { k: 'transfers', l: 'Transfers', ic: 'refresh', section: 'save' },
  { k: 'my_sip', l: 'My SIP', ic: 'trending', section: 'save' },
];

describe('what counts towards a trip by default', () => {
  it('leaves out rent, bills, insurance, EMIs, investments, savings and transfers', () => {
    for (const k of ['rent', 'utilities', 'insurance', 'loan_invest', 'stocks', 'transfers', 'my_sip']) {
      expect(tripTagDefault(trip, k, false, cats), k).toBe(false);
    }
  });

  it('resolves original and free-form keys through migrateCategory', () => {
    // "bills" is Utilities / Bills, "emi" Investment for Loan, "invest_et" Stocks.
    for (const k of ['bills', 'emi', 'invest_et', 'housing', 'savings', 'investment', 'transfer']) {
      expect(everydayCategory(k, cats), k).toBe(true);
    }
    // Without the user's categories the built-in keys still resolve.
    expect(everydayCategory('insurance')).toBe(true);
    expect(everydayCategory('emergency')).toBe(true);
  });

  it('counts everything else, but not a recurring spend', () => {
    for (const k of ['eating_out', 'groceries', 'transport', 'shopping', 'food', 'travel']) {
      expect(tripTagDefault(trip, k, false, cats), k).toBe(true);
    }
    expect(tripTagDefault(trip, 'eating_out', true, cats)).toBe(false);
    expect(tripTagDefault(null, 'eating_out', false, cats)).toBe(false);
  });

  it('keeps pricing in the trip currency for an everyday cost not on the stays-home list', () => {
    // Insurance is not on the trip's stays-home list: paid in AED, but not trip spending.
    expect(tripDefaults(trip, 'insurance', false, cats)).toMatchObject({ paidInTrip: true, tripId: null });
    expect(tripDefaults(trip, 'eating_out', false, cats)).toMatchObject({ paidInTrip: true, tripId: 'trip_dubai' });
    expect(tripDefaults(trip, 'rent', false, cats)).toMatchObject({ paidInTrip: false, tripId: null });
  });
});

describe('trip totals', () => {
  it('include only tagged spends, and keep old tagged ones', () => {
    const items: ExpenseItem[] = [
      { id: 'a', amount: 2880, date: '2026-12-02', category: 'eating_out', tripId: 'trip_dubai', fxAmount: 120, fxCurrency: 'AED', fxRate: 24 },
      // Rent paid during the trip, untagged: never pulled in.
      { id: 'b', amount: 25000, date: '2026-12-03', category: 'rent' },
      // Old data: an investment tagged before this change keeps counting.
      { id: 'c', amount: 1000, date: '2026-12-03', category: 'stocks', tripId: 'trip_dubai' },
    ];
    const s = summarizeTrip(trip, items, '2026-12-05');
    expect(s.homeTotal).toBe(3880);
    expect(s.count).toBe(2);
  });
});

/* ── The form ──────────────────────────────────────────────────────────── */

beforeEach(cleanup);

function renderModal(defaultCat: string, editing: ExpenseItem | null = null) {
  const onSave = vi.fn();
  render(<TransactionModal editing={editing} cats={cats} sym="₹" defaultCat={defaultCat} trips={[trip]}
    todayKey="2026-12-02" scheduleLimit="2027-01-31" onSave={onSave} onClose={vi.fn()} />);
  return onSave;
}

const tick = () => screen.getByRole('checkbox', { name: /^Add to Dubai trip/ });

function saveNew(onSave: ReturnType<typeof vi.fn>, amount = '100') {
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
  expect(onSave).toHaveBeenCalledTimes(1);
  return onSave.mock.calls[0][0] as ExpenseItem;
}

describe('the "Add to ‹trip›" tick box', () => {
  it('starts unticked for rent and saves it outside the trip', () => {
    const onSave = renderModal('rent');
    expect(tick()).not.toBeChecked();
    expect(saveNew(onSave).tripId).toBeUndefined();
  });

  it('starts ticked for eating out and tags it with the trip', () => {
    const onSave = renderModal('eating_out');
    expect(tick()).toBeChecked();
    expect(saveNew(onSave)).toMatchObject({ tripId: 'trip_dubai', fxCurrency: 'AED' });
  });

  it('lets the person override the default either way', () => {
    let onSave = renderModal('eating_out');
    fireEvent.click(tick());
    expect(saveNew(onSave).tripId).toBeUndefined();
    cleanup();
    onSave = renderModal('insurance');
    expect(tick()).not.toBeChecked();
    fireEvent.click(tick());
    expect(saveNew(onSave).tripId).toBe('trip_dubai');
  });

  it('is shown only while the date is inside the trip', () => {
    renderModal('eating_out');
    expect(tick()).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-12-20' } });
    expect(screen.queryByRole('checkbox', { name: /^Add to/ })).toBeNull();
  });
});

describe('editing keeps the tag a spend was saved with', () => {
  it('keeps an old trip-tagged rent in the trip', () => {
    const old: ExpenseItem = { id: 'old', amount: 25000, date: '2026-12-03', category: 'rent', tripId: 'trip_dubai' };
    const onSave = renderModal('rent', old);
    expect(tick()).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'old', amount: 25000, tripId: 'trip_dubai' }));
  });

  it('never pulls an untagged spend dated in the trip into it', () => {
    const old: ExpenseItem = { id: 'old', amount: 500, date: '2026-12-03', category: 'eating_out' };
    const onSave = renderModal('eating_out', old);
    expect(tick()).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave.mock.calls[0][0].tripId).toBeUndefined();
  });

  it('keeps the tag of a spend whose trip was deleted', () => {
    const old: ExpenseItem = { id: 'old', amount: 500, date: '2026-12-03', category: 'eating_out', tripId: 'trip_gone' };
    const onSave = vi.fn();
    render(<TransactionModal editing={old} cats={cats} sym="₹" defaultCat="eating_out" trips={[]}
      todayKey="2026-12-02" scheduleLimit="2027-01-31" onSave={onSave} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onSave.mock.calls[0][0].tripId).toBe('trip_gone');
  });
});
