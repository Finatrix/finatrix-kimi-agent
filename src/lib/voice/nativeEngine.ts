/**
 * The web side of the in-repo `FxVoice` plugin:
 *   ios/App/App/FxVoicePlugin.swift          (SFSpeechRecognizer, AVSpeechSynthesizer)
 *   android/app/src/main/java/co/finatrix/app/VoicePlugin.java
 *                                            (SpeechRecognizer, TextToSpeech)
 *
 * Both halves answer the same calls with the same outcome words, so nothing
 * here branches on the platform. While listening they send `level` events
 * (the microphone's loudness, 0–1, about 30 a second) and while speaking
 * `word` events (where each word starts), which only drive the voice screen. Each asks for the microphone (and on iPhone
 * speech recognition) itself, the first time `listen` is called.
 */
import { registerPlugin } from '@capacitor/core';
import type { ListenOutcome, SpeakOutcome, VoiceEngine } from './engine';

type NativeListen = 'heard' | 'silence' | 'denied' | 'unsupported-language' | 'unavailable' | 'aborted';

interface FxVoicePlugin {
  listen(options: { lang: string }): Promise<{ outcome: NativeListen; text?: string }>;
  stopListening(): Promise<void>;
  speak(options: { text: string; lang: string }): Promise<{ outcome: SpeakOutcome }>;
  stopSpeaking(): Promise<void>;
  addListener(event: 'partial', handler: (e: { text?: string }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: 'level', handler: (e: { level?: number }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: 'word', handler: (e: { start?: number }) => void): Promise<{ remove: () => Promise<void> }>;
}

const FxVoice = registerPlugin<FxVoicePlugin>('FxVoice');

const LISTEN: readonly NativeListen[] = ['heard', 'silence', 'denied', 'unsupported-language', 'unavailable', 'aborted'];
const SPEAK: readonly SpeakOutcome[] = ['done', 'interrupted', 'unsupported-language', 'unavailable'];

/** A plugin answer, checked: anything unexpected is "unavailable", never a crash. */
export function toListenOutcome(raw: { outcome?: unknown; text?: unknown } | null | undefined): ListenOutcome {
  const kind = LISTEN.includes(raw?.outcome as NativeListen) ? (raw!.outcome as NativeListen) : 'unavailable';
  if (kind !== 'heard') return { kind };
  const text = typeof raw?.text === 'string' ? raw.text.trim() : '';
  return text ? { kind: 'heard', text } : { kind: 'silence' };
}

export function nativeVoiceEngine(): VoiceEngine {
  let onPartial: ((text: string) => void) | null = null;
  let onLevel: ((level: number) => void) | null = null;
  let onWord: ((start: number) => void) | null = null;
  let subscribed = false;

  const subscribe = () => {
    if (subscribed) return;
    subscribed = true;
    void FxVoice.addListener('partial', (e) => {
      if (typeof e?.text === 'string') onPartial?.(e.text);
    }).catch(() => { subscribed = false; });
    // An older build of the plugin never sends these; the screen then moves on its own.
    void FxVoice.addListener('level', (e) => {
      if (typeof e?.level === 'number' && Number.isFinite(e.level)) onLevel?.(Math.max(0, Math.min(1, e.level)));
    }).catch(() => {});
    void FxVoice.addListener('word', (e) => {
      if (typeof e?.start === 'number' && e.start >= 0) onWord?.(e.start);
    }).catch(() => {});
  };

  return {
    canListen: () => true,
    // Native speech needs no gesture to start.
    prime: () => {},

    async listen(lang, partial, level) {
      subscribe();
      onPartial = partial;
      onLevel = level ?? null;
      try {
        return toListenOutcome(await FxVoice.listen({ lang }));
      } catch {
        return { kind: 'unavailable' };
      } finally {
        onPartial = null;
        onLevel = null;
      }
    },

    cancelListening() {
      void FxVoice.stopListening().catch(() => {});
    },

    async speak(text, lang, word) {
      subscribe();
      onWord = word ?? null;
      try {
        const { outcome } = await FxVoice.speak({ text, lang });
        return SPEAK.includes(outcome) ? outcome : 'unavailable';
      } catch {
        return 'unavailable';
      } finally {
        onWord = null;
      }
    },

    cancelSpeaking() {
      void FxVoice.stopSpeaking().catch(() => {});
    },
  };
}
