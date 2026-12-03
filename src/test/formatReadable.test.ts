import { describe, it, expect } from 'vitest';
import { cfmt, cfmtExact, cfmtReadable, cfmtSh } from '../tools/lib/format';

describe('cfmtReadable — huge projections stay readable (m75)', () => {
  it('is exactly cfmt below one lakh crore', () => {
    for (const n of [0, 999, 123456, 98765432, 999999999999, -5e11]) {
      expect(cfmtReadable(n, 'INR')).toBe(cfmt(n, 'INR'));
      expect(cfmtReadable(n, 'USD')).toBe(cfmt(n, 'USD'));
    }
  });

  it('shows INR in lakh crore instead of a 9-digit crore count', () => {
    // The audit's case: cfmt printed "₹54762460.52 Cr".
    expect(cfmt(547624605200000, 'INR')).toBe('₹54762460.52 Cr');
    expect(cfmtReadable(547624605200000, 'INR')).toBe('₹547.62 lakh Cr');
    expect(cfmtReadable(1e12, 'INR')).toBe('₹1 lakh Cr');
    expect(cfmtReadable(-2.5e12, 'INR')).toBe('−₹2.5 lakh Cr');
  });

  it('uses compact notation for other currencies', () => {
    expect(cfmtReadable(547624605200000, 'USD')).toBe('$547.62T');
    expect(cfmtReadable(3.2e12, 'GBP')).toBe('£3.2T');
  });
});

describe('cfmtSh — a top rung for projections (m75)', () => {
  it('prints lakh crore / T instead of a nine-digit crore count', () => {
    expect(cfmtSh(547624605200000, 'INR')).toBe('₹547.6 lakh Cr');
    expect(cfmtSh(999999999999, 'INR')).toBe('₹1.0 lakh Cr');
    expect(cfmtSh(5.5e12, 'USD')).toBe('$5.5T');
    expect(cfmtSh(123456789, 'INR')).toBe('₹12.3Cr');
  });
});

describe('cfmtExact — a row keeps the paise that were typed (m55)', () => {
  it('shows paise and cents, and stays whole for a whole amount', () => {
    expect(cfmtExact(1200.5, 'INR')).toBe('₹1,200.50');
    expect(cfmtExact(-45.25, 'INR')).toBe('−₹45.25');
    expect(cfmtExact(1200, 'INR')).toBe(cfmt(1200, 'INR'));
    expect(cfmtExact(19.99, 'USD')).toBe('$19.99');
    expect(cfmtExact(3095.1, 'AUD')).toMatch(/3,095\.10$/);
  });

  it('leaves a lakh-and-up rupee amount on the lakh scale, as cfmt shows it', () => {
    expect(cfmtExact(250000.5, 'INR')).toBe(cfmt(250000.5, 'INR'));
  });
});

describe('cfmtSh — a value that is not a number (review-3)', () => {
  it('reads as 0, as cfmt does, instead of throwing', () => {
    for (const code of ['INR', 'USD', 'AED']) {
      for (const n of [NaN, undefined as unknown as number, null as unknown as number]) {
        expect(cfmtSh(n, code), `${n} ${code}`).toBe(cfmtSh(0, code));
      }
    }
    // The same text cfmt gives. (Not compared for AED: Intl puts a no-break
    // space after the code where the short form has always used a plain one.)
    expect(cfmtSh(NaN, 'INR')).toBe(cfmt(NaN, 'INR'));
    expect(cfmtSh(NaN, 'USD')).toBe(cfmt(NaN, 'USD'));
  });

  it('never throws on an infinite value', () => {
    for (const n of [Infinity, -Infinity]) {
      expect(() => cfmtSh(n, 'INR')).not.toThrow();
      expect(() => cfmtSh(n, 'USD')).not.toThrow();
    }
  });
});
