import type { VoiceControls } from '../../lib/voice/useVoiceConversation';
import { VOICE_LANGUAGES, isVoiceLangCode } from '../../lib/voice/languages';

/** The language voice listens in, shared by the chat's voice strip and the voice screen. */
export function VoiceLangSelect({ voice, id, className }: { voice: VoiceControls; id: string; className: string }) {
  return (
    <>
      <label className="fx-sr-only" htmlFor={`${id}-voice-lang`}>Language you speak</label>
      <select
        id={`${id}-voice-lang`}
        className={className}
        value={voice.lang}
        onChange={(e) => { if (isVoiceLangCode(e.target.value)) voice.setLang(e.target.value); }}
      >
        {VOICE_LANGUAGES.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>
            {l.own === l.name ? l.name : `${l.own} · ${l.name}`}
          </option>
        ))}
      </select>
    </>
  );
}
