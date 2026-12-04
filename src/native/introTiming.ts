import { isNativeApp } from './platform';
import { isAppLockOn } from './appLock/setting';

/** The intro never ends sooner than this, so the brand moment is readable. */
export const INTRO_MIN_MS = 1200;
/** The intro never lasts longer than this, however slow the app is to be ready. */
export const INTRO_MAX_MS = 2000;
/** Length of the closing fade. The intro is gone this long after it is told to end. */
export const INTRO_FADE_MS = 280;

/** Same notion of "the first screen is up" that hides the native splash. */
export const APP_READY_SELECTOR = '.fx-tools, main, #main, [data-app-ready]';

export function isAppPainted(): boolean {
  return typeof document !== 'undefined' && document.querySelector(APP_READY_SELECTOR) !== null;
}

/**
 * Whether this launch plays the intro. Only on a cold start of the installed
 * apps (the component mounts once per process, so a resume never reaches
 * here), never under reduced motion, never when the app lock is on (its screen
 * comes first), and never when the app was started in the background.
 */
export function shouldPlayIntro(): boolean {
  if (!isNativeApp()) return false;
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.visibilityState === 'hidden') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  if (isAppLockOn()) return false;
  return true;
}

/**
 * Time the intro's end at `max(app ready, INTRO_MIN_MS)`, capped at
 * INTRO_MAX_MS, measured from `startedAt`. Calls `onEnd` once. It never waits
 * for anything beyond readiness plus the minimum, so the intro cannot hold the
 * app back; `skip()` ends it at once. Returns a cancel function.
 */
export function scheduleIntroEnd(
  onEnd: () => void,
  {
    ready = isAppPainted,
    now = () => performance.now(),
    startedAt,
  }: { ready?: () => boolean; now?: () => number; startedAt?: number } = {},
): { cancel: () => void; skip: () => void } {
  const t0 = startedAt ?? now();
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => {
    if (done) return;
    done = true;
    if (timer !== undefined) clearTimeout(timer);
    onEnd();
  };
  const check = () => {
    if (done) return;
    const elapsed = now() - t0;
    if (elapsed >= INTRO_MAX_MS || (elapsed >= INTRO_MIN_MS && ready())) return end();
    // Poll fast enough to land within a frame or two of the target.
    const next = elapsed < INTRO_MIN_MS ? INTRO_MIN_MS - elapsed : 50;
    timer = setTimeout(check, Math.min(next, INTRO_MAX_MS - elapsed));
  };
  check();
  return {
    cancel: () => {
      done = true;
      if (timer !== undefined) clearTimeout(timer);
    },
    skip: end,
  };
}
