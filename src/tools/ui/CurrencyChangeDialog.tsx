import { useCallback, useState, type ReactNode } from 'react';
import { ToolSheet } from './ToolSheet';
import { useCurrency } from '../CurrencyContext';
import { CURRENCIES, cfmt, currencySym } from '../lib/format';
import { loadExpenses } from '../lib/expense';
import { hasFinanceData } from '../lib/settings';

/**
 * Changing the display currency relabels amounts; it never converts them.
 *
 * Someone who switches from INR to USD and sees ₹1,500 become $1,500 has every
 * reason to think the app converted it (badly). So a change made while there
 * are saved amounts goes through this confirmation first, which says plainly
 * that nothing is converted and shows it on one of their own figures. Cancel
 * is focused, so Enter or a stray tap keeps things as they were.
 *
 * Nothing here touches a stored amount: confirming only writes the currency
 * code, exactly as the select did before.
 */

const SAMPLE = 1500;

/** The most recent expense with an amount, as the example figure. */
function latestExpenseAmount(): number | null {
  let best: { date: string; amount: number } | null = null;
  for (const e of loadExpenses()) {
    if (!(e.amount > 0)) continue;
    if (!best || e.date > best.date) best = { date: e.date, amount: e.amount };
  }
  return best ? best.amount : null;
}

/** A label for `n` in `code` that ignores Hide amounts (the sample is not theirs). */
function sampleLabel(n: number, code: string): string {
  return `${currencySym(code) || `${code} `}${n.toLocaleString('en-US')}`;
}

// The sheet is private to the hook below, which is this file's only export.
// eslint-disable-next-line react-refresh/only-export-components
function CurrencyChangeSheet({ from, to, hidden, onCancel, onConfirm }: {
  from: string;
  to: string;
  hidden: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // With amounts hidden, a real figure would leak through the dialog, so the
  // example falls back to a made-up one, as it does when there is no expense.
  const own = hidden ? null : latestExpenseAmount();
  const before = own != null ? cfmt(own, from) : sampleLabel(SAMPLE, from);
  const after = own != null ? cfmt(own, to) : sampleLabel(SAMPLE, to);

  return (
    <ToolSheet
      title={`Change currency to ${to}?`}
      description="Amounts are not converted. Only the currency label changes."
      onClose={onCancel}
      initialFocus="[data-currency-cancel]"
      footer={(
        <>
          <button type="button" className="btn btn-ghost btn-sm" style={{ minHeight: 44 }} onClick={onCancel} data-currency-cancel>
            Cancel
          </button>
          <button type="button" className="btn btn-sm" style={{ minHeight: 44 }} onClick={onConfirm}>
            Change to {to}
          </button>
        </>
      )}
    >
      <p style={{ margin: '0 0 10px', fontSize: 14, lineHeight: 1.5 }}>
        {own != null ? 'Your latest expense of ' : 'For example, '}
        <b>{before}</b> will show as <b>{after}</b>.
      </p>
      <p className="note" style={{ margin: 0 }}>
        Change it only if your figures are already in {to}, or you are starting fresh. For spending abroad,
        use Travel mode in Expenses instead.
      </p>
    </ToolSheet>
  );
}

/**
 * `request(code)` changes the display currency, asking first when there are
 * saved amounts it would relabel. Render `dialog` somewhere in the tree.
 * `onChanged` runs after the currency actually changes (for a status message).
 */
export function useCurrencyChange(onChanged?: (code: string) => void): {
  request: (next: string) => void;
  dialog: ReactNode;
} {
  const { code, setCode, hidden } = useCurrency();
  const [pending, setPending] = useState<string | null>(null);

  const apply = useCallback((next: string) => {
    setCode(next);
    onChanged?.(next);
  }, [setCode, onChanged]);

  const request = useCallback((next: string) => {
    if (!CURRENCIES[next] || next === code) return;
    if (!hasFinanceData()) { apply(next); return; }
    setPending(next);
  }, [code, apply]);

  const dialog = pending ? (
    <CurrencyChangeSheet
      from={code}
      to={pending}
      hidden={hidden}
      onCancel={() => setPending(null)}
      onConfirm={() => { const next = pending; setPending(null); apply(next); }}
    />
  ) : null;

  return { request, dialog };
}
