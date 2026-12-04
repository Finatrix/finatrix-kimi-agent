import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { CurrencyProvider } from '../tools/CurrencyContext';
import { MemoryRouter } from 'react-router';
import BudgetPage from '../tools/pages/BudgetPage';

function renderPage() {
  return render(
    <MemoryRouter><CurrencyProvider>
      <BudgetPage />
    </CurrencyProvider></MemoryRouter>
  );
}

describe('BudgetPage (React) — wiring', () => {
  beforeEach(() => {
    localStorage.clear();
    cleanup();
  });

  it('renders with 50/30/20 defaults, V4 categories, an export control and an unallocated summary', () => {
    renderPage();
    expect(screen.getByText('The 50/30/20 rule, made effortless.')).toBeInTheDocument();
    // New V4 categories present; export control available.
    expect(screen.getByText('Eating Out')).toBeInTheDocument();
    expect(screen.getByText('Emergency Fund')).toBeInTheDocument();
    expect(screen.getByText(/Export budget/)).toBeInTheDocument();
    // Income is now multi-source: the legacy single figure seeds Salary, and
    // the take-home total is derived from every source.
    expect(screen.getByLabelText(/^Salary amount/)).toHaveValue('50000');
    expect(screen.getByLabelText('Total monthly take-home income')).toHaveTextContent('₹50,000');
    // No spend yet → whole income is unallocated + the "Start above" nudge.
    expect(screen.getByText('Unallocated')).toBeInTheDocument();
    expect(screen.getByText('Start above')).toBeInTheDocument();
  });

  it('opening the page saves nothing when nothing changed, and never saves the empty starting state', async () => {
    const { onLocalWrite } = await import('../tools/lib/storage');
    const { currentMonth } = await import('../tools/lib/month');
    const saved = JSON.stringify({ [currentMonth()]: { vals: { rent: 12000 }, income: '64000', n: '50', w: '30', s: '20', inc: { salary: 64000 } } });
    localStorage.setItem('fx_bb_data', saved);
    const written: string[] = [];
    const off = onLocalWrite((key) => { if (key === 'fx_bb_data') written.push(localStorage.getItem(key) ?? ''); });
    try {
      renderPage();
      expect(screen.getByLabelText(/^Salary amount/)).toHaveValue('64000');
    } finally {
      off();
    }
    expect(written).toEqual([]);
    expect(localStorage.getItem('fx_bb_data')).toBe(saved);
  });

  it('recomputes labels + split warning when a percentage changes', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Needs %'), { target: { value: '60' } });
    // 60 + 30 + 20 = 110 → warning shown and the Needs card label updates live.
    expect(screen.getByText(/add up to 110%\. Bring them down to 100%/)).toBeInTheDocument();
    expect(screen.getByText('Needs · 60%')).toBeInTheDocument();
    // Under 100% keeps the original message.
    fireEvent.change(screen.getByLabelText('Needs %'), { target: { value: '40' } });
    expect(screen.getByText('Percentages must add up to 100%')).toBeInTheDocument();
  });

  it('adds a custom category that persists', () => {
    renderPage();
    const addButtons = screen.getAllByText('+ Add Category');
    expect(addButtons.length).toBe(3); // one per section (Needs/Wants/Savings)
    fireEvent.click(addButtons[0]); // Needs
    const nameInput = screen.getByDisplayValue('New category');
    fireEvent.change(nameInput, { target: { value: 'Gym' } });
    expect(screen.getByDisplayValue('Gym')).toBeInTheDocument();
    // Persisted + cloud-synced under fx_bb_cats.
    expect(JSON.parse(localStorage.getItem('fx_bb_cats') || '{}').needs?.[0]?.l).toBe('Gym');
  });

  it('flags a category as over-limit from a spend entry', () => {
    renderPage();
    // Needs limit at 50% of 50,000 = 25,000. Enter 30,000 of rent → over by 5,000.
    const rentRow = screen.getByText('Rent').closest('.row-line') as HTMLElement;
    const rentInput = rentRow.querySelector('input') as HTMLInputElement;
    fireEvent.change(rentInput, { target: { value: '30000' } });
    expect(screen.getByText('Over by ₹5,000')).toBeInTheDocument();
  });
});
