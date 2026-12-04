import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { isNativeApp } from '../native/platform';

/**
 * A row of keys docked on top of the on-screen keyboard.
 *
 * Two problems, one bar. Amount fields ask for the decimal keypad
 * (`inputMode="decimal"`) because that is the right keyboard for money — but
 * that keypad has no `=`, `+`, `-`, `×`, `÷` or brackets, so the formulas the
 * fields accept (`=3+2`, `120/4`) could not be typed on a phone at all. And the
 * same keypad has no return key, while the apps hide the system's accessory
 * bar, so there was no obvious way to put the keyboard away.
 *
 * Formula fields opt in with `data-fx-formula` and get the keys and Done. In
 * the apps, other number pads (which have no return key) get Done alone,
 * because nothing else offers one there. Text keyboards and text areas never
 * get the bar: they have their own return key, and there the bar only covered
 * things (the AI chat box). In a mobile browser it is formula fields only,
 * since Safari already draws its own Done.
 *
 * A tap must never move focus. iOS blurs the field when a key is touched and
 * Android hands focus to the key, either of which closed the keyboard and,
 * on iOS, the bar itself before its click arrived, so nothing was typed. So
 * every press is cancelled at `pointerdown`/`touchstart`/`mousedown`, acted on
 * at its release (`pointerup`, or `touchend` where no pointer event came),
 * the click that may echo it is ignored, a blur during the press is ignored,
 * and focus is put back on the field before anything is typed.
 *
 * Portalled to `body`: a fixed element inside a transformed ancestor is fixed
 * to that ancestor, not the viewport.
 */

/** Typed character and the label shown for it. `-`, `×`, `÷` are all accepted by the formula grammar. */
const FORMULA_KEYS: ReadonlyArray<readonly [string, string, string]> = [
  ['=', '=', 'Equals'],
  ['+', '+', 'Plus'],
  ['-', '−', 'Minus'],
  ['×', '×', 'Multiply'],
  ['÷', '÷', 'Divide'],
  ['(', '(', 'Open bracket'],
  [')', ')', 'Close bracket'],
];

const TEXT_TYPES = new Set(['text', 'search', 'email', 'password', 'number', 'tel', 'url', '']);

type Field = HTMLInputElement | HTMLTextAreaElement;

function editableField(target: EventTarget | null): Field | null {
  if (target instanceof HTMLTextAreaElement) return target.readOnly || target.disabled ? null : target;
  if (!(target instanceof HTMLInputElement)) return null;
  if (target.readOnly || target.disabled) return null;
  return TEXT_TYPES.has(target.type) ? target : null;
}

/** Keypads with no return key (numbers, phone), whose only way away in the apps is Done. */
function numberPad(el: Field): boolean {
  if (el instanceof HTMLTextAreaElement) return false;
  const mode = el.getAttribute('inputmode');
  return mode === 'numeric' || mode === 'decimal' || mode === 'tel' || el.type === 'number' || el.type === 'tel';
}

function wantsBar(el: Field, native: boolean): boolean {
  return el.hasAttribute('data-fx-formula') || (native && numberPad(el));
}

function isTouchDevice(): boolean {
  if (isNativeApp()) return true;
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Insert at the caret through the element's native value setter, then fire
 * `input`. Assigning `el.value` directly is invisible to React's controlled
 * inputs — it tracks the last value it set and ignores an event that appears
 * to change nothing.
 */
function insertAtCaret(el: Field, text: string): void {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const next = `${el.value.slice(0, start)}${text}${el.value.slice(end)}`;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, next);
  else el.value = next;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  const caret = start + text.length;
  // After React has re-rendered the controlled value, which resets the caret.
  requestAnimationFrame(() => {
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* some input types have no selection API */
    }
  });
}

/**
 * The keyboard's opening is reported in steps (and in the apps the web view is
 * resized in one jump part-way through), so a bar placed at once flickered
 * into place (m115). It stays transparent until the viewport has been still
 * for SETTLE_MS, or for OPEN_WAIT_MS when nothing moves at all.
 */
const OPEN_WAIT_MS = 320;
const SETTLE_MS = 120;

/** A click this soon after a press is that press's echo, not a second tap. */
const CLICK_ECHO_MS = 1000;

export default function KeyboardBar() {
  const [field, setField] = useState<Field | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  // True from a key's touch to its release. iOS blurs the field when a key is
  // touched; that blur must not close the bar, because the release refocuses.
  const pressing = useRef(false);
  const close = useCallback(() => setField(null), []);

  useEffect(() => {
    if (!isTouchDevice()) return;
    const native = isNativeApp();
    const inBar = (n: EventTarget | null) => n instanceof Node && !!barRef.current?.contains(n);

    const onFocusIn = (e: FocusEvent) => {
      // A key that somehow took focus hands it straight back (see Bar).
      if (inBar(e.target)) return;
      const el = editableField(e.target);
      // Focus on anything else (a category button) is handled by focusout.
      if (el) setField(wantsBar(el, native) ? el : null);
    };
    /*
     * Leaving the field for something that is not a field closes the bar — but
     * only once the tap that moved focus has finished. Closing gives the sheet
     * back the bar's room (--fx-kbbar-space), which moves everything in it, and
     * a press that blurred the field at `mousedown` then released over a
     * different spot: the first tap on a category after typing an amount was
     * lost. So the close waits for the pointer to lift, and for that press's
     * click, which is dispatched in the same task as the release.
     */
    let pointerDown = false;
    let closePending = false;
    let closeTimer = 0;
    const closeUnlessField = () => {
      const el = editableField(document.activeElement);
      if (!el || !wantsBar(el, native)) setField(null);
    };
    const scheduleClose = () => {
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(closeUnlessField, 0);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (pressing.current || inBar(e.relatedTarget)) return;
      if (editableField(e.relatedTarget)) return;
      if (pointerDown) closePending = true;
      else scheduleClose();
    };
    const onPointerDown = () => { pointerDown = true; };
    const onPointerUp = () => {
      pointerDown = false;
      if (!closePending) return;
      closePending = false;
      scheduleClose();
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerUp, true);
    return () => {
      window.clearTimeout(closeTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('pointercancel', onPointerUp, true);
    };
  }, []);

  if (!field) return null;
  return createPortal(
    <Bar field={field} formula={field.hasAttribute('data-fx-formula')} barRef={barRef} pressing={pressing} onClose={close} />,
    document.body,
  );
}

function Bar({ field, formula, barRef, pressing, onClose }: {
  field: Field;
  formula: boolean;
  barRef: RefObject<HTMLDivElement | null>;
  pressing: RefObject<boolean>;
  onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [settled, setSettled] = useState(false);

  // Sit on top of the keyboard. Where the keyboard shrinks the layout viewport
  // (the apps) this resolves to 0; where it only shrinks the visual viewport
  // (mobile Safari) it is the keyboard's height.
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    root.classList.add('fx-kbbar-open');
    let shown = false;
    const measure = () => {
      setOffset(vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0);
    };
    const reveal = () => {
      measure();
      shown = true;
      setSettled(true);
    };
    let timer = window.setTimeout(reveal, OPEN_WAIT_MS);
    const onViewport = () => {
      if (shown) { measure(); return; }
      window.clearTimeout(timer);
      timer = window.setTimeout(reveal, SETTLE_MS);
    };
    vv?.addEventListener('resize', onViewport);
    vv?.addEventListener('scroll', onViewport);
    return () => {
      window.clearTimeout(timer);
      root.classList.remove('fx-kbbar-open');
      root.style.removeProperty('--fx-kbbar-space');
      vv?.removeEventListener('resize', onViewport);
      vv?.removeEventListener('scroll', onViewport);
    };
  }, []);

  // Make room: sheets end above the bar (index.css, --fx-kbbar-space), so the
  // field and the sheet's Save or "Mark as paid" are never underneath it.
  useEffect(() => {
    if (!settled) return;
    const height = barRef.current?.offsetHeight ?? 0;
    document.documentElement.style.setProperty('--fx-kbbar-space', `${offset + height}px`);
  }, [settled, offset, barRef]);

  // Once the bar is up, or a new field is focused under it, bring the field
  // clear of it. Instant, per the scroll contract.
  useEffect(() => {
    if (settled) field.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
  }, [settled, field]);

  // A field unmounted while focused (a sheet closing) fires no focusout. Watch
  // only its own ancestors: it leaves the page exactly when one of them loses
  // a child, so nothing else in the document needs observing.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (!field.isConnected) onClose();
    });
    for (let n: Node | null = field.parentNode; n; n = n.parentNode) observer.observe(n, { childList: true });
    return () => observer.disconnect();
  }, [field, onClose]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    let key: HTMLButtonElement | null = null;
    let actedAt = -Infinity;

    const keyOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLButtonElement>('button[data-key]') : null);
    const refocus = () => {
      if (!field.isConnected || document.activeElement === field) return;
      // Synchronously, so the field's own focus handling (MoneyField's draft)
      // has rendered before a key is typed into it.
      flushSync(() => field.focus({ preventScroll: true }));
    };
    const act = (btn: HTMLButtonElement) => {
      const k = btn.dataset.key;
      if (k === 'done') {
        field.blur();
        onClose();
      } else if (k) {
        refocus();
        insertAtCaret(field, k);
      }
    };
    const begin = (e: Event) => {
      e.preventDefault();
      // The touchstart that follows a pointerdown is the same press. A new
      // pointerdown always starts afresh: a mouse released off the bar sends
      // no pointerup here, and must not leave an old press (and key) behind.
      if (pressing.current && e.type !== 'pointerdown') return;
      pressing.current = true;
      key?.classList.remove('is-pressed');
      key = keyOf(e.target);
      key?.classList.add('is-pressed');
    };
    const finish = (run: boolean) => (e: Event) => {
      // On touchend this also cancels the mouse events and click that follow.
      e.preventDefault();
      if (!pressing.current) return;
      pressing.current = false;
      const pressed = key;
      key?.classList.remove('is-pressed');
      key = null;
      if (run && pressed) {
        actedAt = e.timeStamp;
        act(pressed);
      } else {
        refocus();
      }
    };
    const release = finish(true);
    const cancel = finish(false);
    const keepFocus = (e: Event) => e.preventDefault();
    // VoiceOver and TalkBack activate a key with a click and no touch.
    const onClick = (e: MouseEvent) => {
      if (pressing.current || e.timeStamp - actedAt < CLICK_ECHO_MS) return;
      const btn = keyOf(e.target);
      if (btn) act(btn);
    };
    // Keys never keep focus: it goes straight back to the field.
    const onFocusIn = () => refocus();

    const passive = { passive: false } as const;
    bar.addEventListener('pointerdown', begin);
    bar.addEventListener('touchstart', begin, passive);
    bar.addEventListener('mousedown', keepFocus);
    bar.addEventListener('pointerup', release);
    bar.addEventListener('touchend', release, passive);
    bar.addEventListener('pointercancel', cancel);
    bar.addEventListener('touchcancel', cancel);
    bar.addEventListener('click', onClick);
    bar.addEventListener('focusin', onFocusIn);
    return () => {
      pressing.current = false;
      bar.removeEventListener('pointerdown', begin);
      bar.removeEventListener('touchstart', begin);
      bar.removeEventListener('mousedown', keepFocus);
      bar.removeEventListener('pointerup', release);
      bar.removeEventListener('touchend', release);
      bar.removeEventListener('pointercancel', cancel);
      bar.removeEventListener('touchcancel', cancel);
      bar.removeEventListener('click', onClick);
      bar.removeEventListener('focusin', onFocusIn);
    };
  }, [field, barRef, pressing, onClose]);

  return (
    <div
      ref={barRef}
      className={`fx-tools fx-scope fx-kbbar${settled ? '' : ' is-settling'}`}
      role="toolbar"
      aria-label={formula ? 'Formula keys' : 'Keyboard'}
      style={{ bottom: offset }}
    >
      {formula && (
        <div className="fx-kbbar-keys">
          {FORMULA_KEYS.map(([char, label, name]) => (
            <button key={char} type="button" className="fx-kbbar-key" aria-label={name} tabIndex={-1} data-key={char}>
              {label}
            </button>
          ))}
        </div>
      )}
      <button type="button" className="fx-kbbar-done" tabIndex={-1} data-key="done">
        Done
      </button>
    </div>
  );
}
