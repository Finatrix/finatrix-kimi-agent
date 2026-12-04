import { beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import SubscriptionsPage from '../tools/pages/SubscriptionsPage';
import { loadRadarPrefs } from '../tools/lib/subscriptions';

beforeEach(() => { cleanup(); localStorage.clear(); });

const show = () => render(<MemoryRouter><CurrencyProvider><SubscriptionsPage /></CurrencyProvider></MemoryRouter>);

describe('Free trial form (m74)', () => {
  it('says a past end date has passed, instead of asking for the name', () => {
    show();
    const name = screen.getByLabelText('Service');
    const end = screen.getByLabelText('Trial ends on');
    fireEvent.change(name, { target: { value: 'Spotify' } });
    fireEvent.change(end, { target: { value: '2000-01-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add trial' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/already passed/);
    expect(alert).not.toHaveTextContent(/name/i);
    expect(end).toHaveAttribute('aria-invalid', 'true');
    expect(end).toHaveAttribute('aria-describedby', 'sub-trial-err');
    expect(name).not.toHaveAttribute('aria-invalid');
    expect(loadRadarPrefs().trials).toHaveLength(0);

    // Fixing the date clears the message and adds the trial.
    fireEvent.change(end, { target: { value: '2999-01-15' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add trial' }));
    expect(loadRadarPrefs().trials.map((t) => t.name)).toEqual(['Spotify']);
  });
});
