import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import { MarketProvider } from '../tools/MarketContext';
import { ToastProvider } from '../tools/ui/Toast';
import ParkSmartPage from '../tools/pages/ParkSmartPage';

vi.mock('../lib/analytics', () => ({ track: vi.fn() }));

const show = () => render(
  <MemoryRouter><CurrencyProvider><MarketProvider><ToastProvider><ParkSmartPage /></ToastProvider></MarketProvider></CurrencyProvider></MemoryRouter>,
);
const compare = () => fireEvent.click(screen.getByRole('button', { name: 'Compare the options' }));

beforeEach(() => { cleanup(); localStorage.clear(); });

describe('ParkSmart validation', () => {
  it('says a huge amount is too large, not too small (m72)', () => {
    show();
    const amount = screen.getByLabelText(/Amount to park/);
    fireEvent.change(amount, { target: { value: '5000000000000' } });
    compare();
    expect(screen.getByRole('alert')).toHaveTextContent('no greater than 1 trillion');
    expect(screen.queryByText(/at least/)).toBeNull();
  });

  it('marks the amount field and keeps the message beside it (m73)', () => {
    show();
    const amount = screen.getByLabelText(/Amount to park/);
    fireEvent.change(amount, { target: { value: '5' } });
    compare();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/at least/);
    expect(alert.id).toBe('ps-amount-err');
    expect(amount).toHaveAttribute('aria-invalid', 'true');
    expect(amount.getAttribute('aria-describedby')).toContain('ps-amount-err');
    // Correcting the field clears it.
    fireEvent.change(amount, { target: { value: '50000' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(amount).toHaveAttribute('aria-invalid', 'false');
  });

  it('marks only the blank rate in an entered-rates market (m73)', () => {
    localStorage.setItem('fx_market', 'AU');
    localStorage.setItem('fx_currency', 'AUD');
    show();
    fireEvent.change(screen.getByLabelText('Annual net rate for option 1 (%)'), { target: { value: '4.5' } });
    compare();
    expect(screen.getByRole('alert')).toHaveTextContent('A blank rate is not zero');
    expect(screen.getByLabelText('Annual net rate for option 1 (%)')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByLabelText('Annual net rate for option 2 (%)')).toHaveAttribute('aria-invalid', 'true');
  });
});
