import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import KeyboardBar from '../components/KeyboardBar';
import { MoneyField } from '../tools/ui/MoneyField';

/**
 * M7: the key bar's operators never worked on a phone. Its old test fired
 * only focusIn + click, which no phone ever sends, so it passed while the
 * owner's iPhone showed the bar vanish and nothing typed. These tests replay
 * the event order each phone really sends.
 */

let native = false;
vi.mock('../native/platform', async (orig) => ({
  ...(await orig<typeof import('../native/platform')>()),
  isNativeApp: () => native,
}));

function Harness() {
  const [value, setValue] = useState(0);
  return (
    <>
      <KeyboardBar />
      <MoneyField id="amt" sym="₹" ariaLabel="Amount" value={value} onCommit={setValue} />
      <output data-testid="committed">{value}</output>
      <label htmlFor="ask">Ask</label>
      <textarea id="ask" />
      <label htmlFor="note">Note</label>
      <input id="note" type="text" />
      <label htmlFor="years">Years</label>
      <input id="years" type="text" inputMode="numeric" />
    </>
  );
}

beforeEach(() => {
  native = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('coarse'), media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    onchange: null, dispatchEvent: () => false,
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

/** Focus the amount, type 12 with the caret at the end, and return the parts. */
function typeTwelve() {
  render(<Harness />);
  const field = screen.getByLabelText('Amount') as HTMLInputElement;
  act(() => field.focus());
  fireEvent.change(field, { target: { value: '12' } });
  field.setSelectionRange(2, 2);
  return { field, plus: screen.getByRole('button', { name: 'Plus' }) };
}

function finishWithThree(field: HTMLInputElement) {
  fireEvent.change(field, { target: { value: `${field.value}3` } });
  expect(screen.getByTestId('committed')).toHaveTextContent('15');
}

describe('a tap on a key, in the order phones really send it', () => {
  it('iPhone: the field blurs at the touch, yet the operator lands once and the bar stays', () => {
    const { field, plus } = typeTwelve();
    expect(fireEvent.pointerDown(plus, { pointerType: 'touch' })).toBe(false);
    expect(fireEvent.touchStart(plus)).toBe(false);
    act(() => field.blur()); // focusout with relatedTarget null: this used to unmount the bar
    expect(screen.getByRole('toolbar', { name: 'Formula keys' })).toBeInTheDocument();
    expect(fireEvent.touchEnd(plus)).toBe(false);
    expect(fireEvent.mouseDown(plus)).toBe(false);
    fireEvent.click(plus); // the click WebKit may still send is an echo, not a second tap

    expect(field).toHaveValue('12+');
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('toolbar', { name: 'Formula keys' })).toBeInTheDocument();
    finishWithThree(field);
  });

  it('Android: the key is handed focus after the tap, and gives it straight back', () => {
    const { field, plus } = typeTwelve();
    fireEvent.pointerDown(plus, { pointerType: 'touch' });
    fireEvent.touchStart(plus);
    fireEvent.pointerUp(plus, { pointerType: 'touch' });
    expect(fireEvent.touchEnd(plus)).toBe(false);
    fireEvent.mouseDown(plus);
    act(() => plus.focus()); // Chrome gives the button focus and the soft keyboard hides
    fireEvent.mouseUp(plus);
    fireEvent.click(plus);

    expect(field).toHaveValue('12+');
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('toolbar', { name: 'Formula keys' })).toBeInTheDocument();
    finishWithThree(field);
  });

  it('a mouse on a touch screen: one press, one operator', () => {
    const { field, plus } = typeTwelve();
    fireEvent.pointerDown(plus, { pointerType: 'mouse' });
    expect(fireEvent.mouseDown(plus)).toBe(false);
    fireEvent.pointerUp(plus, { pointerType: 'mouse' });
    fireEvent.mouseUp(plus);
    fireEvent.click(plus);
    expect(field).toHaveValue('12+');
    expect(document.activeElement).toBe(field);
  });

  it('a mouse released off the bar leaves no stale press behind', () => {
    const { field, plus } = typeTwelve();
    fireEvent.pointerDown(plus, { pointerType: 'mouse' });
    // Released elsewhere: no pointerup reaches the bar. The next press is new.
    const minus = screen.getByRole('button', { name: 'Minus' });
    fireEvent.pointerDown(minus, { pointerType: 'mouse' });
    fireEvent.pointerUp(minus, { pointerType: 'mouse' });
    fireEvent.click(minus);
    expect(field).toHaveValue('12-');
    expect(plus).not.toHaveClass('is-pressed');
  });

  it('VoiceOver or TalkBack: a click with no touch still types', () => {
    const { field } = typeTwelve();
    fireEvent.click(screen.getByRole('button', { name: 'Minus' }));
    expect(field).toHaveValue('12-');
  });

  it('a cancelled touch types nothing and leaves the field focused', () => {
    const { field, plus } = typeTwelve();
    fireEvent.pointerDown(plus, { pointerType: 'touch' });
    fireEvent.touchStart(plus);
    act(() => field.blur());
    fireEvent.touchCancel(plus);
    expect(field).toHaveValue('12');
    expect(document.activeElement).toBe(field);
  });

  it('Done, tapped, puts the keyboard away and the bar with it', () => {
    const { field } = typeTwelve();
    const done = screen.getByRole('button', { name: 'Done' });
    fireEvent.pointerDown(done, { pointerType: 'touch' });
    fireEvent.touchStart(done);
    fireEvent.pointerUp(done, { pointerType: 'touch' });
    fireEvent.touchEnd(done);
    expect(document.activeElement).not.toBe(field);
    expect(screen.queryByRole('toolbar')).toBeNull();
  });
});

describe('where the bar appears', () => {
  it('never over the AI chat box or a text field, in the apps either (M28)', () => {
    native = true;
    render(<Harness />);
    for (const name of ['Ask', 'Note']) {
      fireEvent.focusIn(screen.getByLabelText(name));
      expect(screen.queryByRole('toolbar'), name).toBeNull();
    }
  });

  it('in the apps, gives a number pad with no return key a Done alone', () => {
    native = true;
    render(<Harness />);
    fireEvent.focusIn(screen.getByLabelText('Years'));
    expect(screen.getByRole('toolbar', { name: 'Keyboard' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Plus' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('waits, transparent, until the keyboard has finished opening (m115)', () => {
    vi.useFakeTimers();
    render(<Harness />);
    fireEvent.focusIn(screen.getByLabelText('Amount'));
    const bar = screen.getByRole('toolbar');
    expect(bar).toHaveClass('is-settling');
    act(() => { vi.advanceTimersByTime(400); });
    expect(bar).not.toHaveClass('is-settling');
    // Sheets read this to end above the bar (M19, m61).
    expect(document.documentElement.style.getPropertyValue('--fx-kbbar-space')).toMatch(/px$/);
  });
});

describe('watching for the field to leave the page', () => {
  it('observes the field’s own ancestors, never the whole body subtree', () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    render(<Harness />);
    const field = screen.getByLabelText('Amount');
    fireEvent.focusIn(field);
    expect(observe).toHaveBeenCalled();
    for (const [, options] of observe.mock.calls) expect(options).toEqual({ childList: true });
    observe.mockRestore();
  });

  it('still closes the bar when a sheet closes under a focused field', async () => {
    const Sheet = ({ open }: { open: boolean }) => (
      <>
        <KeyboardBar />
        {open && <div><div><MoneyField id="s" sym="₹" ariaLabel="In sheet" value={0} onCommit={() => {}} /></div></div>}
      </>
    );
    const { rerender } = render(<Sheet open />);
    fireEvent.focusIn(screen.getByLabelText('In sheet'));
    expect(screen.getByRole('toolbar')).toBeInTheDocument();
    await act(async () => {
      rerender(<Sheet open={false} />);
      await Promise.resolve();
    });
    expect(screen.queryByRole('toolbar')).toBeNull();
  });
});

describe('the bar’s own styles', () => {
  const css = readFileSync(join(__dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string) => new RegExp(`${sel.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';

  it('uses a valid font rule and 44px keys (m113, m114)', () => {
    for (const sel of ['.fx-kbbar-key', '.fx-kbbar-done']) {
      expect(rule(sel), sel).not.toMatch(/font:[^;]*inherit/);
      expect(Number(/height:\s*(\d+)px/.exec(rule(sel))?.[1]), sel).toBeGreaterThanOrEqual(44);
    }
  });

  it('lifts every sheet that holds a money field above the bar (M19, m61)', () => {
    for (const overlay of ['fx-sheet-overlay', 'fx-tx-overlay', 'fx-imp-overlay']) {
      expect(css).toMatch(new RegExp(`html\\.fx-kbbar-open \\.${overlay}[^{]*\\{[^}]*bottom:\\s*var\\(--fx-kbbar-space`));
    }
  });
});
