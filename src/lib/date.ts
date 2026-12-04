/**
 * Calendar keys, read in the viewer's own timezone.
 *
 * FinatriX stores dates as bare calendar strings — `2026-08-05`, `2026-08` —
 * because that is what they are. A transaction happened on a day; a budget
 * covers a month. Neither is an instant, and treating either as one is how a
 * date silently moves.
 *
 * The move is not hypothetical. `new Date(...).toISOString().slice(0, 10)` is
 * the obvious way to write these and it is wrong everywhere east of UTC: it
 * converts to UTC first, and local midnight in IST — FinatriX's primary market —
 * is still the previous day there. The Careers calendar shipped that form and
 * keyed every cell one day behind the number printed inside it.
 *
 * These two helpers read the local fields directly, so the key always names the
 * day the user is looking at. This file existed as thirteen separate copies of
 * the same two expressions before it was a file; a rule this easy to get subtly
 * wrong should be written down once.
 */

/** Local `YYYY-MM-DD` — the calendar day this Date falls on where the user is. */
export function ymdLocal(d: Date): string {
  return d.getFullYear() + '-'
    + String(d.getMonth() + 1).padStart(2, '0') + '-'
    + String(d.getDate()).padStart(2, '0');
}

/** Local `YYYY-MM` — the calendar month this Date falls in where the user is. */
export function ymLocal(d: Date): string {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * `2026-08-01` → `1 August 2026`, for the "last reviewed" stamp on public pages.
 *
 * Formatted from the string's own parts rather than by parsing it into a `Date`
 * and formatting that: these values are bare calendar days for the same reason
 * as everything else in this file, and `new Date('2026-08-01')` parses as UTC
 * midnight, which renders as 31 July for anyone west of Greenwich. It is also
 * deliberately not `toLocaleDateString`, so the visible date always matches the
 * `datetime` attribute and the `dateModified` in the page's JSON-LD regardless
 * of the reader's locale.
 */
export function formatReviewDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return iso;
  return `${d} ${MONTH_NAMES[m - 1]} ${y}`;
}

/** A bare YYYY-MM-DD day in the reader's own date format (e.g. "1 Dec 2026" or "Dec 1, 2026"). */
export function formatDayLocal(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// Regions whose weeks start on Sunday (CLDR); used only when Intl has no week data.
const SUNDAY_REGIONS = new Set(['US', 'CA', 'MX', 'BR', 'IN', 'JP', 'KR', 'CN', 'TW', 'HK', 'PH', 'ZA', 'IL', 'SA']);

/** First day of the week for the reader's locale, as a `Date#getDay` number (0 Sunday, 1 Monday, 6 Saturday). */
export function weekStartDay(locale?: string): 0 | 1 | 6 {
  try {
    const loc = new Intl.Locale(locale ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-GB'));
    const info = (loc as unknown as { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } });
    const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    if (first) return (first === 7 ? 0 : first === 6 ? 6 : 1) as 0 | 1 | 6;
    const region = loc.maximize().region;
    if (region && SUNDAY_REGIONS.has(region)) return 0;
    if (region && ['AE', 'EG', 'IR', 'AF'].includes(region)) return 6;
  } catch { /* fall through to Monday */ }
  return 1;
}

/** Weekday labels (Sunday-first input) rotated to start on the locale's first day. */
export function weekdaysFromStart<T>(sundayFirst: readonly T[], start = weekStartDay()): T[] {
  return [...sundayFirst.slice(start), ...sundayFirst.slice(0, start)];
}

/** Empty cells before day 1 of a month whose first day is `firstDow` (Date#getDay). */
export function leadingBlanks(firstDow: number, start = weekStartDay()): number {
  return (firstDow - start + 7) % 7;
}
