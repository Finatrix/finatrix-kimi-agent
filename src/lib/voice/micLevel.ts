/**
 * The microphone's loudness in a browser, for the voice screen's ribbons: a
 * Web Audio analyser on the microphone, read about 30 times a second. The
 * browser's own recogniser does the listening; this only measures how loud.
 * Nothing is recorded, kept or sent.
 *
 * It stays off, and the screen moves on its own, wherever it could get in the
 * way of listening:
 *  - unless the page already has the microphone, so it never adds a prompt;
 *  - on phones and tablets (iPhone, iPad, Android), where a second capture
 *    can cut the recogniser off or leave it hearing nothing. The apps there
 *    get the level from the FxVoice plugin instead.
 */
import { levelFromRms } from './ribbon';

function isMobileBrowser(): boolean {
  const nav = navigator as Navigator & { maxTouchPoints?: number };
  return /iP(hone|ad|od)|Android/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1);
}

async function micAlreadyAllowed(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
    return status?.state === 'granted';
  } catch {
    return false;
  }
}

/** Starts measuring; the returned function stops it and lets go of the microphone. */
export function startMicLevel(onLevel: (level: number) => void): () => void {
  let stopped = false;
  let release = () => {};

  void (async () => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx || !navigator.mediaDevices?.getUserMedia || isMobileBrowser()) return;
      if (!(await micAlreadyAllowed()) || stopped) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
      if (stopped) { stopTracks(); return; }
      const ctx = new Ctx();
      release = () => { stopTracks(); void ctx.close().catch(() => {}); };
      await ctx.resume().catch(() => {});
      // A context the browser will not start measures nothing: report nothing
      // rather than a flat zero, so the screen keeps its own motion.
      if (stopped || ctx.state !== 'running') { release(); release = () => {}; return; }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        onLevel(levelFromRms(Math.sqrt(sum / samples.length)));
      }, 33);
      const closeCtx = release;
      release = () => { clearInterval(timer); closeCtx(); };
    } catch {
      release();
      release = () => {};
    }
  })();

  return () => {
    stopped = true;
    release();
    release = () => {};
  };
}
