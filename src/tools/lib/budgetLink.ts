/**
 * Budget link: whether the Expense Tracker measures spending against the
 * Budget Builder plan ("Linked to budget", the default) or just records it
 * ("Track expenses only").
 *
 * It changes only what is SHOWN. Every total, category figure and forecast is
 * computed exactly as before; in track-only mode the screens that print a
 * budget, what is left of it, the share used, the month score or a
 * free-to-spend figure leave those out, and the AI snapshot is handed none of
 * them (ai/trackOnly.ts). Budget Builder itself stays in Tools, untouched.
 *
 * Synced, unlike Hide amounts: it describes how someone runs their money, not
 * the screen they are looking at, so a phone and a laptop should agree. The
 * value carries the time it was chosen: when a device syncs a new choice and
 * finds another in the cloud, the later of the two wins (`mergeBudgetLink`,
 * lib/syncMerge.ts).
 */
import { useSyncExternalStore } from 'react';
import { onLocalWrite, store } from './storage';
import { BUDGET_LINK_KEY, parseBudgetLink } from './syncMerge';

export { BUDGET_LINK_KEY };

export type BudgetLinkMode = 'linked' | 'track';

/**
 * True unless the user chose "Track expenses only". Read from storage every
 * time, never cached: plain functions (Home, notifications, the AI snapshot)
 * call it with no subscriber mounted, and a cache nothing refreshed would keep
 * answering for the choice made before a sync landed another one. The value
 * is a few bytes, so the read costs nothing.
 */
export function budgetLinked(): boolean {
  return parseBudgetLink(store.raw(BUDGET_LINK_KEY))?.mode !== 'track';
}

/** Record the choice, stamped so the later of two devices' choices wins a sync. */
export function setBudgetLinked(linked: boolean, now = new Date()): void {
  // The store announces the write, which is what reaches every subscriber.
  store.set(BUDGET_LINK_KEY, JSON.stringify({ mode: linked ? 'linked' : 'track', at: now.toISOString() }));
}

const listeners = new Set<() => void>();
let wired = false;

function emit() {
  for (const l of listeners) l();
}

/**
 * Subscribe to the setting. Picks up a change from another tab (`storage`),
 * and any write through the store in this one — including cloud sync landing
 * another device's choice.
 */
export function subscribeBudgetLinked(listener: () => void): () => void {
  if (!wired && typeof window !== 'undefined') {
    wired = true;
    // useSyncExternalStore re-reads and only re-renders when the answer changed.
    window.addEventListener('storage', (e) => { if (e.key === BUDGET_LINK_KEY || e.key === null) emit(); });
    onLocalWrite((key) => { if (key === BUDGET_LINK_KEY) emit(); });
  }
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The setting as React state. */
export function useBudgetLinked(): boolean {
  return useSyncExternalStore(subscribeBudgetLinked, budgetLinked, () => true);
}
