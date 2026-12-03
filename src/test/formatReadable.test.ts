import { describe, it, expect } from 'vitest';
import { cfmt, cfmtReadable, cfmtSh } from '../tools/lib/format';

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
