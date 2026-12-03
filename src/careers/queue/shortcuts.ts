/**
 * Keyboard review for the Match Queue.
 *
 * WCAG 2.1.4: single-key shortcuts must be switchable off, and must not fire
 * while the person is working in a control or field. Arrow keys on a focused
 * button or link are that control's own keys, so they are ignored too.
 */
import type { QueueVerdict } from './deck';

const KEY = 'fx_cx_queue_keys';

/** Elements (or ancestors) that own the keyboard while focused. */
const INTERACTIVE =
  'input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], ' +
  '[role="menuitem"], [role="option"], [role="slider"], [role="spinbutton"], [role="textbox"], [role="combobox"], [role="dialog"]';

export function shortcutsEnabled(): boolean {
  try { return localStorage.getItem(KEY) !== '0'; } catch { return true; }
}

export function setShortcutsEnabled(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private mode */ }
}

/** The verdict a key press stands for, or null when it must be left alone. */
export function verdictForKey(
  e: Pick<KeyboardEvent, 'key' | 'target' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  enabled: boolean,
): QueueVerdict | null {
  if (!enabled) return null;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const el = e.target as Element | null;
  if (el && typeof el.closest === 'function' && el.closest(INTERACTIVE)) return null;
  if (e.key === 'ArrowLeft') return 'declined';
  if (e.key === 'ArrowRight') return 'applied';
  if (e.key === 's' || e.key === 'S') return 'skipped';
  return null;
}
