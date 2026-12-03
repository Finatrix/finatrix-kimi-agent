import { useEffect, useRef } from 'react';

/**
 * Back closes the panel, instead of changing the page behind it.
 *
 * A full-screen panel (the AI chat, search) looks like a screen of its own, so
 * people press Back — the browser button, the iPhone edge swipe, the Android
 * key — to leave it. Without a history entry of its own, Back went to the
 * previous page underneath: the panel stayed open over it, and its scroll lock
 * left that page frozen (M42).
 *
 * While the panel is open it owns one history entry, same URL, marked in
 * `history.state`. Back pops that entry and closes the panel. Closing it any
 * other way (Escape, the close button, a tap outside) takes the entry back
 * off, so the next Back still goes where people expect.
 *
 * The router never sees a new location: the entry copies the current state,
 * including React Router's own `key` and `idx`, so popping it changes nothing
 * a page listens to.
 */

const MARK = 'fxOverlay';
/** How long to wait for our own Back to land before giving up on it. */
const SETTLE_MS = 1000;

interface Open { id: number; close: () => void; pushed: boolean }

// Ids only grow, across reloads too (history.state outlives the page), so an
// entry left marked by an earlier visit always reads as older than a panel.
let lastId = 0;
const newId = () => (lastId = Math.max(lastId + 1, Date.now()));
const open: Open[] = [];
/**
 * A Back this module started (taking a closed panel's entry off) has not
 * landed yet. A panel opened meanwhile waits to add its entry: the pending
 * Back would otherwise remove the new entry instead of the old one.
 */
let backPending = false;
let settleTimer = 0;
let listening = false;

function entryId(): number {
  const state: unknown = window.history.state;
  const id = state && typeof state === 'object' ? (state as Record<string, unknown>)[MARK] : undefined;
  return typeof id === 'number' ? id : 0;
}

function push(o: Open): void {
  const state: unknown = window.history.state;
  window.history.pushState({ ...(state && typeof state === 'object' ? state : {}), [MARK]: o.id }, '');
  o.pushed = true;
}

function settle(): void {
  backPending = false;
  window.clearTimeout(settleTimer);
  for (const o of open) if (!o.pushed) push(o);
}

function onPop(): void {
  if (backPending) {
    settle();
    return;
  }
  // Every panel opened after the entry we are now on has been backed out of.
  const here = entryId();
  for (const o of [...open].reverse()) if (o.pushed && o.id > here) o.close();
}

/** True while the newest history entry is an open panel's own. A navigation from inside the panel replaces it rather than stacking on top. */
export function overlayEntryOnTop(): boolean {
  const here = entryId();
  return here > 0 && open.some((o) => o.pushed && o.id === here);
}

export function useCloseOnBack(onClose: () => void, active = true): void {
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    if (!listening) {
      window.addEventListener('popstate', onPop);
      listening = true;
    }
    const entry: Open = { id: newId(), close: () => closeRef.current(), pushed: false };
    open.push(entry);
    if (!backPending) push(entry);
    return () => {
      open.splice(open.indexOf(entry), 1);
      // Closed some other way: take our entry back off. If something else is
      // on top now (a page the panel navigated to), leave history alone.
      if (entry.pushed && entryId() === entry.id) {
        backPending = true;
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(settle, SETTLE_MS);
        window.history.back();
      }
    };
  }, [active]);
}
