import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import {
  RIBBONS, STILL_MIX, VoiceLiveFeed, blendMix, glowStrength, levelFromRms, levelTarget, newVoiceLive, ribbonAmp, ribbonY, smoothLevel,
  wordsSpoken, wordsWithStarts,
} from '../lib/voice/ribbon';
import { CHIME_URLS, cueFor, playChime, primeChimes, resetChimesForTest } from '../lib/voice/cues';
import { IDLE, startConversation, type VoiceSnapshot } from '../lib/voice/conversation';
import type { ListenOutcome, SpeakOutcome, VoiceEngine } from '../lib/voice/engine';
import type { VoiceControls } from '../lib/voice/useVoiceConversation';
import { VoiceStage } from '../tools/ui/VoiceStage';
import { overlayEntryOnTop } from '../hooks/useCloseOnBack';

/**
 * The full-screen voice mode ("Ribbon Wave"): the maths the ribbons draw from,
 * the chimes and taps for each change of state, the conversation's states in
 * order, and the screen itself, with and without reduced motion.
 */

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('ribbon level', () => {
  it('follows the real microphone while listening, and breathes where none reports', () => {
    const live = { ...newVoiceLive(), level: 1, levelAt: 1000 };
    expect(levelTarget('listening', live, 1100, 0)).toBeCloseTo(1);
    expect(levelTarget('listening', { ...live, level: 0 }, 1100, 0)).toBeCloseTo(0.06);
    // A level from long ago (the microphone stopped reporting) no longer counts.
    for (const t of [0, 0.5, 1, 2]) {
      const v = levelTarget('listening', live, 5000, t);
      expect(v).toBeGreaterThanOrEqual(0.03);
      expect(v).toBeLessThanOrEqual(0.13);
    }
  });

  it('never trusts a level outside 0–1', () => {
    expect(levelTarget('listening', { ...newVoiceLive(), level: 7, levelAt: 1 }, 2, 0)).toBeCloseTo(1);
    expect(levelTarget('listening', { ...newVoiceLive(), level: Number.NaN, levelAt: 1 }, 2, 0)).toBeCloseTo(0.06);
    expect(ribbonAmp(-3, 0, 0, RIBBONS[0])).toBeCloseTo(8);
    expect(glowStrength(Number.NaN, 0, 0)).toBeCloseTo(0.25);
    expect(glowStrength(9, 9, 0.5)).toBe(1);
  });

  it('is low while thinking and still while waiting', () => {
    expect(levelTarget('thinking', newVoiceLive(), 0, 3)).toBe(0.12);
    expect(levelTarget('idle', newVoiceLive(), 0, 3)).toBe(0.04);
  });

  it('kicks on each spoken word, and pulses on its own where words are not reported', () => {
    const live = { ...newVoiceLive(), wordAt: 1000 };
    expect(levelTarget('speaking', live, 1000, 0)).toBeCloseTo(0.8);
    expect(levelTarget('speaking', live, 1600, 0)).toBeLessThan(0.3);
    for (const t of [0, 0.3, 1.7, 4]) {
      const v = levelTarget('speaking', newVoiceLive(), 1000, t);
      expect(v).toBeGreaterThanOrEqual(0.2);
      expect(v).toBeLessThanOrEqual(0.8);
    }
  });

  it('eases: 18% of the way per frame for the level, 8% for the state', () => {
    expect(smoothLevel(0, 1)).toBeCloseTo(0.18);
    let mix = STILL_MIX;
    mix = blendMix(mix, 'listening');
    expect(mix.listening).toBeCloseTo(0.08);
    expect(mix.idle).toBeCloseTo(0.92);
    for (let i = 0; i < 200; i++) mix = blendMix(mix, 'listening');
    expect(mix.listening).toBeCloseTo(1);
  });

  it('draws the approved ribbon shape: 8 px at rest, breathing, 116 px at full voice, flat at the edges', () => {
    const gold = RIBBONS[0];
    expect(RIBBONS).toHaveLength(4);
    expect(ribbonAmp(0, 0, 0, gold)).toBeCloseTo(8);
    expect(ribbonAmp(1, 0, 0, gold)).toBeCloseTo(116);
    // At rest it breathes between 5 and 11 px, never lying flat.
    for (const t of [0.4, 1.2, 2.5, 3.6]) {
      const a = ribbonAmp(0, 0, t, gold);
      expect(a).toBeGreaterThanOrEqual(5);
      expect(a).toBeLessThanOrEqual(11);
    }
    expect(Math.abs(ribbonY(0, 400, 1, 116, 0, gold))).toBeLessThan(116 * 0.07);
    expect(ribbonY(10, 0, 1, 116, 0, gold)).toBe(0);
  });

  it('glows under the ribbons with the level, and pulses while thinking', () => {
    expect(glowStrength(0, 0, 0)).toBeCloseTo(0.25);
    expect(glowStrength(1, 0, 0)).toBe(1);
    expect(glowStrength(0.12, 1, 0.49)).toBeGreaterThan(glowStrength(0.12, 0, 0.49));
  });

  it('turns microphone loudness into a level: −50 dB is silence, −10 dB is loud', () => {
    expect(levelFromRms(0)).toBe(0);
    expect(levelFromRms(10 ** (-50 / 20))).toBeCloseTo(0);
    expect(levelFromRms(10 ** (-30 / 20))).toBeCloseTo(0.5);
    expect(levelFromRms(1)).toBe(1);
  });

  it('keeps the latest level and the furthest word, and starts clean each turn and answer', () => {
    const feed = new VoiceLiveFeed();
    feed.heard(1.4, 10);
    expect(feed).toMatchObject({ level: 1, levelAt: 10 });
    feed.said(12, 20);
    feed.said(5, 30);
    expect(feed).toMatchObject({ wordAt: 30, spokenTo: 12 });
    feed.newTurn();
    feed.newAnswer();
    expect(feed).toMatchObject({ level: 0, levelAt: 0, wordAt: 0, spokenTo: -1 });
  });

  it('lights the words of an answer up to the one being spoken', () => {
    const starts = wordsWithStarts('Eating Out is at  A$212.');
    expect(starts.map((w) => w.start)).toEqual([0, 7, 11, 14, 18]);
    expect(wordsSpoken(starts, -1)).toBe(0);
    expect(wordsSpoken(starts, 0)).toBe(1);
    expect(wordsSpoken(starts, 14)).toBe(4);
    expect(wordsSpoken(starts, 99)).toBe(5);
  });
});

describe('voice cues', () => {
  const at = (patch: Partial<VoiceSnapshot>): VoiceSnapshot => ({ ...IDLE, ...patch });

  it('chimes up and taps lightly as the microphone first opens, and on each later turn', () => {
    expect(cueFor(at({}), at({ phase: 'listening' }))).toEqual({ chime: 'up', haptic: 'tap' });
    expect(cueFor(at({ phase: 'speaking' }), at({ phase: 'listening' }))).toEqual({ chime: 'up', haptic: 'select' });
  });

  it('ticks on each change of state, and stays quiet when nothing changed', () => {
    expect(cueFor(at({ phase: 'listening' }), at({ phase: 'thinking' }))).toEqual({ chime: null, haptic: 'select' });
    expect(cueFor(at({ phase: 'thinking' }), at({ phase: 'speaking' }))).toEqual({ chime: null, haptic: 'select' });
    expect(cueFor(at({ phase: 'listening' }), at({ phase: 'listening', partial: 'how' }))).toEqual({ chime: null, haptic: null });
  });

  it('chimes down at the end: a soft success, a warning when voice failed, nothing when closed', () => {
    const from = at({ phase: 'listening' });
    expect(cueFor(from, at({ ended: 'silence' }))).toEqual({ chime: 'down', haptic: 'success' });
    expect(cueFor(from, at({ ended: 'user' }))).toEqual({ chime: 'down', haptic: 'success' });
    expect(cueFor(from, at({ ended: 'denied' }))).toEqual({ chime: 'down', haptic: 'warn' });
    expect(cueFor(from, at({ ended: 'unavailable' }))).toEqual({ chime: 'down', haptic: 'warn' });
    expect(cueFor(from, at({ ended: 'closed' }))).toEqual({ chime: null, haptic: null });
    expect(cueFor(from, at({ ended: 'hidden' }))).toEqual({ chime: null, haptic: null });
    expect(cueFor(from, at({ ended: 'not-sent' }))).toEqual({ chime: null, haptic: null });
  });
});

describe('voice chimes', () => {
  function fakeAudio(state: AudioContextState = 'running') {
    const started: AudioBuffer[] = [];
    const buffer = { duration: 0.64 } as AudioBuffer;
    class Ctx {
      state = state;
      destination = {};
      resume = vi.fn(async () => {});
      decodeAudioData = vi.fn((_d: ArrayBuffer, ok: (b: AudioBuffer) => void) => ok(buffer));
      createBufferSource() {
        const src = { buffer: null as AudioBuffer | null, connect: vi.fn(), start: vi.fn(() => started.push(src.buffer!)) };
        return src;
      }
    }
    const fetchMock = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
    vi.stubGlobal('AudioContext', Ctx);
    vi.stubGlobal('fetch', fetchMock);
    return { started, buffer, fetchMock };
  }

  afterEach(() => resetChimesForTest());

  it('loads both of its own chime files in the tap that starts voice, once', async () => {
    const { fetchMock } = fakeAudio();
    primeChimes();
    primeChimes();
    await settle();
    expect(fetchMock.mock.calls.map((c) => (c as unknown[])[0])).toEqual([CHIME_URLS.up, CHIME_URLS.down]);
    expect(CHIME_URLS.up).toMatch(/voice-start.*\.wav/);
    expect(CHIME_URLS.down).toMatch(/voice-end.*\.wav/);
  });

  it('plays a chime once loaded, and nothing before the first tap or while sound is held back', async () => {
    const audio = fakeAudio();
    playChime('up');
    await settle();
    expect(audio.started).toHaveLength(0);
    primeChimes();
    playChime('up');
    await settle();
    expect(audio.started).toEqual([audio.buffer]);

    resetChimesForTest();
    const held = fakeAudio('suspended');
    primeChimes();
    playChime('down');
    await settle();
    expect(held.started).toHaveLength(0);
  });
});

describe('voice states', () => {
  function engineWith(heard: ListenOutcome[]) {
    const engine: VoiceEngine = {
      canListen: () => true,
      prime: () => {},
      listen: vi.fn(async (_lang, onPartial, onLevel) => {
        onLevel?.(0.4);
        onLevel?.(0.9);
        const next = heard.shift() ?? { kind: 'silence' };
        if (next.kind === 'heard') onPartial(next.text);
        return next;
      }),
      cancelListening: vi.fn(),
      speak: vi.fn(async (_text, _lang, onWord) => {
        onWord?.(0);
        onWord?.(7);
        return 'done' as const;
      }),
      cancelSpeaking: vi.fn(),
    };
    return engine;
  }

  it('goes idle → listening → thinking → speaking → listening → idle, carrying the question and answer', async () => {
    const states: VoiceSnapshot[] = [];
    const levels: number[] = [];
    const words: number[] = [];
    startConversation({
      engine: engineWith([{ kind: 'heard', text: 'how much on food' }]),
      lang: () => 'en-IN',
      ask: async () => ({ spoken: 'Food is at 2,400.', failed: false }),
      onChange: (s) => states.push(s),
      onLevel: (l) => levels.push(l),
      onWord: (w) => words.push(w),
    });
    await settle();
    const phases = states.map((s) => s.phase).filter((p, i, all) => p !== all[i - 1]);
    expect(phases).toEqual(['listening', 'thinking', 'speaking', 'listening', 'idle']);
    expect(states.find((s) => s.phase === 'thinking')).toMatchObject({ question: 'how much on food', reply: '' });
    expect(states.find((s) => s.phase === 'speaking')).toMatchObject({ question: 'how much on food', reply: 'Food is at 2,400.' });
    expect(states[states.length - 1]).toMatchObject({ phase: 'idle', ended: 'silence', question: '', reply: '' });
    expect(levels).toEqual([0.4, 0.9, 0.4, 0.9]);
    expect(words).toEqual([0, 7]);
  });

  it('ends on a refused microphone with nothing sent', async () => {
    const states: VoiceSnapshot[] = [];
    const ask = vi.fn();
    startConversation({ engine: engineWith([{ kind: 'denied' }]), lang: () => 'en-IN', ask, onChange: (s) => states.push(s) });
    await settle();
    expect(states[states.length - 1]).toMatchObject({ phase: 'idle', ended: 'denied' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('ends quietly when the consent card holds the question', async () => {
    const states: VoiceSnapshot[] = [];
    startConversation({
      engine: engineWith([{ kind: 'heard', text: 'what is an SIP' }]),
      lang: () => 'en-IN',
      ask: async () => null,
      onChange: (s) => states.push(s),
    });
    await settle();
    expect(states[states.length - 1]).toMatchObject({ phase: 'idle', ended: 'not-sent' });
    expect(states.some((s) => s.phase === 'speaking')).toBe(false);
  });

  it('passes on nothing from the microphone once stopped', async () => {
    const levels: number[] = [];
    let report: ((l: number) => void) | undefined;
    const engine: VoiceEngine = {
      ...engineWith([]),
      listen: (_l, _p, onLevel) => { report = onLevel; return new Promise(() => {}); },
    };
    const c = startConversation({ engine, lang: () => 'en-IN', ask: async () => null, onChange: () => {}, onLevel: (l) => levels.push(l) });
    report?.(0.5);
    c.stop('user');
    report?.(0.7);
    expect(levels).toEqual([0.5]);
  });

  it('stops reading aloud at once when interrupted, and listens no more', async () => {
    const states: VoiceSnapshot[] = [];
    const words: number[] = [];
    let word: ((start: number) => void) | undefined;
    let finish: ((o: 'interrupted') => void) | undefined;
    const base = engineWith([{ kind: 'heard', text: 'how much on food' }]);
    const engine: VoiceEngine = {
      ...base,
      speak: vi.fn((_t, _l, onWord) => { word = onWord; return new Promise<SpeakOutcome>((r) => { finish = r; }); }),
      cancelSpeaking: vi.fn(() => finish?.('interrupted')),
    };
    const c = startConversation({
      engine, lang: () => 'en-IN',
      ask: async () => ({ spoken: 'Food is at 2,400 this month.', failed: false }),
      onChange: (s) => states.push(s),
      onWord: (w) => words.push(w),
    });
    await settle();
    expect(states[states.length - 1].phase).toBe('speaking');
    word?.(0);
    c.stop('user');
    word?.(5);
    await settle();
    expect(engine.cancelSpeaking).toHaveBeenCalled();
    expect(words).toEqual([0]);
    expect(states[states.length - 1]).toMatchObject({ phase: 'idle', ended: 'user', reply: '' });
    expect(base.listen).toHaveBeenCalledTimes(1);
  });
});

describe('voice screen', () => {
  function controls(patch: Partial<VoiceSnapshot> = {}): VoiceControls & { stop: ReturnType<typeof vi.fn> } {
    return {
      canListen: true,
      lang: 'en-IN',
      setLang: vi.fn(),
      state: { ...IDLE, phase: 'listening', ...patch },
      active: true,
      start: vi.fn(),
      stop: vi.fn(),
      dismiss: vi.fn(),
      live: newVoiceLive(),
    };
  }

  function reduceMotion(on: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: on && q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {},
    }));
  }

  it('is a labelled dialog that says what it is doing, and draws ribbons', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls({ partial: 'how much did I spend' })} id="t" />);
    expect(screen.getByRole('dialog', { name: 'Ask FinatriX' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Listening');
    expect(document.querySelector('.fx-voice-tx')).toHaveTextContent('how much did I spend');
    expect(document.querySelector('canvas')).not.toBeNull();
    expect(document.querySelector('.fx-voice-meter')).toBeNull();
  });

  it('shows a still glow and a plain level meter under reduced motion', () => {
    reduceMotion(true);
    render(<VoiceStage voice={controls()} id="t" />);
    expect(document.querySelector('canvas')).toBeNull();
    expect(document.querySelector('.fx-voice-meter')).not.toBeNull();
    expect(document.querySelector('.fx-voice')).toHaveClass('is-reduced');
    expect(document.querySelector('.fx-voice-tx')).toHaveTextContent('Ask about your money');
  });

  it('never says "Siri"', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls({ phase: 'speaking', question: 'q', reply: 'An answer.' })} id="t" />);
    expect(document.body.textContent).not.toMatch(/siri/i);
  });

  it('shows the answer being read in a card, and the question above it', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls({ phase: 'speaking', question: 'and on rent', reply: 'Rent is your biggest cost.' })} id="t" />);
    expect(screen.getByRole('status')).toHaveTextContent('Answering');
    expect(document.querySelector('.fx-voice-words')).toHaveTextContent('Rent is your biggest cost.');
    expect(document.querySelectorAll('.fx-voice-words .w')).toHaveLength(5);
    expect(document.querySelector('.fx-voice-tx')).toHaveTextContent('and on rent');
  });

  it('lets a keyboard reach the answer card to scroll a long answer', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls({ phase: 'speaking', question: 'q', reply: 'Rent is your biggest cost.' })} id="t" />);
    const card = screen.getByRole('region', { name: 'Answer' });
    expect(card).toHaveAttribute('tabindex', '0');
    screen.getByRole('button', { name: 'Stop talking' }).focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(card).toHaveFocus();
  });

  it('keeps an answer it could not read aloud on screen into the next turn', () => {
    reduceMotion(false);
    const voice = controls({ phase: 'speaking', reply: 'உணவு 2,400.', muted: 'ta-IN' });
    const { rerender } = render(<VoiceStage voice={voice} id="t" />);
    rerender(<VoiceStage voice={{ ...voice, state: { ...voice.state, phase: 'listening', reply: '' } }} id="t" />);
    expect(document.querySelector('.fx-voice-words')).toHaveTextContent('உணவு 2,400.');
    expect(screen.getByText(/no Tamil voice/)).toBeInTheDocument();
  });

  it('stops on the close button, a tap anywhere and Escape, but not on the language picker', () => {
    reduceMotion(false);
    const voice = controls();
    render(<VoiceStage voice={voice} id="t" />);
    fireEvent.click(screen.getByLabelText('Language you speak'));
    expect(voice.stop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop talking' }));
    expect(voice.stop).toHaveBeenLastCalledWith('user');
    fireEvent.click(document.querySelector('.fx-voice-title')!);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(voice.stop).toHaveBeenCalledTimes(3);
  });

  it('takes focus to its close button, leaves the page behind inert, and gives both back', () => {
    reduceMotion(false);
    const behind = document.createElement('div');
    const mic = document.createElement('button');
    behind.appendChild(mic);
    document.body.appendChild(behind);
    mic.focus();
    const { unmount } = render(<VoiceStage voice={controls()} id="t" />);
    expect(screen.getByRole('button', { name: 'Stop talking' })).toHaveFocus();
    expect(behind).toHaveAttribute('inert');
    unmount();
    expect(behind).not.toHaveAttribute('inert');
    expect(mic).toHaveFocus();
    behind.remove();
  });

  it('gives every control a 44 px target', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls()} id="t" />);
    const css = document.querySelector('.fx-voice style')!.textContent!;
    expect(css).toMatch(/\.fx-voice-close\{width:44px;height:44px/);
    expect(css).toMatch(/\.fx-voice-lang\{min-height:44px/);
    expect(css).toMatch(/font-size:max\(16px,var\(--field-min-fs\)\)/);
  });

  it('keeps Tab on its own two controls', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls()} id="t" />);
    const close = screen.getByRole('button', { name: 'Stop talking' });
    const lang = screen.getByLabelText('Language you speak');
    expect(close).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(lang).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(lang).toHaveFocus();
  });

  it('ends the conversation on Back, leaving the chat open', async () => {
    reduceMotion(false);
    const voice = controls();
    render(<VoiceStage voice={voice} id="t" />);
    // Earlier screens in this file took their own entries off; let that land first.
    await waitFor(() => expect(overlayEntryOnTop()).toBe(true));
    window.history.back();
    await waitFor(() => expect(voice.stop).toHaveBeenCalledWith('user'));
  });

  it('stops drawing while the page is hidden, and starts again when it shows', () => {
    reduceMotion(false);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    const request = vi.spyOn(window, 'requestAnimationFrame');
    render(<VoiceStage voice={controls()} id="t" />);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const before = request.mock.calls.length;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(cancel).toHaveBeenCalled();
    expect(request.mock.calls.length).toBe(before);
    hidden.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request.mock.calls.length).toBe(before + 1);
    hidden.mockRestore();
  });

  it('has no text field, so the key bar never shows over it', () => {
    reduceMotion(false);
    render(<VoiceStage voice={controls({ phase: 'speaking', reply: 'An answer.' })} id="t" />);
    expect(document.querySelector('.fx-voice input, .fx-voice textarea, .fx-voice [contenteditable]')).toBeNull();
  });
});
