import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { VoiceControls } from '../../lib/voice/useVoiceConversation';
import type { VoicePhase } from '../../lib/voice/conversation';
import { voiceLanguage } from '../../lib/voice/languages';
import {
  BASELINE_FROM_BOTTOM, GOLD, RIBBONS, STILL_MIX, TEAL, WARM_WHITE,
  blendMix, glowStrength, levelTarget, ribbonAmp, ribbonY, rgba, smoothLevel, wordsSpoken, wordsWithStarts,
  type PhaseMix, type Rgb,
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

/** Ribbon samples every this many CSS pixels across the screen. */
const STEP = 3;
/**
 * The bloom is drawn this many times smaller, then stretched back up in two
 * steps (through a canvas MID_SCALE times smaller): a cheap soft blur with no
 * filter, and two steps keep a single big stretch's blocky edges away.
 */
const BLOOM_SCALE = 12;
const MID_SCALE = 3;

interface Bloom { small: CanvasRenderingContext2D; mid: CanvasRenderingContext2D }

function newBloom(): Bloom | null {
  const small = document.createElement('canvas').getContext('2d');
  const mid = document.createElement('canvas').getContext('2d');
  return small && mid ? { small, mid } : null;
}

/** One ribbon's lens: its wave above the baseline, mirrored a little shorter below. */
function traceRibbon(ctx: CanvasRenderingContext2D, base: number, ys: Float32Array, n: number, lift = 1): void {
  ctx.beginPath();
  ctx.moveTo(0, base);
  for (let i = 0; i < n; i++) ctx.lineTo(i * STEP, base - ys[i] * lift);
  for (let i = n - 1; i >= 0; i--) ctx.lineTo(i * STEP, base + ys[i] * 0.85 * lift);
  ctx.closePath();
}

/** A colour that fades in from both sides of the screen to `peak` in the middle. */
function across(ctx: CanvasRenderingContext2D, w: number, colour: Rgb, peak: number): CanvasGradient {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, rgba(colour, 0));
  g.addColorStop(0.22, rgba(colour, peak * 0.25));
  g.addColorStop(0.5, rgba(colour, peak));
  g.addColorStop(0.78, rgba(colour, peak * 0.25));
  g.addColorStop(1, rgba(colour, 0));
  return g;
}

/**
 * One frame of ribbons: a soft bloom, the four ribbons with a bright crest
 * each, and the warm line they rise from. Colours are literal because canvas
 * cannot read CSS variables.
 */
function drawRibbons(
  ctx: CanvasRenderingContext2D, bloom: Bloom | null, samples: Float32Array[],
  w: number, h: number, t: number, mix: PhaseMix, level: number,
): void {
  ctx.clearRect(0, 0, w, h);

  // The screen edge glows while listening: a wide faint stroke under a fine one (no shadow blur).
  const edge = 0.32 * mix.listening;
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
    ctx.beginPath();
    // Phone screens have rounded corners; a desktop window does not.
    const r = w < 600 ? 44 : 0;
    if (typeof ctx.roundRect === 'function') ctx.roundRect(1.5, 1.5, w - 3, h - 3, r);
    else ctx.rect(1.5, 1.5, w - 3, h - 3);
    ctx.globalAlpha = 0.3;
    ctx.lineWidth = 12;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  const base = h - BASELINE_FROM_BOTTOM;
  const think = mix.thinking;
  const n = Math.floor(w / STEP) + 1;
  RIBBONS.forEach((ribbon, k) => {
    const amp = ribbonAmp(level, think, t, ribbon);
    const ys = samples[k];
    for (let i = 0; i < n; i++) ys[i] = Math.abs(ribbonY(i * STEP, w, t, amp, think, ribbon));
  });

  // Bloom: the ribbons again, a little fuller, drawn small and stretched back up.
  if (bloom) {
    const { small, mid } = bloom;
    small.setTransform(1, 0, 0, 1, 0, 0);
    small.clearRect(0, 0, small.canvas.width, small.canvas.height);
    small.setTransform(1 / BLOOM_SCALE, 0, 0, 1 / BLOOM_SCALE, 0, 0);
    small.globalCompositeOperation = 'lighter';
    RIBBONS.forEach((ribbon, k) => {
      traceRibbon(small, base, samples[k], n, 1.15);
      small.fillStyle = across(small, w, ribbon.colour, 0.55);
      small.fill();
    });
    mid.clearRect(0, 0, mid.canvas.width, mid.canvas.height);
    mid.imageSmoothingEnabled = true;
    mid.drawImage(small.canvas, 0, 0, mid.canvas.width, mid.canvas.height);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalAlpha = 0.75;
    ctx.drawImage(mid.canvas, 0, 0, mid.canvas.width * MID_SCALE, mid.canvas.height * MID_SCALE);
    ctx.restore();
  }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  RIBBONS.forEach((ribbon, k) => {
    const ys = samples[k];
    traceRibbon(ctx, base, ys, n);
    ctx.fillStyle = across(ctx, w, ribbon.colour, 0.42);
    ctx.fill();
    // A bright crest along the top edge gives each ribbon a silky edge.
    ctx.beginPath();
    ctx.moveTo(0, base);
    for (let i = 0; i < n; i++) ctx.lineTo(i * STEP, base - ys[i]);
    ctx.strokeStyle = across(ctx, w, ribbon.colour, 0.9);
    ctx.lineWidth = 1.25;
    ctx.stroke();
  });
  ctx.fillStyle = across(ctx, w, WARM_WHITE, 0.22);
  ctx.fillRect(0, base - 3, w, 6);
  ctx.fillStyle = across(ctx, w, WARM_WHITE, 0.95);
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
  const glowRef = useRef<HTMLDivElement>(null);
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
        // Focus stays on this screen's controls and the answer card; everything behind is inert.
        const items = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('select, button, [tabindex="0"]') ?? []);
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
    // The bloom's canvases are never on the page.
    const bloom = ctx ? newBloom() : null;
    let samples: Float32Array[] = [];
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
      if (bloom) {
        bloom.small.canvas.width = Math.max(1, Math.ceil(w / BLOOM_SCALE));
        bloom.small.canvas.height = Math.max(1, Math.ceil(h / BLOOM_SCALE));
        bloom.mid.canvas.width = Math.max(1, Math.ceil(w / MID_SCALE));
        bloom.mid.canvas.height = Math.max(1, Math.ceil(h / MID_SCALE));
      }
      samples = RIBBONS.map(() => new Float32Array(Math.floor(w / STEP) + 1));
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
        drawRibbons(ctx, bloom, samples, w, h, t, mix, level);
      }
      if (meterRef.current) meterRef.current.style.transform = `scaleX(${(0.04 + level * 0.96).toFixed(3)})`;
      // The warm light under the ribbons swells with them: opacity and scale only, so it stays on the compositor.
      const glow = glowRef.current;
      if (glow && ctx) {
        const g = glowStrength(level, mix.thinking, t);
        glow.style.opacity = (0.55 + 0.45 * g).toFixed(3);
        glow.style.transform = `scale(${(0.8 + 0.4 * g).toFixed(3)})`;
      }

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
      className={`fx-tools fx-scope fx-voice is-${state.phase}${reduced ? ' is-reduced' : ''}`}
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
      <div ref={glowRef} className="fx-voice-glow" aria-hidden="true" />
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
        <span key={state.phase}>{CHIP[state.phase]}</span>
      </p>

      <div className="fx-voice-halo" aria-hidden="true" />
      <h2 id={titleId} className="fx-voice-title">Ask FinatriX</h2>

      <p className="fx-voice-tx" lang={lang}>
        {heardWords.length
          ? heardWords.map((word, i) => <span key={i} className="w">{word} </span>)
          : <span className="ph">Ask about your money</span>}
      </p>

      {cardText && (
        // Focusable so a keyboard can scroll a long answer.
        <div className="fx-voice-ans" role="region" aria-label="Answer" tabIndex={0}>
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
 * Always dark, by design, in both themes, so the colours are literal: a deep
 * night backdrop (the page behind dimmed and blurred to a hint), a vignette,
 * and warm light rising from the ribbons. The display face falls back to the
 * app's own font where Space Grotesk is absent. 178px is BASELINE_FROM_BOTTOM
 * in ribbon.ts, where the ribbons and their light sit. The root is also a
 * portal root (.fx-tools.fx-scope), so it is styled as .fx-tools.fx-voice to
 * win over the tools shell's own background, colour and position.
 */
const STAGE_STYLES = `
.fx-tools.fx-voice{position:fixed;inset:0;z-index:calc(var(--z-panel,400) + 2);overflow:hidden;color:#fff;color-scheme:dark;
  background:rgba(7,7,10,.84);-webkit-backdrop-filter:blur(18px) brightness(.5) saturate(1.15);backdrop-filter:blur(18px) brightness(.5) saturate(1.15);
  font-family:'Geist',system-ui,-apple-system,sans-serif;-webkit-tap-highlight-color:transparent;
  animation:fxVoiceIn .4s cubic-bezier(.2,.8,.2,1) backwards;}
.fx-voice-scrim{position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(140% 95% at 50% 40%,rgba(7,7,10,.15),rgba(5,5,8,.62) 62%,rgba(2,2,4,.94)),
    linear-gradient(180deg,rgba(2,2,4,.55),rgba(2,2,4,0) 22%,rgba(2,2,4,0) 70%,rgba(2,2,4,.5));}
.fx-voice-glow{position:absolute;left:-30%;right:-30%;bottom:0;height:100%;pointer-events:none;opacity:.7;
  transform-origin:50% calc(100% - 178px);will-change:transform,opacity;
  background:radial-gradient(42% 30% at 50% calc(100% - 178px),rgba(255,244,218,.2),rgba(226,182,84,.18) 30%,rgba(200,132,26,.08) 60%,rgba(200,132,26,0) 100%),
    radial-gradient(70% 58% at 50% calc(100% - 150px),rgba(226,182,84,.16),rgba(200,132,26,.05) 55%,rgba(200,132,26,0) 100%);}
.fx-voice-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;}
.fx-voice-top{position:absolute;top:calc(env(safe-area-inset-top,0px) + 8px);left:max(12px,env(safe-area-inset-left,0px));
  right:max(12px,env(safe-area-inset-right,0px));display:flex;justify-content:space-between;align-items:center;gap:12px;z-index:2;}
.fx-voice-lang,.fx-voice-close{border:1px solid rgba(255,255,255,.14);
  background:linear-gradient(180deg,rgba(255,255,255,.11),rgba(255,255,255,.04));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 6px 18px rgba(0,0,0,.35);}
.fx-voice-lang{min-height:44px;max-width:min(60vw,260px);padding:0 14px;border-radius:999px;
  color:rgba(255,255,255,.9);font:inherit;font-size:max(16px,var(--field-min-fs));text-overflow:ellipsis;}
.fx-voice-lang option{background:#16151A;color:#fff;}
.fx-voice-close{width:44px;height:44px;flex-shrink:0;display:grid;place-items:center;border-radius:50%;color:#fff;cursor:pointer;padding:0;}
.fx-voice-lang:focus-visible,.fx-voice-close:focus-visible,.fx-voice-ans:focus-visible{outline:2px solid #E2B654;outline-offset:2px;}
.fx-voice-chip{position:absolute;top:calc(env(safe-area-inset-top,0px) + 62px);left:50%;transform:translateX(-50%);margin:0;
  display:flex;gap:8px;align-items:center;padding:6px 13px 6px 11px;border-radius:999px;
  background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,.05));border:1px solid rgba(255,255,255,.12);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 8px 24px rgba(0,0,0,.4),0 0 28px rgba(226,182,84,.14);
  font-size:13px;font-weight:500;color:rgba(255,255,255,.9);white-space:nowrap;z-index:2;}
.fx-voice-chip span{animation:fxVoiceChip .35s ease-out backwards;}
.fx-voice-chip i{position:relative;width:7px;height:7px;border-radius:50%;background:#E2B654;box-shadow:0 0 6px #E2B654,0 0 14px rgba(226,182,84,.6);}
.fx-voice-chip i::after{content:'';position:absolute;inset:0;border-radius:50%;background:#E2B654;opacity:0;}
.fx-voice.is-listening .fx-voice-chip i::after{animation:fxVoiceRing 1.8s ease-out infinite;}
.fx-voice.is-thinking .fx-voice-chip i{animation:fxVoiceBlink 1s ease-in-out infinite;}
.fx-voice.is-speaking .fx-voice-chip i{background:#FFF4DA;}
.fx-voice-title{position:absolute;top:30%;left:16px;right:16px;margin:0;text-align:center;z-index:2;
  font:700 40px/1.1 'Space Grotesk','Geist',system-ui,sans-serif;letter-spacing:-.02em;
  background:linear-gradient(100deg,#C8841A 0%,#E2B654 22%,#F7DC92 40%,#FFF4DA 50%,#F7DC92 60%,#E2B654 78%,#C8841A 100%);
  background-size:250% 100%;background-position:0% 50%;-webkit-background-clip:text;background-clip:text;color:transparent;
  animation:fxVoiceSheen 7s ease-in-out infinite alternate;transition:opacity .45s ease,transform .45s ease;}
.fx-voice-halo{position:absolute;top:calc(30% - 70px);left:50%;width:min(440px,112vw);height:184px;margin-left:min(-220px,-56vw);
  pointer-events:none;background:radial-gradient(closest-side,rgba(226,182,84,.15),rgba(226,182,84,.05) 55%,rgba(226,182,84,0));transition:opacity .45s ease;}
.fx-voice.is-speaking .fx-voice-title{opacity:0;transform:translateY(-10px) scale(.97);}
.fx-voice.is-speaking .fx-voice-halo{opacity:0;}
.fx-voice-tx{position:absolute;left:max(26px,calc(50% - 280px));right:max(26px,calc(50% - 280px));top:44%;margin:0;text-align:center;z-index:2;
  font:600 22px/1.3 'Space Grotesk','Geist',system-ui,sans-serif;letter-spacing:-.01em;overflow-wrap:anywhere;color:rgba(255,255,255,.96);
  text-shadow:0 2px 20px rgba(0,0,0,.6);transition:opacity .5s ease,transform .5s ease,top .5s ease;}
.fx-voice-tx .ph{color:rgba(255,255,255,.58);font-weight:500;}
.fx-voice-tx .w{animation:fxVoiceWord .35s ease-out backwards;}
.fx-voice.is-speaking .fx-voice-tx,.fx-voice.is-thinking .fx-voice-tx{opacity:.62;transform:translateY(-8px) scale(.94);}
.fx-voice.is-speaking .fx-voice-tx{top:22%;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}
.fx-voice-ans{position:absolute;left:max(16px,calc(50% - 280px));right:max(16px,calc(50% - 280px));
  bottom:calc(226px + env(safe-area-inset-bottom,0px));max-height:max(120px,calc(70dvh - 226px - env(safe-area-inset-bottom,0px)));
  overflow-y:auto;overscroll-behavior:contain;padding:15px 18px 16px;border-radius:22px;
  background:linear-gradient(180deg,rgba(46,39,26,.84),rgba(20,18,14,.9));
  -webkit-backdrop-filter:blur(18px) saturate(1.2);backdrop-filter:blur(18px) saturate(1.2);border:1px solid rgba(226,182,84,.26);
  box-shadow:inset 0 1px 0 rgba(255,244,218,.14),inset 0 -1px 0 rgba(0,0,0,.3),0 24px 48px -12px rgba(0,0,0,.7),0 0 44px -8px rgba(226,182,84,.22);
  z-index:2;animation:fxVoiceCard .55s cubic-bezier(.2,.8,.2,1) backwards;}
.fx-voice-ans small{display:block;font-size:11px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#E2B654;margin-bottom:6px;}
.fx-voice-words{position:relative;margin:0;font-size:16px;line-height:1.45;overflow-wrap:anywhere;}
.fx-voice-words .w{color:#fff;transition:color .25s;}
.fx-voice-words.is-karaoke .w{color:rgba(255,255,255,.56);}
.fx-voice-words.is-karaoke .w.on{color:#fff;}
.fx-voice-ans .fx-voice-note{margin:8px 0 0;max-width:none;}
.fx-voice-foot{position:absolute;left:16px;right:16px;bottom:max(20px,calc(env(safe-area-inset-bottom,0px) + 8px));text-align:center;z-index:2;
  text-shadow:0 1px 10px rgba(0,0,0,.8);}
.fx-voice-foot p{margin:0;font-size:13px;color:rgba(255,255,255,.7);}
.fx-voice-note{font-size:11px;line-height:1.45;color:rgba(255,255,255,.6);margin:4px auto 0;max-width:40ch;}
.fx-voice-still{position:absolute;left:0;right:0;bottom:0;height:356px;display:grid;place-items:center;pointer-events:none;}
.fx-voice-meter{display:block;width:160px;height:4px;border-radius:2px;background:rgba(255,255,255,.14);overflow:hidden;
  box-shadow:0 0 18px rgba(226,182,84,.35);}
.fx-voice-meter span{display:block;height:100%;background:linear-gradient(90deg,#C8841A,#E2B654,#FFF4DA);transform-origin:left center;transform:scaleX(.04);}
.fx-voice .fx-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){
  .fx-tools.fx-voice{background:rgba(7,7,10,.95);}
  .fx-voice-ans{background:rgba(24,21,15,.97);}
}
@keyframes fxVoiceIn{from{opacity:0}}
@keyframes fxVoiceWord{from{opacity:0;filter:blur(5px)}}
@keyframes fxVoiceCard{from{opacity:0;transform:translateY(16px) scale(.98)}}
@keyframes fxVoiceChip{from{opacity:0;transform:translateY(3px)}}
@keyframes fxVoiceRing{0%{opacity:.7;transform:scale(1)}100%{opacity:0;transform:scale(3)}}
@keyframes fxVoiceBlink{50%{opacity:.35}}
@keyframes fxVoiceSheen{to{background-position:100% 50%}}
.fx-voice.is-reduced,.fx-voice.is-reduced *,.fx-voice.is-reduced *::after{animation:none!important;transition:none!important;}
.fx-voice.is-reduced .fx-voice-tx,.fx-voice.is-reduced .fx-voice-title{transform:none;}
@media (prefers-reduced-motion: reduce){.fx-voice,.fx-voice *,.fx-voice *::after{animation:none!important;transition:none!important;}}
`;
