import type { Page } from '@playwright/test';
import { loadEnv } from 'vite';

/**
 * Scripted speech for the voice specs (ai-voice, ai-voice-stage). The
 * browser's speech features are replaced with stand-ins, because a test cannot
 * speak into a microphone: recognisers wait for the test to `say` something,
 * and speaking records the text. Entirely synthetic account; every backend
 * request is intercepted, and the AI itself is offline (503).
 *
 * `holdSpeech` keeps each reply "being read aloud" until the test calls
 * `finishSpeaking`, and `speakWord` reports a word boundary the way a real
 * voice does, so the answer card can be checked mid-sentence.
 */

export const backend = loadEnv('production', process.cwd(), 'VITE_').VITE_SUPABASE_URL;
const uid = '00000000-0000-4000-8000-000000000001';

declare global {
  interface Window {
    __voice: { spoken: string[]; held: Array<{ text: string; onend?: () => void; onboundary?: (e: unknown) => void }>; recs: Array<{ lang: string; onresult?: (e: unknown) => void; onerror?: (e: unknown) => void; onend?: () => void }> };
  }
}

export async function signIn(page: Page, { holdSpeech = false }: { holdSpeech?: boolean } = {}) {
  const user = { id: uid, aud: 'authenticated', role: 'authenticated', email: 'synthetic@example.invalid', email_confirmed_at: '2025-01-01T00:00:00Z', created_at: '2025-01-01T00:00:00Z', app_metadata: { provider: 'email' }, user_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const token = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ sub: uid, exp: expires, role: 'authenticated' })).toString('base64url')}.synthetic-signature`;
  const calls = { ai: 0 };
  await page.route(`${backend}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/functions/v1/careers-ai')) {
      calls.ai += 1;
      await route.fulfill({ status: 503, json: { error: 'AI deliberately offline in this test' } });
    } else if (path.includes('/auth/v1/user')) await route.fulfill({ json: user });
    else if (path.includes('/rest/v1/tool_data')) await route.fulfill({ json: { data: {} } });
    else await route.fulfill({ json: [] });
  });
  await page.addInitScript(({ backend, user, token, expires, holdSpeech }) => {
    const key = `sb-${new URL(backend).hostname.split('.')[0]}-auth-token`;
    localStorage.setItem(key, JSON.stringify({ access_token: token, refresh_token: 'synthetic-refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer', user }));
    localStorage.setItem('fx_has_session', '1');
    localStorage.setItem('fx_voice_lang', 'en-IN');

    // Scripted speech: recognisers wait for the test to "say" something, and
    // speaking records the text and finishes at once.
    window.__voice = { spoken: [], held: [], recs: [] };
    class FakeRecognition {
      lang = '';
      onresult?: (e: unknown) => void;
      onerror?: (e: unknown) => void;
      onend?: () => void;
      constructor() { window.__voice.recs.push(this); }
      start() {}
      abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); }
    }
    // defineProperty, not assignment: WebKit's own webkitSpeechRecognition is read-only.
    const stub = (name: string, value: unknown) => Object.defineProperty(window, name, { configurable: true, writable: true, value });
    stub('SpeechRecognition', FakeRecognition);
    stub('webkitSpeechRecognition', FakeRecognition);
    class FakeUtterance { text: string; voice: unknown = null; lang = ''; onend?: () => void; onerror?: (e: unknown) => void; onboundary?: (e: unknown) => void; constructor(t: string) { this.text = t; } }
    stub('SpeechSynthesisUtterance', FakeUtterance);
    const voices = [{ lang: 'en-IN', name: 'Scripted', localService: true, default: true, voiceURI: 'scripted' }];
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => voices,
        speak(u: FakeUtterance) {
          if (u.text) window.__voice.spoken.push(u.text);
          if (holdSpeech) window.__voice.held.push(u);
          else setTimeout(() => u.onend?.(), 5);
        },
        cancel() {
          const held = window.__voice.held.splice(0);
          held.forEach((u) => u.onerror?.({ error: 'interrupted' }));
        },
        addEventListener() {},
        removeEventListener() {},
      },
    });
  }, { backend, user, token, expires, holdSpeech });
  return calls;
}

export const say = (page: Page, text: string) => page.evaluate((t) => {
  const r = window.__voice.recs[window.__voice.recs.length - 1];
  r.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: t } } } });
  r.onend?.();
}, text);

export const pause = (page: Page) => page.evaluate(() => {
  const r = window.__voice.recs[window.__voice.recs.length - 1];
  r.onerror?.({ error: 'no-speech' });
  r.onend?.();
});


/** The voice reaches the word starting at `charIndex` of the first piece of the reply being read. */
export const speakWord = (page: Page, charIndex: number) => page.evaluate((i) => {
  window.__voice.held[0]?.onboundary?.({ name: 'word', charIndex: i });
}, charIndex);

/** The reply being read aloud comes to its end. */
export const finishSpeaking = (page: Page) => page.evaluate(() => {
  window.__voice.held.splice(0).forEach((u) => u.onend?.());
});
