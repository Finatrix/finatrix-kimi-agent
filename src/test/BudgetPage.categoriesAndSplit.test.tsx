import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import BudgetPage from '../tools/pages/BudgetPage';
import { currentMonth } from '../tools/lib/month';
import { loadCatViewFor } from '../tools/lib/budgetCatsMonth';
import { buildBudgetExport } from '../tools/lib/reports';
import { exportBudgetCsv } from '../tools/lib/exporters';
import { roundToTotal } from '../tools/lib/format';
import type { BudgetStore } from '../tools/lib/budget';

// Capture the rows a CSV is built from instead of downloading anything.
vi.mock('../lib/csv', async (orig) => ({
  ...(await orig<typeof import('../lib/csv')>()),
  csvBlob: vi.fn((rows: unknown) => rows),
}));
vi.mock('../lib/download', () => ({ downloadBlob: vi.fn(() => true), downloadPdf: vi.fn() }));

const CM = currentMonth();
const renderPage = () => render(<MemoryRouter><CurrencyProvider><BudgetPage /></CurrencyProvider></MemoryRouter>);
const needsCard = () => screen.getByText(/^Needs · /).closest('.card') as HTMLElement;
const store = (): BudgetStore => JSON.parse(localStorage.getItem('fx_bb_data') || '{}');

beforeEach(() => { localStorage.clear(); cleanup(); });

function addGym() {
  fireEvent.click(within(needsCard()).getByText('+ Add Category'));
  fireEvent.change(screen.getByDisplayValue('New category'), { target: { value: 'Gym' } });
  fireEvent.change(screen.getByLabelText(/^Gym amount/), { target: { value: '1500' } });
}

describe('deleting a category (M13)', () => {
  it('asks first, and Keep leaves it alone', () => {
    renderPage();
    addGym();
    const card = needsCard();
    fireEvent.click(within(card).getByRole('button', { name: 'Organise' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Delete Gym' }));
    expect(screen.getByDisplayValue('Gym')).toBeInTheDocument();
    expect(within(card).getByRole('group', { name: 'Delete Gym?' })).toHaveTextContent('Uncategorised');
    const keep = within(card).getByRole('button', { name: 'Keep Gym' });
    expect(keep).toHaveFocus();
    fireEvent.click(keep);
    expect(screen.getByDisplayValue('Gym')).toBeInTheDocument();
    expect(within(card).queryByRole('group', { name: 'Delete Gym?' })).toBeNull();
  });

  it('can be undone: same place, same state, same amount, same month', () => {
    renderPage();
    addGym();
    const card = needsCard();
    fireEvent.click(within(card).getByRole('button', { name: 'Organise' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Hide Gym' }));
    const gymKey = loadCatViewFor(CM).active.needs.find((c) => c.l === 'Gym')!.k;
    const orderBefore = loadCatViewFor(CM).active.needs.map((c) => c.k);

    fireEvent.click(within(card).getByRole('button', { name: 'Delete Gym' }));
    fireEvent.click(within(card).getByRole('button', { name: 'Delete Gym' }));
    expect(screen.queryByDisplayValue('Gym')).toBeNull();
    expect(loadCatViewFor(CM).active.needs.some((c) => c.k === gymKey)).toBe(false);
    expect(store()[CM].vals[gymKey]).toBeUndefined();

    const undo = within(card).getByRole('button', { name: 'Undo deleting Gym' });
    expect(undo).toHaveFocus();
    fireEvent.click(undo);

    expect(screen.getByDisplayValue('Gym')).toBeInTheDocument();
    const view = loadCatViewFor(CM);
    // Back for this month, so its spending resolves to it again.
    expect(view.active.needs.map((c) => c.k)).toEqual(orderBefore);
    expect(view.hidden.some((c) => c.k === gymKey)).toBe(true);
    expect(store()[CM].vals[gymKey]).toBe(1500);
    expect(within(card).queryByRole('button', { name: 'Undo deleting Gym' })).toBeNull();
  });
});

describe('adding a category (m58)', () => {
  it('puts the cursor in the new name box', () => {
    renderPage();
    fireEvent.click(within(needsCard()).getByText('+ Add Category'));
    expect(screen.getByDisplayValue('New category')).toHaveFocus();
  });
});

describe('the budget split', () => {
  it('never saves a split over 100% (m56)', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Needs %'), { target: { value: '60' } });
    expect(screen.getByText(/add up to 110%/)).toBeInTheDocument();
    expect(screen.getByLabelText('Needs %')).toHaveAttribute('aria-invalid', 'true');
    expect(store()[CM].n).toBe('50');
    // Once it fits, it saves.
    fireEvent.change(screen.getByLabelText('Wants %'), { target: { value: '20' } });
    expect(store()[CM]).toMatchObject({ n: '60', w: '20', s: '20' });
    expect(screen.getByLabelText('Needs %')).toHaveAttribute('aria-invalid', 'false');
  });

  it('shows parts that add up to the income (m57)', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText(/^Salary amount/), { target: { value: '4876' } });
    fireEvent.change(screen.getByLabelText('Needs %'), { target: { value: '33.3' } });
    fireEvent.change(screen.getByLabelText('Wants %'), { target: { value: '33.3' } });
    fireEvent.change(screen.getByLabelText('Save %'), { target: { value: '33.4' } });
    const row = screen.getByText('Needs', { selector: 'span' }).parentElement!;
    // Rounded one by one this read ₹1,624 + ₹1,624 + ₹1,629 = ₹4,877.
    expect(row).toHaveTextContent('Needs ₹1,624Wants ₹1,624Save ₹1,628');
    // Stored values are untouched.
    expect(store()[CM]).toMatchObject({ n: '33.3', w: '33.3', s: '33.4', income: '4876' });
  });

  it('rounds by largest remainder, for display only', () => {
    expect(roundToTotal([1623.708, 1623.708, 1628.584])).toEqual([1624, 1624, 1628]);
    expect(roundToTotal([2438, 1462.8, 975.2])).toEqual([2438, 1463, 975]);
    expect(roundToTotal([0, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe('budget export "Actual" (m53)', () => {
  it('is the logged spending, not the allocation', () => {
    localStorage.setItem('fx_bb_data', JSON.stringify({
      [CM]: { income: '60000', n: '50', w: '30', s: '20', vals: { rent: 20000, groceries: 6000, eating_out: 4000, stocks: 8000 } },
    }));
    localStorage.setItem('fx_expenses', JSON.stringify([
      { id: 'a', amount: 18000, category: 'rent', date: `${CM}-02` },
      { id: 'b', amount: 2500, category: 'groceries', date: `${CM}-06` },
      { id: 'c', amount: 1500, category: 'eating_out', date: `${CM}-09` },
    ]));
    const b = buildBudgetExport()!;
    expect(b.needs).toMatchObject({ allocated: 26000, actual: 20500 });
    expect(b.wants).toMatchObject({ allocated: 4000, actual: 1500 });
    expect(b.save).toMatchObject({ allocated: 8000, actual: 0 });
  });

  it('puts allocation and actual in their own CSV columns', async () => {
    const { csvBlob } = await import('../lib/csv');
    localStorage.setItem('fx_bb_data', JSON.stringify({
      [CM]: { income: '60000', n: '50', w: '30', s: '20', vals: { rent: 20000 } },
    }));
    localStorage.setItem('fx_expenses', JSON.stringify([{ id: 'a', amount: 12000, category: 'rent', date: `${CM}-02` }]));
    exportBudgetCsv(buildBudgetExport()!);
    const rows = vi.mocked(csvBlob).mock.calls.at(-1)![0] as string[][];
    const header = rows.find((r) => r[0] === 'Summary')!;
    expect(header).toEqual(['Summary', 'Percent', 'Limit', 'Allocated', 'Actual']);
    const needs = rows.find((r) => r[0] === 'Needs')!;
    expect(needs[header.indexOf('Allocated')]).toBe('₹20,000');
    expect(needs[header.indexOf('Actual')]).toBe('₹12,000');
  });
});
