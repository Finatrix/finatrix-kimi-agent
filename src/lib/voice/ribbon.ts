/**
 * The maths behind the voice screen's "Ribbon Wave" (approved design #c3 in
 * docs/audit/voice-assistant-reference.html). No DOM and no React here, so
 * every number the screen draws from is testable.
 *
 * Four ribbons of light lie along the bottom of the screen and rise and fall
 * with a single 0–1 "level": the real microphone while listening, the spoken
 * words while answering, and a calm built-in motion otherwise.
 */
import type { VoicePhase } from './conversation';

/** [r, g, b]. Canvas cannot read CSS variables, so the colours live here. */
export type Rgb = readonly [number, number, number];

export const GOLD: Rgb = [226, 182, 84];
export const WARM_WHITE: Rgb = [255, 244, 218];
/** The one cool accent. */
export const TEAL: Rgb = [79, 195, 181];
export const AMBER: Rgb = [200, 132, 26];

export interface Ribbon {
  colour: Rgb;
  /** Waves across the screen. */
  freq: number;
  /** Travel speed; negative runs right to left. */
  speed: number;
  phase: number;
  ampMult: number;
}

export const RIBBONS: readonly Ribbon[] = [
  { colour: GOLD, freq: 1.6, speed: 1.2, phase: 0, ampMult: 1 },
  { colour: WARM_WHITE, freq: 2.3, speed: -0.9, phase: 1.7, ampMult: 0.7 },
  { colour: TEAL, freq: 1.2, speed: 0.8, phase: 3.1, ampMult: 0.6 },
  { colour: AMBER, freq: 2.8, speed: 1.5, phase: 0.6, ampMult: 0.85 },
];

/** How far above the bottom edge the ribbons lie, in CSS pixels: loud speech fills the lower third. */
export const BASELINE_FROM_BOTTOM = 178;

export const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a))})`;
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** How much each state shows, eased so a change of state never jumps. */
export type PhaseMix = Record<VoicePhase, number>;

export const STILL_MIX: PhaseMix = { idle: 1, listening: 0, thinking: 0, speaking: 0 };

/** One frame's easing towards the current state: 8% of the way each frame. */
export function blendMix(mix: PhaseMix, phase: VoicePhase, rate = 0.08): PhaseMix {
  const next = { ...mix };
  for (const k of Object.keys(next) as VoicePhase[]) next[k] += ((k === phase ? 1 : 0) - next[k]) * rate;
  return next;
}

/** One frame's smoothing of the level: 18% of the way each frame. */
export const smoothLevel = (current: number, target: number, rate = 0.18) => current + (target - current) * rate;

/**
 * What the voice engines report while a conversation runs. A plain object the
 * engines write to and the screen reads every frame, so 30 level updates a
 * second never re-render React.
 */
export interface VoiceLive {
  /** The latest microphone level, 0–1. */
  level: number;
  /** When it arrived (performance.now()), 0 for never this turn. */
  levelAt: number;
  /** When the voice last started a word, 0 for never this answer. */
  wordAt: number;
  /** Where the word being spoken starts in the answer, in characters; −1 before the first. */
  spokenTo: number;
}

export const newVoiceLive = (): VoiceLive => ({ level: 0, levelAt: 0, wordAt: 0, spokenTo: -1 });

/** The `VoiceLive` a conversation writes to: one per chat panel, reset at each turn and each answer. */
export class VoiceLiveFeed implements VoiceLive {
  level = 0;
  levelAt = 0;
  wordAt = 0;
  spokenTo = -1;

  heard(level: number, now: number): void {
    this.level = clamp01(level);
    this.levelAt = now;
  }

  said(start: number, now: number): void {
    this.wordAt = now;
    this.spokenTo = Math.max(this.spokenTo, start);
  }

  newTurn(): void {
    this.level = 0;
    this.levelAt = 0;
  }

  newAnswer(): void {
    this.wordAt = 0;
    this.spokenTo = -1;
  }
}

/** A level older than this is gone: the microphone stopped reporting. */
const LEVEL_FRESH_MS = 400;
/** Word events this far apart still count as "the voice reports its words". */
const WORDS_FRESH_MS = 1600;

/**
 * A speech-like rise and fall, for when the engine says nothing about its
 * voice (a browser without word events, an older Android): the screen still
 * pulses while it talks instead of lying flat.
 */
export function speechPulse(t: number): number {
  const a = Math.abs(Math.sin(t * 9.1)) * 0.5 + Math.abs(Math.sin(t * 5.3 + 1)) * 0.35 + Math.abs(Math.sin(t * 2.1 + 2)) * 0.3;
  return Math.min(1, a * ((Math.sin(t * 1.7) + 1) / 2 > 0.18 ? 1 : 0.25));
}

/**
 * The level the ribbons move towards this frame.
 *  - listening: the real microphone; a slow breath where none reports (a
 *    browser that cannot measure it), so the screen never looks frozen
 *  - thinking: low, the speed comes from `think` in the wave itself
 *  - speaking: a kick on every spoken word, else a speech-like pulse
 */
export function levelTarget(phase: VoicePhase, live: VoiceLive, now: number, t: number): number {
  switch (phase) {
    case 'listening':
      if (live.levelAt > 0 && now - live.levelAt < LEVEL_FRESH_MS) return 0.06 + 0.94 * clamp01(live.level);
      return 0.08 + 0.05 * Math.sin(t * 1.6);
    case 'thinking':
      return 0.12;
    case 'speaking':
      if (live.wordAt > 0 && now - live.wordAt < WORDS_FRESH_MS) return 0.2 + 0.6 * Math.exp(-(now - live.wordAt) / 220);
      return 0.2 + 0.6 * speechPulse(t * 1.15 + 3);
    default:
      return 0.04;
  }
}

/**
 * How tall a ribbon stands, in CSS pixels, at this level. Even at rest each
 * ribbon breathes a little on its own rhythm, so a quiet screen still looks alive.
 */
export function ribbonAmp(level: number, think: number, t: number, ribbon: Ribbon): number {
  const breath = 3 * Math.sin(t * 1.3 + ribbon.phase);
  return (8 + breath + clamp01(level) * 108 + 14 * think * Math.abs(Math.sin(t * 3 + ribbon.phase))) * ribbon.ampMult;
}

/**
 * How brightly the warm light under the ribbons glows, 0–1: with the level,
 * plus a slow pulse while thinking.
 */
export function glowStrength(level: number, think: number, t: number): number {
  return clamp01(0.25 + 0.75 * clamp01(level) + 0.18 * clamp01(think) * (0.5 + 0.5 * Math.sin(t * 3.2)));
}

/** The ribbon's offset from the baseline at `x`: tallest in the middle, flat at the edges. */
export function ribbonY(x: number, width: number, t: number, amp: number, think: number, ribbon: Ribbon): number {
  if (width <= 0) return 0;
  const env = Math.exp(-(((x - width / 2) / (width * 0.3)) ** 2));
  return amp * env * Math.sin((x / width) * Math.PI * 2 * ribbon.freq + t * ribbon.speed * 3 * (1 + think) + ribbon.phase);
}

/** Microphone loudness (RMS of samples in −1…1) as a 0–1 level: −50 dB is silence, −10 dB is loud. */
export function levelFromRms(rms: number): number {
  if (!(rms > 0)) return 0;
  return clamp01((20 * Math.log10(rms) + 50) / 40);
}

/** The words of an answer with where each starts, for lighting them as they are spoken. */
export function wordsWithStarts(text: string): Array<{ word: string; start: number }> {
  const out: Array<{ word: string; start: number }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ word: m[0], start: m.index });
  return out;
}

/** How many of those words the voice has reached. */
export function wordsSpoken(starts: readonly { start: number }[], spokenTo: number): number {
  let n = 0;
  while (n < starts.length && starts[n].start <= spokenTo) n++;
  return n;
}
