import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDockSlot } from './dockSlots';

/**
 * The Expense Tracker's floating "+": adding a spend is always one tap away.
 *
 * WHY FLOATING
 * ------------
 * The "Add an expense" card sits partway down the Overview tab, and the other
 * three tabs have no add control at all. Someone reading their transaction
 * list or their analytics who remembers a spend had to scroll back up, or
 * switch tabs, to log it — on a phone, a long way. The button stays in the
 * corner of the screen instead.
 *
 * NO LOGIC OF ITS OWN
 * -------------------
 * It calls the page's own `openAdd`, which opens the same `TransactionModal`
 * the in-page button and the list's Add button open: one form, one save path,
 * one set of validation rules. This component only decides where the control
 * sits and when it stands down.
 *
 * PLACEMENT
 * ---------
 * Stacked directly above the FinatriX AI launcher in the bottom-right corner,
 * clear of the Wallet dock on the left and of the undo toast in the centre.
 * Both docks sit at `--z-fab`, below `--z-modal`, so an open dialog always
 * covers them, and the dialog's `inert` takes them out of reach. It stands
 * down with the other docks while the navigation drawer or the on-screen
 * keyboard is open (tools.css, index.css). The body class set here lets the
 * page reserve room at its foot, so the last row of content can always be
 * scrolled clear of the stack rather than sitting under it.
 *
 * PORTALED
 * --------
 * A `position: fixed` element inside a transform-animated ancestor is fixed to
 * that ancestor, not the viewport — the Wallet dock was once pinned 5,000px
 * down a phone page that way. So it renders into `document.body`, re-applying
 * `fx-tools fx-scope` for the colour tokens.
 */
export function AddExpenseFab({ onAdd }: { onAdd: () => void }) {
  const slot = useDockSlot('add');
  const away = useAwayWhileReading(!slot);
  // The extra foot-of-page padding is only for the un-docked fallback, where
  // this button stacks above the assistant.
  useEffect(() => {
    if (slot) return;
    document.body.classList.add('fx-has-add-fab');
    return () => document.body.classList.remove('fx-has-add-fab');
  }, [slot]);

  return createPortal(
    <div className={`fx-tools fx-scope fx-add-dock${slot ? ' is-docked' : ''}${away ? ' is-away' : ''}`}>
      <button
        type="button"
        className="fx-add-fab"
        // Safari and WKWebView do not focus a button that is clicked or
        // tapped, so the sheet would record <body> as its opener and drop
        // focus there on close. Focusing first gives VoiceOver users their
        // place back. Pointer-initiated, so no focus ring is drawn.
        onClick={(e) => { e.currentTarget.focus(); onAdd(); }}
        aria-label="Add expense"
        aria-haspopup="dialog"
        title="Add expense"
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
    </div>,
    slot ?? document.body,
  );
}

/**
 * True while the page is being scrolled down (m62).
 *
 * The + floats over the right-hand edge, which is where every amount on the
 * page ends, so reading down the list put it over the figures. It steps aside
 * while the reader moves down and comes back on any scroll up, at the foot of
 * the page (where room is reserved for it), and whenever it has keyboard focus
 * (tools.css).
 */
function useAwayWhileReading(enabled: boolean): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      const atFoot = window.innerHeight + y >= document.documentElement.scrollHeight - 8;
      if (atFoot || y < 80) setAway(false);
      else if (y > lastY + 6) setAway(true);
      else if (y < lastY - 6) setAway(false);
      else return;
      lastY = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); setAway(false); };
  }, [enabled]);
  return away;
}
