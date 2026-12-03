import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { MoneyField, PercentField } from '../tools/ui/MoneyField';
import { FxNote } from '../tools/ui/FxNote';
import { SplitFields } from '../tools/ui/groups/SplitFields';
import { splitDraftOf, type SplitState } from '../tools/lib/groupSplitForm';
import { BASELINE_RATES, loadRateOverrides } from '../tools/lib/fx';
import { TripSheet } from '../tools/travel/TripSheet';
import Onboarding from '../pages/Onboarding';

vi.mock('../tools/lib/fxLive', () => ({ refreshLiveRates: () => Promise.resolve('fresh') }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

/** Type into a field the way a person does: focus, text, leave. */
function enter(field: HTMLElement, text: string, leave = true) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  if (leave) fireEvent.blur(field);
}

describe('M8: a half-typed sum is kept on blur, with its error', () => {
  function Harness() {
    const [value, setValue] = useState(0);
    return (
      <>
        <MoneyField id="m" sym="₹" ariaLabel="Amount" value={value} onCommit={setValue} />
        <output data-testid="committed">{value}</output>
        <button type="button" onClick={() => setValue(99)}>Apply suggestion</button>
      </>
    );
  }

  it('keeps "12+" on screen and explains it, while 12 stays committed', () => {
    render(<Harness />);
    const field = screen.getByLabelText('Amount');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.change(field, { target: { value: '12+' } });
    fireEvent.blur(field);
    expect(field).toHaveValue('12+');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('This formula is incomplete.')).toBeInTheDocument();
    expect(screen.getByTestId('committed')).toHaveTextContent('12');

    // Coming back to it carries on from the draft.
    enter(field, '12+3');
    expect(screen.getByTestId('committed')).toHaveTextContent('15');
    expect(field).toHaveValue('15');
  });

  it('still drops a readable draft, and lets an outside write replace a kept one', () => {
    render(<Harness />);
    const field = screen.getByLabelText('Amount');
    enter(field, '007.50');
    expect(field).toHaveValue('7.5');
    enter(field, '5*');
    expect(field).toHaveValue('5*');
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion' }));
    expect(field).toHaveValue('99');
  });
});

describe('M9: the five boxes that refused sums', () => {
  it('setup: income, savings and goal take sums and a decimal key (m116)', () => {
    render(<MemoryRouter><Onboarding /></MemoryRouter>);
    const income = screen.getByLabelText(/Monthly income/);
    expect(income).toHaveAttribute('inputmode', 'decimal');
    expect(income).toHaveAttribute('data-fx-formula');
    const next = screen.getByRole('button', { name: 'Continue' });

    enter(income, '1,5');
    expect(next).toBeDisabled(); // a decimal comma is refused, never read as 15
    enter(income, '40,000+5,000.50');
    expect(next).toBeEnabled();
    fireEvent.click(next);

    const savings = screen.getByLabelText(/emergency savings/);
    enter(savings, '45000.50+1');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(); // more than income
    enter(savings, '45000/5');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('trip: the rate takes a sum and keeps a rate’s precision', () => {
    const onSave = vi.fn();
    render(
      <TripSheet trip={null} prefill={{ currency: 'IDR' }} trips={[]} homeCode="INR" homeSym="₹" cats={[]}
        today="2026-12-03" repriceCount={() => 0} onSave={onSave} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change the rate' }));
    const rate = screen.getByLabelText('1 IDR in INR');
    expect(rate).toHaveAttribute('data-fx-formula');
    enter(rate, '1/190', false);
    expect(screen.getByText('= ₹0.00526316')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start travel mode' }));
    expect(onSave.mock.calls[0][0].rate).toBeCloseTo(1 / 190, 10);
  });

  it('rate note: a sum sets the rate, and a bad entry keeps the last good one (m63)', () => {
    render(<FxNote displayCode="INR" currencies={['INR', 'USD']} />);
    fireEvent.click(screen.getByRole('button', { name: 'Set my own rates' }));
    const usd = screen.getByLabelText('1 USD in INR');
    const inrPerUsd = BASELINE_RATES.INR ?? 1;

    enter(usd, '80+3.5');
    const saved = loadRateOverrides().USD;
    expect(saved).toBeCloseTo(inrPerUsd / 83.5, 10);

    enter(usd, '83+');
    expect(loadRateOverrides().USD).toBe(saved);
    expect(screen.getByText('This formula is incomplete.')).toBeInTheDocument();

    enter(usd, '0');
    expect(loadRateOverrides().USD).toBe(saved);
    expect(screen.getByRole('alert')).toHaveTextContent('A rate must be more than 0.');

    enter(usd, '');
    expect(loadRateOverrides().USD).toBeUndefined(); // cleared on purpose: back to the built-in rate
  });

  it('split shares: a sum is a share, a decimal comma is refused', () => {
    const state: SplitState = { paidBy: 'me', rule: 'shares', included: ['me', 'p'], weights: {}, exact: {} };
    function Harness() {
      const [s, setS] = useState(state);
      return (
        <SplitFields people={[{ id: 'me', name: 'Me' }, { id: 'p', name: 'Priya' }]} meId="me" state={s}
          onChange={setS} amountPaise={30000} money={(p) => `₹${p / 100}`} sym="₹" />
      );
    }
    render(<Harness />);
    const priya = screen.getByLabelText('Priya’s share');
    expect(priya).toHaveAttribute('data-fx-formula');
    enter(priya, '3/2', false);
    expect(screen.getByText('= 1.5')).toBeInTheDocument();
    expect(screen.getByText('₹180')).toBeInTheDocument(); // 1.5 of 2.5 shares of ₹300

    expect(splitDraftOf({ ...state, weights: { p: '3/2' } }).values.p).toBe(1.5);
    expect(splitDraftOf({ ...state, weights: { p: '1,5' } }).values.p).toBeNaN();
    expect(splitDraftOf({ ...state, weights: { p: ' ' } }).values.p).toBe(1);
  });

  it('percentages: a sum commits its clamped result, a half-typed one keeps the last', () => {
    const seen: string[] = [];
    function Harness() {
      const [v, setV] = useState('20');
      return <PercentField id="pct" ariaLabel="Needs %" value={v} onChange={(n) => { seen.push(n); setV(n); }} />;
    }
    render(<Harness />);
    const pct = screen.getByLabelText('Needs %');
    expect(pct).toHaveAttribute('data-fx-formula');
    enter(pct, '100/3');
    expect(pct).toHaveValue('33.33');
    enter(pct, '50+60');
    expect(pct).toHaveValue('100');
    enter(pct, '40+');
    expect(seen.at(-1)).toBe('100');
    expect(pct).toHaveValue('40+');
    expect(pct).toHaveAttribute('aria-invalid', 'true');
  });
});
