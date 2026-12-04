import { beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import { MarketProvider } from '../tools/MarketContext';
import { ToastProvider } from '../tools/ui/Toast';
import GoalComparison from '../tools/ui/GoalComparison';
import GoalPlannerPage from '../tools/pages/GoalPlannerPage';
import { computeGoalPlanner, goalMinTarget, GOAL_CALC_MIN_TARGET } from '../tools/lib/goals';
import { marketFor } from '../tools/lib/markets';

beforeEach(() => { cleanup(); localStorage.clear(); });

describe('Goal scenario comparison (M17)', () => {
  const market = marketFor('US');
  const baseline = computeGoalPlanner(
    { name: 'Car', targetToday: 20000, years: 5, existing: 0, inflate: true },
    market.goals.inflation, market.goals.paths,
  );
  const money = (n: number) => `$${n}`;

  it('does not crash while a small target is typed', () => {
    // The US minimum (100) is below the calculation's floor (1,000): 5 → 50 →
    // 500 used to pass the form check, return no paths and crash the page.
    expect(market.goals.minTarget).toBeLessThan(GOAL_CALC_MIN_TARGET);
    render(<MemoryRouter><CurrencyProvider><GoalComparison baseline={baseline} market={market} money={money} /></CurrencyProvider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Show the scenario comparison' }));
    const target = screen.getByLabelText('Alternative target in today’s money');
    for (const v of ['5', '50', '500']) {
      fireEvent.change(target, { target: { value: v } });
      expect(screen.queryByRole('region', { name: 'Goal scenario comparison' })).toBeNull();
      expect(screen.getByText(new RegExp(`at least \\$${goalMinTarget(market.goals.minTarget)},`))).toBeInTheDocument();
    }
    fireEvent.change(target, { target: { value: '5000' } });
    expect(screen.getByRole('region', { name: 'Goal scenario comparison' })).toBeInTheDocument();
  });
});

describe('Goal planner messages (m45)', () => {
  it('names the savings box when it is blank, not the deadline', () => {
    render(<MemoryRouter><CurrencyProvider><MarketProvider><ToastProvider><GoalPlannerPage /></ToastProvider></MarketProvider></CurrencyProvider></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/^Already saved/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show me the path' }));
    expect(screen.getByText(/Enter how much you have already saved/)).toBeInTheDocument();
    expect(screen.queryByText(/whole-year deadline/)).toBeNull();
  });
});
