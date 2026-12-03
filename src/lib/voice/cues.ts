/**
 * The sounds and taps that mark a voice conversation's moments: a rising chime
 * as the microphone opens, a falling one as it ends, a light tap on start, a
 * tick on each change of state and a soft success at the end.
 *
 * The chimes are FinatriX's own short audio files (./chimes): two sine notes,
 * E5 659.25 Hz and B5 987.77 Hz, 90 ms apart, each with a 20 ms rise to gain
 * 0.16 and a 500 ms fade; the falling chime plays them the other way round.
 * They play through Web Audio, which on iPhone follows the silent switch and
 * the volume buttons, and which the page's CSP allows (`media-src 'none'`
 * rules out <audio>). Haptics go through `haptic()`, which already respects
 * reduced motion.
 */
import { haptic, type Haptic } from '../haptics';
import type { VoiceSnapshot } from './conversation';
import startChimeUrl from './chimes/voice-start.wav?url';
import endChimeUrl from './chimes/voice-end.wav?url';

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
type Chime = 'up' | 'down';
let audio: AudioContext | null = null;

export const CHIME_URLS: Record<Chime, string> = { up: startChimeUrl, down: endChimeUrl };
const loaded: Partial<Record<Chime, Promise<AudioBuffer | null>>> = {};

/** A chime that is not ready this soon after its moment is skipped rather than played late. */
const CHIME_LATE_MS = 300;

function decode(ctx: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  // The callback form: older iPhones have no promise form.
  return new Promise((resolve, reject) => { ctx.decodeAudioData(data, resolve, reject); });
}

function chimeBuffer(ctx: AudioContext, chime: Chime): Promise<AudioBuffer | null> {
  return (loaded[chime] ??= fetch(CHIME_URLS[chime])
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
    .then((data) => decode(ctx, data))
    .catch(() => {
      // Offline before it was ever fetched, say: try again next time.
      delete loaded[chime];
      return null;
    }));
}

/** Call inside the tap that starts voice: browsers only let a page make sound after one. */
export function primeChimes(): void {
  try {
    const Ctx: AudioCtor | undefined = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctx) return;
    audio ??= new Ctx();
    void audio.resume().catch(() => {});
    void chimeBuffer(audio, 'up');
    void chimeBuffer(audio, 'down');
  } catch {
    audio = null;
  }
}

export function playChime(chime: Chime): void {
  const ctx = audio;
  if (!ctx) return;
  const asked = performance.now();
  void chimeBuffer(ctx, chime).then((buffer) => {
    if (!buffer || ctx.state !== 'running' || performance.now() - asked > CHIME_LATE_MS) return;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start();
    } catch {
      /* no sound here; the screen and the voice still say what happened */
    }
  });
}

/** For tests: forget the context and the loaded chimes. */
export function resetChimesForTest(): void {
  audio = null;
  for (const k of Object.keys(loaded) as Chime[]) delete loaded[k];
}

export function playCue(cue: Cue): void {
  if (cue.chime) playChime(cue.chime);
  if (cue.haptic) haptic(cue.haptic);
}
