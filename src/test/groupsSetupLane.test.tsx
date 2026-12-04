import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SplitCosts } from '../tools/ui/groups/SplitCosts';
import Onboarding from '../pages/Onboarding';
import type { GroupExpenseRow, GroupMemberRow } from '../tools/lib/groups';

vi.mock('../tools/lib/fxLive', () => ({ refreshLiveRates: () => Promise.resolve('fresh') }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function enter(field: HTMLElement, text: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

const member = (id: string, name: string): GroupMemberRow => ({ id, group_id: 'g', role: 'member', display_name: name, joined_at: '2026-11-01T00:00:00Z', left_at: null });
const dinner: GroupExpenseRow = {
  id: 'e1', group_id: 'g', amount: 600, category: 'eating_out', note: 'Dinner', spent_on: '2026-12-01', paid_by: 'p',
  split_rule: 'equal', shares: [{ member: 'me', value: 1 }, { member: 'p', value: 1 }], created_by: 'p', created_at: '2026-12-01T00:00:00Z',
  updated_by: 'p', updated_at: '2026-12-01T00:00:00Z', deleted_at: null,
};

describe('m67: overpaying in Mark as paid asks first', () => {
  function open(onMarkPaid = vi.fn(() => Promise.resolve())) {
    render(<SplitCosts groupName="Goa" currency="INR" members={[member('me', 'Me'), member('p', 'Priya')]} expenses={[dinner]} settlements={[]} meId="me" onMarkPaid={onMarkPaid} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark as paid' }));
    return onMarkPaid;
  }
  const confirmBtn = () => screen.getAllByRole('button', { name: /mark as paid/i }).at(-1)!;

  it('states what is owed and what was entered, and saves only after a second press', async () => {
    const onMarkPaid = open();
    enter(screen.getByLabelText('Amount paid'), '500');
    fireEvent.click(confirmBtn());
    expect(onMarkPaid).not.toHaveBeenCalled();
    const warning = screen.getByTestId('grp-overpay');
    expect(warning).toHaveTextContent('300.00');
    expect(warning).toHaveTextContent('500.00');
    fireEvent.click(screen.getByRole('button', { name: 'Yes, mark as paid' }));
    await waitFor(() => expect(onMarkPaid).toHaveBeenCalledTimes(1));
    expect((onMarkPaid.mock.calls[0] as unknown[])[1]).toBe(50000);
  });

  it('saves the exact amount, or less, at once', async () => {
    const onMarkPaid = open();
    fireEvent.click(confirmBtn());
    await waitFor(() => expect(onMarkPaid).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('grp-overpay')).toBeNull();
  });

  it('asks again after the amount changes', () => {
    const onMarkPaid = open();
    const amt = screen.getByLabelText('Amount paid');
    enter(amt, '500');
    fireEvent.click(confirmBtn());
    enter(amt, '600');
    expect(screen.queryByTestId('grp-overpay')).toBeNull();
    fireEvent.click(confirmBtn());
    expect(onMarkPaid).not.toHaveBeenCalled();
    expect(screen.getByTestId('grp-overpay')).toHaveTextContent('600.00');
  });
});

describe('m70 and m71: setup Continue explains itself and refuses non-money input', () => {
  const renderIt = () => render(<MemoryRouter><Onboarding /></MemoryRouter>);

  it('says why Continue is off, and links the reason to the button', () => {
    renderIt();
    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next).toBeDisabled();
    const why = document.getElementById(next.getAttribute('aria-describedby') ?? 'missing');
    expect(why).toHaveTextContent('Enter your monthly income');
    enter(screen.getByLabelText(/Monthly income/), '50,000');
    expect(next).toBeEnabled();
    expect(next).not.toHaveAttribute('aria-describedby');
  });

  it.each(['1e9', '1E9', '5e3', '0x10', 'abc'])('refuses %s with a clear message', (text) => {
    renderIt();
    enter(screen.getByLabelText(/Monthly income/), text);
    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next).toBeDisabled();
    expect(document.getElementById(next.getAttribute('aria-describedby')!)).toHaveTextContent('plain number');
  });

  it('refuses zero and absurdly large incomes with their own reasons', () => {
    renderIt();
    const field = screen.getByLabelText(/Monthly income/);
    enter(field, '0');
    expect(document.getElementById('onb-why')).toHaveTextContent('more than zero');
    enter(field, '99999999999999');
    expect(document.getElementById('onb-why')).toHaveTextContent('too large');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });
});
