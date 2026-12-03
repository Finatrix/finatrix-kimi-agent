import { describe, expect, it } from 'vitest';
import { evaluateFormula, isFormula, plainAmount, plainRate } from '../tools/lib/formula';
import { CURRENCIES } from '../tools/lib/format';

/**
 * M4 / m64: amounts people paste or type out of habit — grouped digits, a
 * currency mark, a typographic minus, an "x" for times — used to be refused
 * outright. They are input syntax only: the value is evaluated exactly as the
 * plain spelling would be.
 */
const value = (src: string, kind?: 'amount' | 'rate') => {
  const r = evaluateFormula(src, kind);
  if (!r.ok) throw new Error(`expected ${src} to evaluate, got: ${r.error}`);
  return r.value;
};
const error = (src: string) => {
  const r = evaluateFormula(src);
  if (r.ok) throw new Error(`expected ${src} to be refused, got ${r.value}`);
  return r.error;
};

describe('grouping commas', () => {
  it('reads Indian and Western grouping', () => {
    expect(value('1,50,000')).toBe(150000);
    expect(value('12,34,567.89')).toBe(1234567.89);
    expect(value('1,00,00,000')).toBe(10000000);
    expect(value('1,500')).toBe(1500);
    expect(value('1,234,567.5')).toBe(1234567.5);
    expect(value('1,500+2,500')).toBe(4000);
  });

  it('never turns a decimal comma or a stray comma into a bigger number', () => {
    for (const src of ['1,5', '1,50', '12,5', '1,5000', '1,500,00', ',500', '1,,000', '1,']) {
      expect(error(src), src).toBe('Use a dot for decimals, like 1.5.');
    }
    expect(plainAmount('1,5')).toBe('');
    expect(plainAmount('5,00,000')).toBe('500000');
  });
});

describe('currency marks', () => {
  it('drops the marks the app itself shows, before or after the number', () => {
    expect(value('₹1,500')).toBe(1500);
    expect(value('A$20')).toBe(20);
    expect(value('AED 1,250.50')).toBe(1250.5);
    expect(value('Rs.500')).toBe(500);
    expect(value('rs 500')).toBe(500);
    expect(value('INR 2,000')).toBe(2000);
    expect(value('20 €')).toBe(20);
    expect(value('500 Ft')).toBe(500);
    expect(value('₹500+₹200')).toBe(700);
    expect(value('-₹500')).toBe(-500);
  });

  it('accepts every symbol and code in the currency list', () => {
    for (const [code, { sym }] of Object.entries(CURRENCIES)) {
      expect(value(`${sym}1,500`), `${sym}1,500`).toBe(1500);
      expect(value(`${code} 20`), `${code} 20`).toBe(20);
    }
  });

  it('still refuses words that are not a currency', () => {
    expect(error('abc5')).toMatch(/only numbers/i);
    expect(error('5 rupees')).toMatch(/only numbers/i);
    expect(error('1e5')).toMatch(/only numbers/i);
  });
});

describe('sign variants', () => {
  it('reads the typographic minus and en dash as minus', () => {
    expect(value('500−200')).toBe(300);
    expect(value('500–200')).toBe(300);
    expect(value('−42')).toBe(-42);
  });

  it('reads x and X as times, including after a currency prefix', () => {
    expect(value('3x200')).toBe(600);
    expect(value('3 X 200')).toBe(600);
    expect(value('3x$5')).toBe(15);
    expect(value('Mex$20x2')).toBe(40);
    expect(error('max(1,2)')).toMatch(/only numbers/i);
  });

  it('marks pasted arithmetic as a formula, but not a pasted plain amount', () => {
    expect(isFormula('3x200')).toBe(true);
    expect(isFormula('500−200')).toBe(true);
    expect(isFormula('−42')).toBe(false);
    expect(isFormula('₹1,50,000')).toBe(false);
  });
});

describe('evaluation is unchanged', () => {
  it('gives the plain spelling and the pasted spelling the same value', () => {
    expect(value('₹1,00,000/3')).toBe(value('100000/3'));
    expect(value('1,000×1.5')).toBe(value('1000*1.5'));
  });

  it('keeps a rate precise, where an amount is rounded to the cent', () => {
    expect(value('1/190')).toBe(0.01);
    expect(value('1/190', 'rate')).toBeCloseTo(0.0052631579, 10);
    expect(plainRate('1/190')).toBe(String(Number((1 / 190).toPrecision(12))));
    expect(value('0.1+0.2', 'rate')).toBe(0.3);
  });
});

describe('a currency mark between two numbers (review-2)', () => {
  it('is refused, never glued into another amount', () => {
    const glued = ['2R3', '4rs5', '1.5kr2', '2₹3', '2$3', '2R 3', '2 R 3', '2A$3', 'R2R3', '2R,500', '2,R500', '2.R3', '2R.5', '2₹₹3', '5 Rs. 3', '1,500kr2'];
    for (const src of glued) {
      expect(error(src), src).toBe('That number is not valid.');
      expect(plainAmount(src), src).toBe('');
    }
  });

  it('still reads every spelling accepted before', () => {
    const cases: [string, number][] = [
      ['₹1,500', 1500], ['1,500₹', 1500], ['A$20', 20], ['20A$', 20], ['Rs.500', 500], ['500 Rs', 500],
      ['rs 500', 500], ['500rs', 500], ['kr 1.5', 1.5], ['1.5 kr', 1.5], ['1.5kr', 1.5], ['R5', 5], ['5R', 5],
      ['₹500+₹200', 700], ['500₹+200₹', 700], ['2R+3', 5], ['2R-3', -1], ['2R×3', 6], ['−₹500', -500],
      ['₹−500', -500], ['500–200', 300], ['3x$5', 15], ['Mex$20x2', 40], ['1,50,000', 150000], ['=₹1,000/4', 250],
    ];
    for (const [src, v] of cases) expect(value(src), src).toBe(v);
    // Short-scale suffixes were never part of the grammar, and still are not.
    expect(error('5k')).toMatch(/only numbers/i);
  });
});
