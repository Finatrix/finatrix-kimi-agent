import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useExitMotion } from '../hooks/useExitMotion';

/** A portalled sheet shaped like the real ones: an overlay (the dim) holding the card. */
function Sheet() {
  const cardRef = useRef<HTMLDivElement>(null);
  useExitMotion(cardRef, '.ov');
  return createPortal(
    <div className="fx-tools fx-scope">
      <div className="ov" style={{ background: 'rgba(0, 0, 0, 0.55)' }}>
        <div ref={cardRef} className="card" role="dialog" aria-modal="true" aria-labelledby="t" id="card">
          <h2 id="t">Add a transaction</h2>
          <input id="amt" name="amount" aria-label="Amount" />
        </div>
      </div>
    </div>,
    document.body,
  );
}

type Animate = (keyframes: Keyframe[], options: KeyframeAnimationOptions) => Animation;
let finish: () => void;
let animate: ReturnType<typeof vi.fn<Animate>>;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  animate = vi.fn<Animate>(() => ({ finished, cancel() {} }) as unknown as Animation);
  (Element.prototype as unknown as { animate: Animate }).animate = animate;
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
});

afterEach(() => {
  delete (Element.prototype as unknown as { animate?: Animate }).animate;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('useExitMotion (polish)', () => {
  it('leaves an inert, unlabelled picture of the sheet that goes when the motion ends', async () => {
    const { unmount } = render(<Sheet />);
    (document.getElementById('amt') as HTMLInputElement).value = '250';
    unmount();
    await flush();

    const ghost = document.querySelector<HTMLElement>('.fx-exit-ghost');
    expect(ghost).not.toBeNull();
    expect(ghost!.getAttribute('aria-hidden')).toBe('true');
    expect(ghost!.hasAttribute('inert')).toBe(true);
    // Nothing a script, a test or a screen reader could take for the real sheet.
    expect(ghost!.querySelectorAll('[id], [role], [aria-modal], [aria-labelledby], [name]')).toHaveLength(0);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    // What the person had typed is still on it as it leaves.
    expect(ghost!.querySelector('input')!.value).toBe('250');

    finish();
    await flush();
    expect(document.querySelector('.fx-exit-ghost')).toBeNull();
  });

  it('slides a phone sheet off the bottom while its dim fades on a layer of its own', async () => {
    const { unmount } = render(<Sheet />);
    const card = document.getElementById('card')!;
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      top: 100, left: 0, width: window.innerWidth, height: 500, bottom: 600, right: window.innerWidth, x: 0, y: 100, toJSON() {},
    } as DOMRect);
    unmount();
    await flush();

    expect(animate).toHaveBeenCalledTimes(2);
    const [cardFrames, cardTiming] = animate.mock.calls[0];
    expect(cardFrames).toEqual([{ translate: '0 0' }, { translate: `0 ${window.innerHeight - 100}px` }]);
    expect(cardTiming.duration).toBeLessThanOrEqual(260);
    const ghostCard = animate.mock.contexts[0] as HTMLElement;
    expect(ghostCard.classList.contains('card')).toBe(true);
    expect(ghostCard.style.position).toBe('fixed');
    expect(ghostCard.style.top).toBe('100px');

    // The dim moved onto a layer, so the card is not faded with it.
    const layer = animate.mock.contexts[1] as HTMLElement;
    expect(layer.parentElement!.classList.contains('ov')).toBe(true);
    expect(layer.contains(ghostCard)).toBe(false);
    expect(layer.style.background).toBe('rgba(0, 0, 0, 0.55)');
    expect(layer.parentElement!.style.background).toBe('transparent');
    expect(animate.mock.calls[1][0]).toEqual([{ opacity: 1 }, { opacity: 0 }]);
  });

  it('does nothing under reduced motion', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const { unmount } = render(<Sheet />);
    unmount();
    await flush();
    expect(document.querySelector('.fx-exit-ghost')).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it('does nothing where the Web Animations API is missing', async () => {
    delete (Element.prototype as unknown as { animate?: Animate }).animate;
    const { unmount } = render(<Sheet />);
    unmount();
    await flush();
    expect(document.querySelector('.fx-exit-ghost')).toBeNull();
  });
});
