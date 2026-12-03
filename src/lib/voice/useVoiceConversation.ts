import { useCallback, useEffect, useRef, useState } from 'react';
import { startConversation, IDLE, type Conversation, type VoiceEnd, type VoiceReply, type VoiceSnapshot } from './conversation';
import { deviceCanListen, loadVoiceEngine, type VoiceEngine } from './engine';
import { loadVoiceLang, saveVoiceLang, type VoiceLangCode } from './languages';
import { cueFor, playCue, primeChimes } from './cues';
import { VoiceLiveFeed, type VoiceLive } from './ribbon';

export interface VoiceControls {
  /** Whether to show the mic button at all. */
  canListen: boolean;
  lang: VoiceLangCode;
  setLang: (code: VoiceLangCode) => void;
  state: VoiceSnapshot;
  active: boolean;
  /** Call from the tap itself: browsers only allow speech after a gesture. */
  start: () => void;
  stop: (reason?: VoiceEnd) => void;
  /** Forget the last "why it ended" line. */
  dismiss: () => void;
  /** Microphone level and spoken-word progress, written as they arrive and read by the voice screen each frame. */
  live: VoiceLive;
}

/**
 * The hands-free conversation for one open chat panel. It ends when the panel
 * closes and whenever the page is hidden (another tab, the home screen, the
 * phone locking), because it must never listen in the background.
 */
export function useVoiceConversation(ask: (question: string) => Promise<VoiceReply | null>): VoiceControls {
  const [canListen] = useState(deviceCanListen);
  const [lang, setLangState] = useState(loadVoiceLang);
  const [state, setStateRaw] = useState<VoiceSnapshot>(IDLE);
  const [live] = useState(() => new VoiceLiveFeed());

  // Every change of state goes through here, so each gets its chime and tap once.
  const shown = useRef<VoiceSnapshot>(IDLE);
  const setState = useCallback((next: VoiceSnapshot) => {
    const prev = shown.current;
    shown.current = next;
    if (next.phase !== prev.phase) {
      if (next.phase === 'listening') live.newTurn();
      if (next.phase === 'speaking') live.newAnswer();
    }
    playCue(cueFor(prev, next));
    setStateRaw(next);
  }, [live]);

  const askRef = useRef(ask);
  const langRef = useRef(lang);
  useEffect(() => {
    askRef.current = ask;
    langRef.current = lang;
  });

  const engineRef = useRef<VoiceEngine | null>(null);
  const convo = useRef<Conversation | null>(null);

  // Load the engine while the panel is open, so the tap can prime it synchronously.
  useEffect(() => {
    if (!canListen) return;
    let live = true;
    void loadVoiceEngine().then((e) => { if (live) engineRef.current = e; }).catch(() => {});
    return () => { live = false; };
  }, [canListen]);

  // A start waiting for the engine to load, which a stop must cancel.
  const waiting = useRef(false);

  const stop = useCallback((reason: VoiceEnd = 'user') => {
    if (waiting.current) {
      waiting.current = false;
      setState({ ...IDLE, ended: reason });
    }
    convo.current?.stop(reason);
    convo.current = null;
  }, [setState]);

  const begin = useCallback((engine: VoiceEngine) => {
    convo.current?.stop('user');
    const c = startConversation({
      engine,
      lang: () => langRef.current,
      ask: (q) => askRef.current(q),
      onLevel: (level) => live.heard(level, performance.now()),
      onWord: (start) => live.said(start, performance.now()),
      onChange: (s) => {
        setState(s);
        if (s.phase === 'idle' && convo.current === c) convo.current = null;
      },
    });
    convo.current = c;
  }, [live, setState]);

  const start = useCallback(() => {
    primeChimes();
    const ready = engineRef.current;
    if (ready) {
      ready.prime();
      begin(ready);
      return;
    }
    waiting.current = true;
    setState({ ...IDLE, phase: 'listening' });
    void loadVoiceEngine()
      .then((e) => {
        engineRef.current = e;
        if (!waiting.current) return;
        waiting.current = false;
        begin(e);
      })
      .catch(() => {
        if (!waiting.current) return;
        waiting.current = false;
        setState({ ...IDLE, ended: 'unavailable' });
      });
  }, [begin, setState]);

  const setLang = useCallback((code: VoiceLangCode) => {
    saveVoiceLang(code);
    langRef.current = code;
    setLangState(code);
    convo.current?.relisten();
  }, []);

  const dismiss = useCallback(() => {
    if (shown.current.phase === 'idle') setState(IDLE);
  }, [setState]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop('hidden');
    };
    const onPageHide = () => stop('hidden');
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stop('closed');
    };
  }, [stop]);

  return { canListen, lang, setLang, state, active: state.phase !== 'idle', start, stop, dismiss, live };
}
