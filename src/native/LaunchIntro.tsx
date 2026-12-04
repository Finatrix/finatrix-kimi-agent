import { useEffect, useRef, useState } from 'react';
import { BrandLogo } from '../components/BrandLogo';
import { INTRO_FADE_MS, scheduleIntroEnd, shouldPlayIntro } from './introTiming';
import './launchIntro.css';

/**
 * The branded launch intro of the installed apps: the mark and a gold ribbon
 * sweep on the same near-black as the native splash, playing while the app
 * boots. Decorative only (`aria-hidden`, no focus), and a tap skips it. It
 * renders nothing on the website and nothing on a resume. See introTiming.ts
 * for when it plays and ends.
 */
export default function LaunchIntro() {
  // Decided once, at the first render: a later change (the lock switched on)
  // must not start or stop an intro that is already underway.
  const [phase, setPhase] = useState<'off' | 'playing' | 'leaving'>(() => (shouldPlayIntro() ? 'playing' : 'off'));
  const skipRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (phase !== 'playing') return;
    const schedule = scheduleIntroEnd(() => setPhase('leaving'));
    skipRef.current = schedule.skip;
    return schedule.cancel;
  }, [phase]);

  useEffect(() => {
    if (phase !== 'leaving') return;
    const t = setTimeout(() => setPhase('off'), INTRO_FADE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === 'off') return null;
  return (
    <div
      className="fx-intro"
      data-leaving={phase === 'leaving' ? '' : undefined}
      aria-hidden="true"
      onPointerDown={() => skipRef.current()}
    >
      <div className="fx-intro__stage">
        <BrandLogo size={96} className="fx-intro__mark" />
        <svg className="fx-intro__ribbon" viewBox="0 0 240 40" focusable="false">
          <path pathLength="1" d="M4 22 C 40 2, 70 38, 120 20 S 200 6, 236 18" />
        </svg>
        <span className="fx-intro__word">FinatriX</span>
      </div>
    </div>
  );
}
