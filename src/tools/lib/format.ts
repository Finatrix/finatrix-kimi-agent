/**
 * Currency + number formatting — a verbatim port of the formatters that lived
 * in public/tools-app.html (`CURRENCIES`, `fmt`, `cfmt`, `cfmtSh`).
 *
 * Hide amounts: `cfmt` and `cfmtSh` return `maskedAmount(code)` while the
 * device's switch is on (lib/hideAmounts.ts). With it off (the default) the
 * output is unchanged.
 *
 * The ONLY structural change: the original read a module-global `FXC` for the
 * active currency; these pure functions take the currency `code` as an argument
 * so they can be unit-tested and driven by React state. The arithmetic and
 * string output are byte-for-byte identical to the original for any given code.
 *
 * Nothing here is a "financial calculation" (these are display helpers), but
 * they are covered by parity tests anyway because tool output strings depend on
 * them.
 */

import { AMOUNT_MASK, amountsHidden } from './hideAmounts';

export interface CurrencyDef {
  sym: string;
}

export const CURRENCIES: Record<string, CurrencyDef> = {
  INR: { sym: '₹' }, USD: { sym: '$' }, EUR: { sym: '€' }, GBP: { sym: '£' }, JPY: { sym: '¥' },
  CNY: { sym: '¥' }, AUD: { sym: 'A$' }, CAD: { sym: 'C$' }, CHF: { sym: 'Fr' }, SGD: { sym: 'S$' },
  HKD: { sym: 'HK$' }, NZD: { sym: 'NZ$' }, AED: { sym: 'AED ' }, SAR: { sym: 'SAR ' }, QAR: { sym: 'QAR ' },
  KWD: { sym: 'KD ' }, ZAR: { sym: 'R' }, BRL: { sym: 'R$' }, MXN: { sym: 'Mex$' }, RUB: { sym: '₽' },
  KRW: { sym: '₩' }, TRY: { sym: '₺' }, IDR: { sym: 'Rp' }, MYR: { sym: 'RM' }, THB: { sym: '฿' },
  PHP: { sym: '₱' }, VND: { sym: '₫' }, PKR: { sym: 'Rs' }, BDT: { sym: '৳' }, LKR: { sym: 'Rs' },
  NPR: { sym: 'Rs' }, NGN: { sym: '₦' }, EGP: { sym: 'E£' }, ILS: { sym: '₪' }, SEK: { sym: 'kr' },
  NOK: { sym: 'kr' }, DKK: { sym: 'kr' }, PLN: { sym: 'zł' }, CZK: { sym: 'Kč' }, HUF: { sym: 'Ft' },
};

export const CURRENCY_CODES = Object.keys(CURRENCIES);
/** Number of supported currencies — surfaced dynamically on the landing hero. */
export const CURRENCY_COUNT = CURRENCY_CODES.length;

export function currencySym(code: string): string {
  return (CURRENCIES[code] || { sym: '' }).sym;
}

/**
 * A hidden amount in `code`: "₹ ••••", "AED ••••". Hide amounts
 * (lib/hideAmounts.ts) shows this in place of every formatted amount.
 */
export function maskedAmount(code = 'INR'): string {
  const sym = currencySym(code).trim() || code;
  return `${sym} ${AMOUNT_MASK}`;
}

/** INR Lakh/Crore formatter (original `fmt`). */
export function fmt(n: number): string {
  n = Math.round(Number(n) || 0);
  const neg = n < 0 ? '−' : '';
  n = Math.abs(n);
  if (n >= 1e7) return neg + '₹' + (n / 1e7).toFixed(2).replace(/\.00$/, '') + ' Cr';
  if (n >= 1e5) return neg + '₹' + (n / 1e5).toFixed(2).replace(/\.00$/, '') + ' L';
  if (n >= 1000) return neg + '₹' + n.toLocaleString('en-IN');
  return neg + '₹' + n;
}

/** Currency-aware formatter (original `cfmt`). INR uses Lakh/Crore. */
export function cfmt(n: number, code = 'INR'): string {
  if (amountsHidden()) return maskedAmount(code);
  n = Math.round(Number(n) || 0);
  if (code === 'INR') return fmt(n);
  const neg = n < 0 ? '−' : '';
  n = Math.abs(n);
  try {
    return (
      neg +
      new Intl.NumberFormat('en', { style: 'currency', currency: code, maximumFractionDigits: 0 }).format(n)
    );
  } catch {
    return neg + currencySym(code) + n.toLocaleString('en-US');
  }
}

/**
 * `cfmt` that keeps the paise or cents a person typed (m55).
 *
 * The ledger stores ₹1,200.50 exactly, and a transaction row is where someone
 * checks it against a receipt, so rounding it to ₹1,201 there reads as a wrong
 * figure. A whole amount prints exactly as `cfmt` does; so does an INR amount
 * from a lakh up, which `cfmt` already shows on the lakh/crore scale.
 */
export function cfmtExact(n: number, code = 'INR'): string {
  const v = Number(n) || 0;
  const cents = Math.round(v * 100);
  if (amountsHidden() || cents % 100 === 0) return cfmt(v, code);
  const a = Math.abs(cents) / 100;
  if (code === 'INR' && a >= 1e5) return cfmt(v, code);
  const neg = cents < 0 ? '−' : '';
  if (code === 'INR') return `${neg}₹${a.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  try {
    return neg + new Intl.NumberFormat('en', { style: 'currency', currency: code }).format(a);
  } catch {
    return neg + currencySym(code) + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}

/** One rung of a short-number scale: amounts from `min` up are shown in `div`s. */
interface ShortUnit { min: number; div: number; suffix: string; decimals: 0 | 1 }

const SHORT_INR: readonly ShortUnit[] = [
  // Above the original's top rung: a projection's "₹54762460.5Cr" (m75).
  { min: 1e12, div: 1e12, suffix: ' lakh Cr', decimals: 1 },
  { min: 1e7, div: 1e7, suffix: 'Cr', decimals: 1 },
  { min: 1e5, div: 1e5, suffix: 'L', decimals: 0 },
  { min: 1e3, div: 1e3, suffix: 'K', decimals: 0 },
  { min: 0, div: 1, suffix: '', decimals: 0 },
];
const SHORT_INTL: readonly ShortUnit[] = [
  { min: 1e12, div: 1e12, suffix: 'T', decimals: 1 },
  { min: 1e9, div: 1e9, suffix: 'B', decimals: 1 },
  { min: 1e6, div: 1e6, suffix: 'M', decimals: 1 },
  { min: 1e3, div: 1e3, suffix: 'K', decimals: 0 },
  { min: 0, div: 1, suffix: '', decimals: 0 },
];

/**
 * A non-negative amount on a short scale.
 *
 * The rung is picked from the amount, then the figure is rounded — so an
 * amount just under a boundary used to round UP into a figure the next rung
 * exists to show: 99,999 printed "₹100K" instead of "₹1L", and 999,999 printed
 * "$1000K". When the rounded figure reaches the next rung, that rung is used.
 */
function shortScale(a: number, units: readonly ShortUnit[]): string {
  const text = (u: ShortUnit) => (u.decimals ? (a / u.div).toFixed(1) : String(Math.round(a / u.div)));
  const i = units.findIndex((u) => a >= u.min);
  const unit = units[i];
  const above = units[i - 1];
  if (above && Number(text(unit)) * unit.div >= above.min) return text(above) + above.suffix;
  return text(unit) + unit.suffix;
}

/**
 * Short currency formatter (original `cfmtSh`).
 *
 * Three deliberate departures from the original, all display-only: a negative
 * reads "−₹5K" (the sign before the symbol, as `cfmt` writes it) rather than
 * "₹-5K"; an amount that rounds up to a rung boundary uses that rung (see
 * `shortScale`); and from 10^12 up there is a top rung (lakh crore, or T), so
 * a projection never prints a nine-digit crore count. Every other output is
 * unchanged.
 */
export function cfmtSh(n: number, code = 'INR'): string {
  if (amountsHidden()) return maskedAmount(code);
  // As in `cfmt`, a value that is not a number reads as 0. NaN has no rung on
  // either scale, so it used to throw here and blank the whole route.
  const v = Number(n) || 0;
  const body = shortScale(Math.abs(v), code === 'INR' ? SHORT_INR : SHORT_INTL);
  // No sign on a figure that rounds to zero: −0.4 is "₹0", not "−₹0".
  const neg = v < 0 && /[1-9]/.test(body) ? '−' : '';
  return neg + (code === 'INR' ? '₹' : currencySym(code)) + body;
}

/**
 * `cfmt`, readable at any size.
 *
 * Projections can run into figures no budget ever sees. `cfmt` prints a crore
 * count with no upper rung, so a LifeMap end balance read "₹54762460.52 Cr".
 * From one lakh crore (10^12) up, INR is shown in lakh crore and every other
 * currency in compact notation ("$547.62T"). Below that it is exactly `cfmt`.
 */
export function cfmtReadable(n: number, code = 'INR'): string {
  if (amountsHidden()) return maskedAmount(code);
  const a = Math.abs(Number(n) || 0);
  if (a < 1e12) return cfmt(n, code);
  const neg = n < 0 ? '−' : '';
  if (code === 'INR') {
    return neg + '₹' + (a / 1e12).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' lakh Cr';
  }
  try {
    return neg + new Intl.NumberFormat('en', {
      style: 'currency', currency: code, notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 2,
    }).format(a);
  } catch {
    return neg + currencySym(code) + (a / 1e12).toLocaleString('en-US', { maximumFractionDigits: 2 }) + 'T';
  }
}

/**
 * Round parts for display so the rounded parts add up to their rounded total.
 *
 * Rounding each part on its own can show a split that does not add up: an
 * income of A$4,876 at 33.3 / 33.3 / 33.4 printed A$1,624 + A$1,624 + A$1,629
 * = A$4,877 (m57). Largest remainder: floor every part, then give the units
 * still owed to the parts with the largest fractions. DISPLAY ONLY — the
 * stored and calculated values are never these.
 */
export function roundToTotal(parts: readonly number[]): number[] {
  const safe = parts.map((p) => (Number.isFinite(p) ? p : 0));
  const sign = safe.reduce((a, b) => a + b, 0) < 0 ? -1 : 1;
  const abs = safe.map((p) => p * sign);
  const floors = abs.map(Math.floor);
  let owed = Math.round(abs.reduce((a, b) => a + b, 0)) - floors.reduce((a, b) => a + b, 0);
  const byRemainder = abs.map((p, i) => ({ i, rem: p - floors[i] })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (const { i } of byRemainder) {
    if (owed <= 0) break;
    floors[i] += 1;
    owed -= 1;
  }
  return floors.map((p) => p * sign);
}

/** HTML-escape helper (original `esc`) — used where tool text is interpolated. */
export function esc(s: unknown): string {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string)
  );
}
