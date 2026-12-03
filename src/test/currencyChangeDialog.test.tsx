import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CurrencyProvider } from '../tools/CurrencyContext';
import { MarketProvider } from '../tools/MarketContext';
import { RegionBar } from '../tools/ui/RegionBar';
import { setAmountsHidden } from '../tools/lib/hideAmounts';

/**
 * M16: changing the display currency relabels amounts without converting them.
 * With saved amounts the change asks first, says so, shows it on one of the
 * person's own figures, and defaults to Cancel.
 */

function renderBar() {
  return render(
    <MemoryRouter><CurrencyProvider><MarketProvider><RegionBar /></MarketProvider></CurrencyProvider></MemoryRouter>,
  );
}

const currencySelect = () => screen.getByLabelText('Currency') as HTMLSelectElement;

function seedExpenses() {
  localStorage.setItem('fx_currency', 'INR');
  localStorage.setItem('fx_expenses', JSON.stringify([
    { id: 'a', amount: 900, category: 'food', date: '2026-11-02' },
    { id: 'b', amount: 2345, category: 'food', date: '2026-12-01' },
  ]));
}

describe('currency change confirmation (M16)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { cleanup(); setAmountsHidden(false); });

  it('asks first, says nothing is converted, uses the latest expense, and focuses Cancel', () => {
    seedExpenses();
    renderBar();
    fireEvent.change(currencySelect(), { target: { value: 'USD' } });

    const dialog = screen.getByRole('dialog', { name: 'Change currency to USD?' });
    expect(dialog).toHaveTextContent('Amounts are not converted');
    expect(dialog).toHaveTextContent('Your latest expense of ₹2,345 will show as $2,345.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    // Nothing changed yet.
    expect(localStorage.getItem('fx_currency')).toBe('INR');
    expect(currencySelect().value).toBe('INR');
  });

  it('Cancel and Escape leave the currency and every amount alone', () => {
    seedExpenses();
    const ledger = localStorage.getItem('fx_expenses');
    renderBar();
    fireEvent.change(currencySelect(), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.change(currencySelect(), { target: { value: 'EUR' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(localStorage.getItem('fx_currency')).toBe('INR');
    expect(localStorage.getItem('fx_expenses')).toBe(ledger);
  });

  it('confirming changes only the currency code, never a stored amount', () => {
    seedExpenses();
    const ledger = localStorage.getItem('fx_expenses');
    renderBar();
    fireEvent.change(currencySelect(), { target: { value: 'USD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change to USD' }));
    expect(localStorage.getItem('fx_currency')).toBe('USD');
    expect(currencySelect().value).toBe('USD');
    expect(localStorage.getItem('fx_expenses')).toBe(ledger);
    expect(screen.getByText('Amounts now use USD.')).toBeInTheDocument();
  });

  it('a country change that brings a new currency asks too', () => {
    seedExpenses();
    renderBar();
    fireEvent.change(screen.getByLabelText('Your country'), { target: { value: 'GB' } });
    expect(localStorage.getItem('fx_market')).toBe('GB');
    expect(screen.getByRole('dialog', { name: 'Change currency to GBP?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change to GBP' }));
    expect(screen.getByText('Country set to United Kingdom. Amounts now use GBP.')).toBeInTheDocument();
  });

  it('does not reveal a real figure while amounts are hidden', () => {
    seedExpenses();
    setAmountsHidden(true);
    renderBar();
    fireEvent.change(currencySelect(), { target: { value: 'USD' } });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('For example, ₹1,500 will show as $1,500.');
    expect(dialog).not.toHaveTextContent('2,345');
  });

  it('changes straight away when there are no saved amounts to relabel', () => {
    localStorage.setItem('fx_currency', 'INR');
    renderBar();
    fireEvent.change(currencySelect(), { target: { value: 'USD' } });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('fx_currency')).toBe('USD');
  });
});
