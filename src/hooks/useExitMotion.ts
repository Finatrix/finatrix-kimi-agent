import { useLayoutEffect, type RefObject } from 'react';

/**
 * A sheet or panel leaves the screen the way it arrived, instead of vanishing.
 *
 * Every sheet here animates in and then disappeared in a single frame on
 * Close, Save, Escape or Back — the one moment an iPhone always animates
 * (Apple HIG, sheets.md: a sheet slides away when dismissed). Delaying the
 * unmount would change when `onClose` runs for every caller, test and focus
 * rule, so the component still unmounts on time and a picture of it leaves
 * instead: an inert, unlabelled copy that slides down (a phone's bottom sheet)
 * or fades and settles (a centred dialog) while its backdrop fades out.
 *
 * The copy never takes a tap or focus (`inert`, `pointer-events: none`) and is
 * hidden from assistive technology, so the page is usable the moment the sheet
 * closes. Only `translate`, `scale` and `opacity` move. Skipped under reduced
 * motion, in a background tab and wherever the Web Animations API is missing.
 */

const SHEET_MS = 240;
const DIALOG_MS = 160;
/** Fast at first, settling at the end: the curve of an iOS sheet. */
const SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const DIALOG_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';
/** What would let a script, a test or a screen reader take the copy for the real sheet. */
const STRIP = ['id', 'role', 'aria-modal', 'aria-labelledby', 'aria-describedby', 'data-tour', 'name', 'for'];

/**
 * Play the exit when the component owning `cardRef` unmounts.
 *
 * `scrim` selects the dimmed backdrop inside the same portal: the overlay that
 * holds the card, or a sibling of it.
 */
export function useExitMotion(cardRef: RefObject<HTMLElement | null>, scrim: string): void {
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return undefined;
    // A layout-effect cleanup runs before React takes the nodes out, so the
    // sheet can still be measured where it stands.
    return () => leave(card, scrim);
  }, [cardRef, scrim]);
}

/** Exported for tests. */
export function leave(card: HTMLElement, scrimSelector: string): void {
  if (typeof card.animate !== 'function' || document.visibilityState === 'hidden') return;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  // The portal root: the card's ancestor that sits directly in <body>.
  let root: HTMLElement = card;
  while (root.parentElement && root.parentElement !== document.body) root = root.parentElement;
  if (root.parentElement !== document.body) return;
  const scrim = root.matches(scrimSelector) ? root : root.querySelector<HTMLElement>(scrimSelector);

  // Everything that needs layout is read now: once detached, an element has
  // no box, no scroll position and no computed style.
  const box = card.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const nodes = [root, ...root.querySelectorAll<HTMLElement>('*')];
  const cardAt = nodes.indexOf(card);
  const scrimAt = scrim ? nodes.indexOf(scrim) : -1;
  const scrolled: Array<[number, number, number]> = [];
  nodes.forEach((el, i) => {
    if (el.scrollTop || el.scrollLeft) scrolled.push([i, el.scrollTop, el.scrollLeft]);
  });
  const scrimStyle = scrim ? getComputedStyle(scrim) : null;
  const scrimPaint = scrimStyle && {
    background: scrimStyle.backgroundColor,
    blur: scrimStyle.backdropFilter || scrimStyle.getPropertyValue('-webkit-backdrop-filter') || 'none',
  };

  queueMicrotask(() => {
    // Still in the document: it was not really removed (a Strict Mode replay).
    if (root.isConnected) return;
    const ghost = root.cloneNode(true) as HTMLElement;
    const copies = [ghost, ...ghost.querySelectorAll<HTMLElement>('*')];
    for (const el of copies) for (const name of STRIP) el.removeAttribute(name);
    copyLiveState(root, ghost);
    ghost.classList.add('fx-exit-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('inert', '');

    // Pinned where it stood, so nothing the page does next (the keyboard
    // closing, its bar's class going) can move it mid-exit.
    const ghostCard = copies[cardAt];
    Object.assign(ghostCard.style, {
      position: 'fixed', top: `${box.top}px`, left: `${box.left}px`, right: 'auto', bottom: 'auto',
      width: `${box.width}px`, height: `${box.height}px`, maxWidth: 'none', maxHeight: 'none',
      margin: '0', transform: 'none', translate: 'none',
    });

    // The dim fades on a layer of its own when the card sits inside it, so the
    // card itself stays solid as it slides.
    let fade: HTMLElement | null = scrimAt >= 0 ? copies[scrimAt] : null;
    if (fade && scrimPaint && fade.contains(ghostCard)) {
      const layer = document.createElement('div');
      layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
      layer.style.background = scrimPaint.background;
      layer.style.setProperty('backdrop-filter', scrimPaint.blur);
      layer.style.setProperty('-webkit-backdrop-filter', scrimPaint.blur);
      fade.style.background = 'transparent';
      fade.style.setProperty('backdrop-filter', 'none');
      fade.style.setProperty('-webkit-backdrop-filter', 'none');
      fade.prepend(layer);
      fade = layer;
    }

    document.body.appendChild(ghost);
    for (const [i, top, left] of scrolled) {
      copies[i].scrollTop = top;
      copies[i].scrollLeft = left;
    }

    // A full-width card is a phone's bottom sheet: it slides off the bottom.
    // Anything else is a dialog: it fades and settles a few pixels.
    const sheet = box.width >= vw - 2 && box.left <= 1;
    const ms = sheet ? SHEET_MS : DIALOG_MS;
    const easing = sheet ? SHEET_EASE : DIALOG_EASE;
    const travel = Math.max(0, vh - box.top);
    const animations: Animation[] = [
      ghostCard.animate(
        sheet
          ? [{ translate: '0 0' }, { translate: `0 ${travel}px` }]
          : [{ translate: '0 0', scale: '1', opacity: 1 }, { translate: '0 8px', scale: '0.97', opacity: 0 }],
        { duration: ms, easing, fill: 'forwards' },
      ),
    ];
    if (fade) animations.push(fade.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing, fill: 'forwards' }));

    let gone = false;
    const remove = () => {
      if (gone) return;
      gone = true;
      ghost.remove();
    };
    Promise.all(animations.map((a) => a.finished)).then(remove, remove);
    // Belt and braces: a paused or throttled animation must never leave the
    // copy on screen.
    window.setTimeout(remove, ms + 200);
  });
}

/** What `cloneNode` leaves behind: typed values, ticked boxes and canvas pixels. */
function copyLiveState(from: HTMLElement, to: HTMLElement): void {
  const fields = 'input, textarea, select';
  const src = from.querySelectorAll<HTMLInputElement>(fields);
  const dst = to.querySelectorAll<HTMLInputElement>(fields);
  src.forEach((field, i) => {
    const copy = dst[i];
    if (!copy) return;
    if (field.type === 'checkbox' || field.type === 'radio') copy.checked = field.checked;
    else if (field.type !== 'file') copy.value = field.value;
  });
  const canvases = from.querySelectorAll('canvas');
  const copies = to.querySelectorAll('canvas');
  canvases.forEach((canvas, i) => {
    try {
      copies[i]?.getContext('2d')?.drawImage(canvas, 0, 0);
    } catch {
      /* An empty canvas for a quarter of a second is fine. */
    }
  });
}
