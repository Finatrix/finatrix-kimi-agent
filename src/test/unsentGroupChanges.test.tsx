import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/**
 * Group changes a group refused for good are kept on the phone and listed,
 * so nothing the person typed disappears without them choosing it (M5).
 */

const h = vi.hoisted(() => ({ flush: vi.fn() }));
vi.mock('../tools/lib/groupsApi', () => ({ flushGroupOutbox: h.flush }));

import { UnsentGroupChanges } from '../tools/ui/groups/UnsentGroupChanges';
import { loadOutbox, saveOutbox, type GroupChoice, type OutboxOp } from '../tools/lib/groups';

const refusal = { at: '2026-12-01T10:00:00Z', code: '42501', message: 'new row violates row-level security policy' };
const add = (key: string, uid: string, refused?: typeof refusal): OutboxOp => ({
  op: 'expense.add', key, uid, at: '2026-12-01T09:00:00Z', ...(refused ? { refused } : {}),
  row: { id: key, group_id: 'g-1', amount: 1200, category: 'groceries', note: 'BigBasket', spent_on: '2026-12-01', paid_by: 'm-1', split_rule: null, shares: null },
});
const groups = [{ id: 'g-1', name: 'Flatmates', currency: 'INR' }] as unknown as GroupChoice[];

beforeEach(() => {
  localStorage.clear();
  h.flush.mockReset().mockResolvedValue({ sent: 1, refused: [], waiting: 0 });
});
afterEach(cleanup);

describe('Not shared with the group', () => {
  it('lists only this account’s refused changes, with where and why', () => {
    saveOutbox([add('mine', 'u1', refusal), add('queued', 'u1'), add('theirs', 'u2', refusal)]);
    render(<UnsentGroupChanges uid="u1" groups={groups} currency="INR" />);
    expect(screen.getByRole('heading', { name: 'Not shared with the group' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('listitem')).toHaveTextContent('BigBasket');
    expect(screen.getByRole('listitem')).toHaveTextContent('Flatmates · You may no longer be in this group.');
  });

  it('renders nothing when nothing was refused', () => {
    saveOutbox([add('queued', 'u1')]);
    const { container } = render(<UnsentGroupChanges uid="u1" groups={groups} currency="INR" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sends one again on request', async () => {
    saveOutbox([add('mine', 'u1', refusal)]);
    render(<UnsentGroupChanges uid="u1" groups={groups} currency="INR" />);
    fireEvent.click(screen.getByRole('button', { name: /^Send again:/ }));
    expect(loadOutbox()[0].refused).toBeUndefined();
    await waitFor(() => expect(h.flush).toHaveBeenCalled());
  });

  it('removes one only when asked', () => {
    saveOutbox([add('mine', 'u1', refusal)]);
    render(<UnsentGroupChanges uid="u1" groups={groups} currency="INR" />);
    fireEvent.click(screen.getByRole('button', { name: /^Remove from this phone:/ }));
    expect(loadOutbox()).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Not shared with the group' })).toBeNull();
  });
});
