/**
 * The sounds and taps that mark a voice conversation's moments: a rising chime
 * as the microphone opens, a falling one as it ends, a light tap on start, a
 * tick on each change of state and a soft success at the end.
 *
 * The chimes are two short sine notes made on the spot (E5 and B5), so there
 * is no audio file to ship and nothing borrowed. On iPhone, Web Audio follows
 * the silent switch and the volume buttons, so the chimes do too. Haptics go
 * through `haptic()`, which already respects reduced motion.
 */
import { haptic, type Haptic } from '../haptics';
import type { VoiceSnapshot } from './conversation';

export interface Cue {
  chime: 'up' | 'down' | null;
  haptic: Haptic | null;
}

const NONE: Cue = { chime: null, haptic: null };

/** What marks the move from `prev` to `next`. Pure, so every rule is tested. */
export function cueFor(prev: VoiceSnapshot, next: VoiceSnapshot): Cue {
  if (prev.phase === next.phase) return NONE;
  if (next.phase === 'listening') {
    // The microphone has opened: the user's turn to speak.
    return { chime: 'up', haptic: prev.phase === 'idle' ? 'tap' : 'select' };
  }
  if (next.phase !== 'idle') return { chime: null, haptic: 'select' };
  switch (next.ended) {
    // The panel closed, the app went to the background, or the consent card
    // is now asking: nothing to mark.
    case 'closed':
    case 'hidden':
    case 'not-sent':
    case null:
      return NONE;
    case 'denied':
    case 'unsupported-language':
    case 'unavailable':
    case 'failed-answer':
      return { chime: 'down', haptic: 'warn' };
    default:
      return { chime: 'down', haptic: 'success' };
  }
}

type AudioCtor = typeof AudioContext;
let audio: AudioContext | null = null;

/** Call inside the tap that starts voice: browsers only let a page make sound after one. */
export function primeChimes(): void {
  try {
    const Ctx: AudioCtor | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    void audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

export const CHIME_NOTES = { up: [659.25, 987.77], down: [987.77, 659.25] } as const;

/** Two notes 90 ms apart, each with a 20 ms rise and a 500 ms fade. */
export function playChime(direction: 'up' | 'down'): void {
  const ctx = audio;
  if (!ctx || ctx.state !== 'running') return;
  try {
    const now = ctx.currentTime;
    CHIME_NOTES[direction].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = now + i * 0.09;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.16, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.55);
    });
  } catch {
    /* no sound here; the screen and the voice still say what happened */
  }
}

export function playCue(cue: Cue): void {
  if (cue.chime) playChime(cue.chime);
  if (cue.haptic) haptic(cue.haptic);
}
