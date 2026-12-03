import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { VoiceControls } from '../../lib/voice/useVoiceConversation';
import type { VoicePhase } from '../../lib/voice/conversation';
import { voiceLanguage } from '../../lib/voice/languages';
import {
  BASELINE_FROM_BOTTOM, GOLD, RIBBONS, STILL_MIX, TEAL, WARM_WHITE,
  blendMix, levelTarget, ribbonAmp, ribbonY, rgba, smoothLevel, wordsSpoken, wordsWithStarts,
  type PhaseMix,
} from '../../lib/voice/ribbon';
import { useReducedMotion } from '../../walkthrough/motion';
import { useInertOutside } from '../../hooks/useInertOutside';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useCloseOnBack } from '../../hooks/useCloseOnBack';
import { VoiceLangSelect } from './VoiceLangSelect';

/**
 * The full-screen voice mode, "Ribbon Wave" (approved design #c3 in
 * docs/audit/voice-assistant-reference.html): a dark, glassy screen over the
 * blurred app, ribbons of gold light along the bottom that rise and fall with
 * the user's voice, what they said in the middle and the answer in a glass
 * card, each word lighting as it is read aloud.
 *
 * Everything that moves runs in one animation-frame loop that writes to the
 * canvas and the DOM directly, so the microphone's 30 updates a second never
 * re-render React. Under reduced motion the ribbons become a still glow and a
 * plain level meter.
 *
 * Tap anywhere, the close button, Escape or Back ends the conversation and
 * leaves the chat open (the chat panel lets Escape through while this is open,
 * and this screen owns the newest history entry). The chat behind is inert
 * while it shows, and focus goes back to the mic button when it closes.
 */

const CHIP: Record<VoicePhase, string> = {
  idle: 'Tap and speak',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Answering',
};

/** One frame of ribbons. Colours are literal because canvas cannot read CSS variables. */
function drawRibbons(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, mix: PhaseMix, level: number): void {
  ctx.clearRect(0, 0, w, h);

  // The screen edge glows while listening.
  const edge = 0.3 * mix.listening;
  if (edge > 0.01) {
    ctx.save();
    const ang = t * 0.9;
    const x1 = w / 2 + Math.cos(ang) * w;
    const y1 = h / 2 + Math.sin(ang) * h;
    const g = ctx.createLinearGradient(x1, y1, w - x1, h - y1);
    g.addColorStop(0, rgba(GOLD, edge));
    g.addColorStop(0.5, rgba(WARM_WHITE, edge * 0.85));
    g.addColorStop(1, rgba(TEAL, edge * 0.6));
    ctx.strokeStyle = g;
    ctx.lineWidth = 3;
    ctx.shadowColor = rgba(GOLD, edge);
    ctx.shadowBlur = 20;
    ctx.beginPath();
    // Phone screens have rounded corners; a desktop window does not.
    const r = w < 600 ? 44 : 0;
    if (typeof ctx.roundRect === 'function') ctx.roundRect(1.5, 1.5, w - 3, h - 3, r);
    else ctx.rect(1.5, 1.5, w - 3, h - 3);
    ctx.stroke();
    ctx.restore();
  }

  const base = h - BASELINE_FROM_BOTTOM;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const think = mix.thinking;
  for (const ribbon of RIBBONS) {
    const amp = ribbonAmp(level, think, t, ribbon);
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, rgba(ribbon.colour, 0));
    g.addColorStop(0.5, rgba(ribbon.colour, 0.55));
    g.addColorStop(1, rgba(ribbon.colour, 0));
    const ys: number[] = [];
    for (let x = 0; x <= w; x += 3) ys.push(Math.abs(ribbonY(x, w, t, amp, think, ribbon)));
    ctx.beginPath();
    ctx.moveTo(0, base);
    ys.forEach((y, i) => ctx.lineTo(i * 3, base - y));
    for (let i = ys.length - 1; i >= 0; i--) ctx.lineTo(i * 3, base + ys[i] * 0.85);
    ctx.closePath();
    ctx.fillStyle = g;
    ctx.fill();
  }
  const line = ctx.createLinearGradient(0, 0, w, 0);
  line.addColorStop(0, rgba(WARM_WHITE, 0));
  line.addColorStop(0.5, rgba(WARM_WHITE, 0.9));
  line.addColorStop(1, rgba(WARM_WHITE, 0));
  ctx.fillStyle = line;
  ctx.fillRect(0, base - 0.75, w, 1.5);
  ctx.restore();
}

export function VoiceStage({ voice, id, returnFocus }: {
  voice: VoiceControls;
  id: string;
  /** Where focus goes when it closes: the mic button. A focused text box would open the phone's keyboard. */
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const { state, live, lang, stop } = voice;
  const reduced = useReducedMotion();
  const titleId = useId();
  const hintId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const meterRef = useRef<HTMLSpanElement>(null);
  const answerRef = useRef<HTMLParagraphElement>(null);

  // Read in render, before the chat behind turns inert and drops its focus.
  const [returnTo] = useState(() => document.activeElement as HTMLElement | null);

  useInertOutside(rootRef);
  useBodyScrollLock(true);
  useCloseOnBack(() => stop('user'));

  useEffect(() => {
    const back = returnFocus?.current ?? returnTo;
    closeRef.current?.focus({ preventScroll: true });
    return () => { back?.focus?.({ preventScroll: true }); };
  }, [returnTo, returnFocus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        // Focus stays on this screen's two controls; everything behind is inert.
        const items = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('select, button') ?? []);
        if (!items.length) return;
        e.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : (at < 0 || at === items.length - 1 ? 0 : at + 1);
        items[next].focus();
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      stop('user');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stop]);

  // The answer on the card: the one being read, or, when this phone has no
  // voice for its language, the last one, kept until the next is ready.
  const [lastReply, setLastReply] = useState('');
  if (state.reply && state.reply !== lastReply) setLastReply(state.reply);
  const cardText = state.phase === 'speaking' ? state.reply : state.muted ? lastReply : '';
  const words = wordsWithStarts(cardText);
  const karaoke = state.phase === 'speaking' && !state.muted;

  const phaseRef = useRef(state.phase);
  const startsRef = useRef(words);
  const karaokeRef = useRef(karaoke);
  useEffect(() => {
    phaseRef.current = state.phase;
    startsRef.current = words;
    karaokeRef.current = karaoke;
  });

  // The one loop: ribbons (or the meter), and the words of the answer.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? null;
    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      if (!canvas) return;
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width;
      h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    };
    resize();
    const ro = typeof ResizeObserver === 'function' && canvas ? new ResizeObserver(resize) : null;
    if (ro && canvas) ro.observe(canvas);
    else window.addEventListener('resize', resize);

    const t0 = performance.now();
    let level = 0;
    let mix = STILL_MIX;
    let lit = -1;
    let litIn: HTMLElement | null = null;
    let raf = 0;
    // Nothing to draw for while the page is hidden (the conversation stops then too).
    const onVisibility = () => {
      cancelAnimationFrame(raf);
      raf = document.visibilityState === 'hidden' ? 0 : requestAnimationFrame(frame);
    };
    const frame = (now: number) => {
      const t = (now - t0) / 1000;
      const phase = phaseRef.current;
      level = smoothLevel(level, levelTarget(phase, live, now, t));
      mix = blendMix(mix, phase);
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawRibbons(ctx, w, h, t, mix, level);
      }
      if (meterRef.current) meterRef.current.style.transform = `scaleX(${(0.04 + level * 0.96).toFixed(3)})`;

      const answer = answerRef.current;
      if (answer) {
        // Words light as they are spoken, where the voice reports its words.
        const on = karaokeRef.current && live.wordAt > 0;
        answer.classList.toggle('is-karaoke', on);
        const n = on ? wordsSpoken(startsRef.current, live.spokenTo) : -1;
        if (n !== lit || answer !== litIn) {
          litIn = answer;
          lit = n;
          const spans = answer.children;
          for (let i = 0; i < spans.length; i++) spans[i].classList.toggle('on', i < n);
          const current = spans[n - 1] as HTMLElement | undefined;
          const card = answer.parentElement;
          if (current && card && current.offsetTop + current.offsetHeight > card.scrollTop + card.clientHeight) {
            card.scrollTop = current.offsetTop - card.clientHeight / 2;
          }
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [live, reduced]);

  const heard = state.phase === 'listening' ? state.partial : state.question;
  const heardWords = heard ? heard.split(/\s+/).filter(Boolean) : [];
  const muted = state.muted ? voiceLanguage(state.muted).name : null;

  const stage = (
    <div
      ref={rootRef}
      className={`fx-voice is-${state.phase}${reduced ? ' is-reduced' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={hintId}
      onClick={(e) => {
        // Tap anywhere stops, except on the controls that do something else.
        if ((e.target as Element).closest('select, label')) return;
        stop('user');
      }}
    >
      <style>{STAGE_STYLES}</style>
      <div className="fx-voice-scrim" aria-hidden="true" />
      {reduced ? (
        <div className="fx-voice-still" aria-hidden="true">
          <span className="fx-voice-meter"><span ref={meterRef} /></span>
        </div>
      ) : (
        <canvas ref={canvasRef} className="fx-voice-canvas" aria-hidden="true" />
      )}

      <div className="fx-voice-top">
        <VoiceLangSelect voice={voice} id={id} className="fx-voice-lang" />
        <button ref={closeRef} type="button" className="fx-voice-close" aria-label="Stop talking">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
            strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <p className="fx-voice-chip" role="status">
        <i aria-hidden="true" />
        <span>{CHIP[state.phase]}</span>
      </p>

      <h2 id={titleId} className="fx-voice-title">Ask FinatriX</h2>

      <p className="fx-voice-tx" lang={lang}>
        {heardWords.length
          ? heardWords.map((word, i) => <span key={i} className="w">{word} </span>)
          : <span className="ph">Ask about your money</span>}
      </p>

      {cardText && (
        <div className="fx-voice-ans">
          <small>FinatriX</small>
          <p ref={answerRef} className="fx-voice-words">
            {words.map((wd, i) => <span key={`${i}-${wd.start}`} className="w">{wd.word} </span>)}
          </p>
          {muted && <p className="fx-voice-note">This phone has no {muted} voice, so the answer stays on screen.</p>}
        </div>
      )}

      <div className="fx-voice-foot" id={hintId}>
        <p>Tap anywhere to stop, or say “stop”.</p>
        <p className="fx-voice-note">Your phone or browser’s speech service turns your voice into text. FinatriX never receives the audio.</p>
      </div>
    </div>
  );

  return createPortal(stage, document.body);
}

/*
 * Always dark, by design, in both themes, so the colours are literal. The
 * display face falls back to the app's own font where Space Grotesk is absent.
 */
const STAGE_STYLES = `
.fx-voice{position:fixed;inset:0;z-index:calc(var(--z-panel,400) + 2);overflow:hidden;color:#fff;color-scheme:dark;
  background:rgba(7,7,10,.45);-webkit-backdrop-filter:blur(9px);backdrop-filter:blur(9px);
  font-family:'Geist',system-ui,-apple-system,sans-serif;-webkit-tap-highlight-color:transparent;
  animation:fxVoiceIn .32s ease-out backwards;}
.fx-voice-scrim{position:absolute;inset:0;background:radial-gradient(120% 80% at 50% 40%,rgba(7,7,10,.5),rgba(7,7,10,.93));}
.fx-voice-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;}
.fx-voice-top{position:absolute;top:calc(env(safe-area-inset-top,0px) + 8px);left:max(12px,env(safe-area-inset-left,0px));
  right:max(12px,env(safe-area-inset-right,0px));display:flex;justify-content:space-between;align-items:center;gap:12px;z-index:2;}
.fx-voice-lang{min-height:44px;max-width:min(60vw,260px);padding:0 14px;border-radius:999px;border:1px solid rgba(255,255,255,.18);
  background:rgba(255,255,255,.06);color:rgba(255,255,255,.88);font:inherit;font-size:max(16px,var(--field-min-fs));text-overflow:ellipsis;}
.fx-voice-close{width:44px;height:44px;flex-shrink:0;display:grid;place-items:center;border-radius:50%;border:1px solid rgba(255,255,255,.18);
  background:rgba(255,255,255,.08);color:#fff;cursor:pointer;padding:0;}
.fx-voice-lang:focus-visible,.fx-voice-close:focus-visible{outline:2px solid #E2B654;outline-offset:2px;}
.fx-voice-chip{position:absolute;top:calc(env(safe-area-inset-top,0px) + 62px);left:50%;transform:translateX(-50%);margin:0;
  display:flex;gap:7px;align-items:center;padding:6px 12px;border-radius:999px;background:rgba(255,255,255,.08);
  font-size:13px;font-weight:500;color:rgba(255,255,255,.85);white-space:nowrap;z-index:2;}
.fx-voice-chip i{width:7px;height:7px;border-radius:50%;background:#E2B654;box-shadow:0 0 8px #E2B654;}
.fx-voice-title{position:absolute;top:30%;left:16px;right:16px;margin:0;text-align:center;z-index:2;
  font:700 40px/1.1 'Space Grotesk','Geist',system-ui,sans-serif;letter-spacing:-.02em;
  background:linear-gradient(90deg,#F7DC92,#E2B654 40%,#FFF4DA 60%,#C8841A);-webkit-background-clip:text;background-clip:text;color:transparent;
  transition:opacity .4s;}
.fx-voice.is-speaking .fx-voice-title{opacity:0;}
.fx-voice-tx{position:absolute;left:max(26px,calc(50% - 280px));right:max(26px,calc(50% - 280px));top:44%;margin:0;text-align:center;z-index:2;
  font:600 22px/1.3 'Space Grotesk','Geist',system-ui,sans-serif;letter-spacing:-.01em;overflow-wrap:anywhere;
  transition:opacity .5s,transform .5s,top .5s;}
.fx-voice-tx .ph{color:rgba(255,255,255,.42);font-weight:500;}
.fx-voice-tx .w{animation:fxVoiceWord .35s ease-out backwards;}
.fx-voice.is-speaking .fx-voice-tx,.fx-voice.is-thinking .fx-voice-tx{opacity:.5;transform:translateY(-8px) scale(.94);}
.fx-voice.is-speaking .fx-voice-tx{top:22%;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}
.fx-voice-ans{position:absolute;left:max(16px,calc(50% - 280px));right:max(16px,calc(50% - 280px));
  bottom:calc(196px + env(safe-area-inset-bottom,0px));max-height:max(120px,calc(60dvh - 196px - env(safe-area-inset-bottom,0px)));
  overflow-y:auto;overscroll-behavior:contain;padding:14px 16px;border-radius:22px;background:rgba(30,26,18,.74);
  -webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid rgba(226,182,84,.28);z-index:2;
  animation:fxVoiceCard .5s ease-out backwards;}
.fx-voice-ans small{display:block;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#E2B654;margin-bottom:4px;}
.fx-voice-words{position:relative;margin:0;font-size:16px;line-height:1.4;overflow-wrap:anywhere;}
.fx-voice-words .w{color:#fff;transition:color .25s;}
.fx-voice-words.is-karaoke .w{color:rgba(255,255,255,.4);}
.fx-voice-words.is-karaoke .w.on{color:#fff;}
.fx-voice-ans .fx-voice-note{margin:8px 0 0;max-width:none;}
.fx-voice-foot{position:absolute;left:16px;right:16px;bottom:max(20px,calc(env(safe-area-inset-bottom,0px) + 8px));text-align:center;z-index:2;}
.fx-voice-foot p{margin:0;font-size:13px;color:rgba(255,255,255,.6);}
.fx-voice-note{font-size:11px;line-height:1.45;color:rgba(255,255,255,.5);margin:4px auto 0;max-width:40ch;}
.fx-voice-still{position:absolute;left:0;right:0;bottom:0;height:300px;display:grid;place-items:center;pointer-events:none;
  background:radial-gradient(60% 50% at 50% 100%,rgba(226,182,84,.32),rgba(226,182,84,0) 70%);}
.fx-voice-meter{display:block;width:160px;height:4px;border-radius:2px;background:rgba(255,255,255,.14);overflow:hidden;}
.fx-voice-meter span{display:block;height:100%;background:#E2B654;transform-origin:left center;transform:scaleX(.04);}
.fx-voice .fx-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  .fx-voice{background:rgba(7,7,10,.9);}
  .fx-voice-ans{background:rgba(30,26,18,.96);}
}
@keyframes fxVoiceIn{from{opacity:0}}
@keyframes fxVoiceWord{from{opacity:0;filter:blur(5px)}}
@keyframes fxVoiceCard{from{opacity:0;transform:translateY(14px)}}
.fx-voice.is-reduced,.fx-voice.is-reduced *{animation:none!important;transition:none!important;}
.fx-voice.is-reduced .fx-voice-tx{transform:none;}
@media (prefers-reduced-motion: reduce){.fx-voice,.fx-voice *{animation:none!important;transition:none!important;}}
`;
