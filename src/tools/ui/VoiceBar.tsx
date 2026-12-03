import type { RefObject } from 'react';
import type { VoiceControls } from '../../lib/voice/useVoiceConversation';
import type { VoiceEnd } from '../../lib/voice/conversation';
import { voiceLanguage, type VoiceLangCode } from '../../lib/voice/languages';
import { VoiceLangSelect } from './VoiceLangSelect';
import { VoiceStage } from './VoiceStage';

/**
 * Voice in the chat. While a conversation runs it fills the screen
 * (VoiceStage.tsx); once it ends, the strip above the composer says why when
 * there is something to say, and keeps the language picker in reach.
 * Styles live in the panel's stylesheet (AiPanel.tsx, `.fx-ai-voice*`).
 */

function endText(reason: VoiceEnd, lang: VoiceLangCode): string | null {
  switch (reason) {
    case 'silence':
      return 'Voice ended after a pause. Tap the mic to talk again.';
    case 'stop-word':
      return 'Voice stopped.';
    case 'denied':
      return 'FinatriX can’t use the microphone. Allow it in your phone or browser settings, or type your question.';
    case 'unsupported-language':
      // Apple's recogniser has English and Hindi only (Nov 2026), while the
      // keyboard's own dictation covers far more: point there, not at a dead end.
      return `Voice input in ${voiceLanguage(lang).name} isn’t available on this device yet. Pick another language, or type — your keyboard’s mic may let you dictate in ${voiceLanguage(lang).name}.`;
    case 'unavailable':
      return 'Voice isn’t available right now. You can type your question instead.';
    default:
      // Stopped by a tap, closed, hidden, an answer that failed (its message is
      // already in the conversation) or held for consent: nothing to explain.
      return null;
  }
}

export function MicIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

export function VoiceBar({ voice, id, returnFocus }: { voice: VoiceControls; id: string; returnFocus?: RefObject<HTMLElement | null> }) {
  const { state, active, lang } = voice;
  if (active) return <VoiceStage voice={voice} id={id} returnFocus={returnFocus} />;
  const ended = state.ended ? endText(state.ended, lang) : null;
  const muted = state.muted ? voiceLanguage(state.muted).name : null;
  if (!ended) return null;

  return (
    <div className="fx-ai-voice" role="group" aria-label="Voice conversation">
      <div className="fx-ai-voice-row">
        <p className="fx-ai-voice-status" role="status">{ended}</p>
        {/* Reachable after an ending too: "not available in Tamil" must leave a way to pick another language. */}
        <VoiceLangSelect voice={voice} id={id} className="fx-ai-voice-lang" />
      </div>
      <button type="button" className="fx-ai-ghost fx-ai-voice-dismiss" onClick={voice.dismiss}>Dismiss</button>
      {muted && (
        <p className="fx-ai-voice-note">Answers in {muted} can’t be read aloud on this device, so they stay on screen. Adding a {muted} voice in your phone’s speech settings turns this on.</p>
      )}
    </div>
  );
}
