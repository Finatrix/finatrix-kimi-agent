import { useId, useRef, type KeyboardEvent } from 'react';
import { setBudgetLinked, useBudgetLinked } from '../lib/budgetLink';

/**
 * The Expense Tracker's two ways of working: measured against the budget, or
 * just recorded. Two choices where exactly one holds, so it is a radio group
 * (APG): one tab stop, arrow keys move and select, and the state is announced
 * by the radios themselves. The line under it says what the mode does and is
 * a polite live region, so a change is also announced in words: the page
 * below rearranges itself, and a screen reader would not otherwise know why.
 * (Not `role="status"`: the page's undo toast is the status message.)
 */
const OPTIONS = [
  { linked: true, label: 'Linked to budget' },
  { linked: false, label: 'Track expenses only' },
] as const;

export function BudgetLinkSwitch() {
  const linked = useBudgetLinked();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const labelId = useId();
  const noteId = useId();

  const choose = (next: boolean) => {
    if (next === linked) return;
    setBudgetLinked(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    if (!forward && !back) return;
    e.preventDefault();
    // Two options, so either direction lands on the other one.
    const target = OPTIONS.findIndex((o) => o.linked !== linked);
    choose(OPTIONS[target].linked);
    refs.current[target]?.focus();
  };

  return (
    <div className="fx-blink" data-tour="expenses-budget-link">
      <style>{STYLES}</style>
      <span id={labelId} className="fx-blink-l">Expense Tracker</span>
      <div
        className="fx-seg"
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={noteId}
        onKeyDown={onKeyDown}
      >
        {OPTIONS.map((o, i) => {
          const on = o.linked === linked;
          return (
            <button
              key={o.label}
              ref={(el) => { refs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={on ? 'on' : ''}
              onClick={() => choose(o.linked)}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <p id={noteId} className="note fx-blink-note" aria-live="polite">
        {linked
          ? 'Spending is measured against your plan in Budget Builder.'
          : 'Budget figures are hidden. Totals, categories and trends stay.'}
      </p>
    </div>
  );
}

/* The row has to fit 320px: each option takes half and its label may wrap,
   rather than the pair pushing the page sideways. */
const STYLES = `
.fx-tools .fx-blink{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin:0 0 14px;}
.fx-tools .fx-blink-l{font-size:12px;font-weight:700;color:var(--ink2);letter-spacing:.01em;}
.fx-tools .fx-blink .fx-seg{display:flex;flex:1 1 280px;max-width:420px;min-width:0;}
.fx-tools .fx-blink .fx-seg button{flex:1 1 0;min-width:0;white-space:normal;text-align:center;line-height:1.2;padding:6px 10px;}
.fx-tools .fx-blink-note{flex:1 0 100%;margin:0;font-size:12px;}
`;

export default BudgetLinkSwitch;
