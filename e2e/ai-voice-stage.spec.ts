import type { Locator, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './support/fixtures';
import { backend, finishSpeaking, say, signIn, speakWord } from './support/voice';

/**
 * F1, the full-screen voice mode ("Ribbon Wave"), in real browsers with
 * scripted speech (support/voice.ts): the states and their announcements,
 * words as they are heard, the answer card lighting word by word as it is read
 * aloud, and every way out (a tap anywhere, the close button, Back, Escape)
 * leaving the chat open. On desktop Chromium the ribbons are also measured
 * against a fake microphone, quiet and then loud.
 */

test.use({ serviceWorkers: 'block' });

const press = (target: Locator, touch: boolean) => (touch ? target.tap() : target.click());

async function openVoice(page: Page, touch: boolean) {
  await page.goto('/tools/dashboard?help=setup');
  const chat = page.getByRole('dialog', { name: 'FinatriX AI' });
  const mic = chat.getByRole('button', { name: 'Talk hands-free' });
  await press(mic, touch);
  const stage = page.getByRole('dialog', { name: 'Ask FinatriX' });
  await expect(stage.getByRole('status')).toHaveText('Listening');
  return { chat, mic, stage };
}

/** What the recogniser has heard so far, not yet final. */
const hearSoFar = (page: Page, text: string) => page.evaluate((t) => {
  const r = window.__voice.recs[window.__voice.recs.length - 1];
  r.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: false, length: 1, 0: { transcript: t } } } });
}, text);

test.describe('full-screen voice mode', () => {
  test.skip(!backend, 'This browser fixture requires a configured client URL.');

  test('listens, shows the words, reads the answer word by word, and a tap stops it', async ({ page, hasTouch }, testInfo) => {
    await signIn(page, { holdSpeech: true });
    await page.addInitScript(() => localStorage.setItem('fx_ai_consent', '1'));
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { chat, mic, stage } = await openVoice(page, hasTouch);

    // The screen: title, placeholder, ribbons, a named close button, and the chat behind out of reach.
    await expect(stage.getByRole('heading', { name: 'Ask FinatriX' })).toBeVisible();
    await expect(stage.getByText('Ask about your money')).toBeVisible();
    await expect(stage.getByText('Tap anywhere to stop', { exact: false })).toBeVisible();
    await expect(stage.locator('canvas')).toHaveCount(1);
    const close = stage.getByRole('button', { name: 'Stop talking' });
    await expect(close).toBeFocused();
    const box = await close.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44).toBe(true);
    const fontSize = await stage.getByLabel('Language you speak').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(16);
    expect(await mic.evaluate((el) => el.closest('[inert]') !== null)).toBe(true);
    expect(await page.evaluate(() => document.body.textContent?.toLowerCase().includes('siri'))).toBe(false);

    // Words appear as they are heard.
    await hearSoFar(page, 'How do I');
    await expect(stage.locator('.fx-voice-tx')).toHaveText('How do I');
    await page.screenshot({ path: testInfo.outputPath('voice-stage-listening.png') });

    // The answer is read aloud in a card, each word lighting as the voice reaches it.
    await say(page, 'How do I import expenses?');
    await expect(stage.getByRole('status')).toHaveText('Answering');
    const card = stage.locator('.fx-voice-ans');
    await expect(card).toContainText('FinatriX');
    await expect(card).toContainText('Open Expenses and choose Import statement.');
    await speakWord(page, 0);
    await speakWord(page, 5);
    await expect(card.locator('.fx-voice-words')).toHaveClass(/is-karaoke/);
    await expect(card.locator('.w.on')).toHaveCount(2);
    await expect(card.locator('.w').nth(2)).not.toHaveClass(/\bon\b/);
    await expect(page.getByRole('toolbar', { name: /keys|Keyboard/ })).toHaveCount(0);
    const accessibility = await new AxeBuilder({ page }).include('.fx-voice').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(accessibility.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('voice-stage-answering.png') });

    // A tap anywhere interrupts the voice and closes the screen; the chat stays, with the turn in it.
    await press(stage.getByRole('heading', { name: 'Ask FinatriX' }), hasTouch);
    await expect(stage).toHaveCount(0);
    expect(await page.evaluate(() => window.__voice.held.length)).toBe(0);
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await expect(chat.getByText('How do I import expenses?', { exact: true }).last()).toBeVisible();
    if (!hasTouch) await expect(mic).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('Back, Escape and the close button each end voice and leave the chat open', async ({ page, hasTouch }) => {
    await signIn(page, { holdSpeech: true });
    await page.addInitScript(() => localStorage.setItem('fx_ai_consent', '1'));
    const { chat, mic, stage } = await openVoice(page, hasTouch);
    const url = page.url();
    const entry = () => page.evaluate(() => (window.history.state as { fxOverlay?: number } | null)?.fxOverlay ?? 0);
    const voiceEntry = await entry();

    await page.evaluate(() => window.history.back());
    await expect(stage).toHaveCount(0);
    await expect(chat).toBeVisible();
    expect(page.url()).toBe(url);

    await press(mic, hasTouch);
    await expect(stage.getByRole('status')).toHaveText('Listening');
    await page.keyboard.press('Escape');
    await expect(stage).toHaveCount(0);
    await expect(chat).toBeVisible();

    await press(mic, hasTouch);
    await say(page, 'How do I import expenses?');
    await expect(stage.getByRole('status')).toHaveText('Answering');
    await press(stage.getByRole('button', { name: 'Stop talking' }), hasTouch);
    await expect(stage).toHaveCount(0);
    await expect(chat).toBeVisible();
    // The voice screen's own history entry is gone again, leaving the chat's on top.
    await expect.poll(entry).toBeGreaterThan(0);
    await expect.poll(entry).toBeLessThan(voiceEntry);

    // Back after all that still closes the chat, not the page behind it.
    await page.evaluate(() => window.history.back());
    await expect(chat).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe('/tools/dashboard');
  });

  test('under reduced motion, a still glow and a level meter instead of moving ribbons', async ({ page, hasTouch }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page, { holdSpeech: true });
    await page.addInitScript(() => localStorage.setItem('fx_ai_consent', '1'));
    const { stage } = await openVoice(page, hasTouch);
    await expect(stage.locator('canvas')).toHaveCount(0);
    await expect(stage.locator('.fx-voice-meter')).toBeVisible();
    await say(page, 'How do I import expenses?');
    await expect(stage.getByRole('status')).toHaveText('Answering');
    await finishSpeaking(page);
    await expect(stage.getByRole('status')).toHaveText('Listening');
  });

  test('the ribbons rise with a loud microphone and settle when it is quiet', async ({ page }, testInfo) => {
    // Desktop browsers only: on phones the apps measure the microphone natively.
    test.skip(testInfo.project.name !== 'chromium', 'The browser meter runs on desktop Chromium only.');
    await signIn(page);
    await page.addInitScript(() => {
      localStorage.setItem('fx_ai_consent', '1');
      // A fake microphone: a 220 Hz tone whose loudness the test sets.
      const query = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (d: PermissionDescriptor) =>
        (d.name === ('microphone' as PermissionName) ? Promise.resolve({ state: 'granted' } as PermissionStatus) : query(d));
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext();
        await ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const out = ctx.createMediaStreamDestination();
        osc.frequency.value = 220;
        osc.connect(gain).connect(out);
        osc.start();
        (window as unknown as { __mic: GainNode }).__mic = gain;
        return out.stream;
      };
    });
    const { stage } = await openVoice(page, false);
    await expect.poll(() => page.evaluate(() => '__mic' in window)).toBe(true);

    // How far the brightest ribbon stands above its baseline in the middle of the screen, over about a second.
    const height = () => page.evaluate(async () => {
      const canvas = document.querySelector<HTMLCanvasElement>('.fx-voice-canvas')!;
      const ctx = canvas.getContext('2d')!;
      const dpr = canvas.width / canvas.getBoundingClientRect().width;
      // 178 is BASELINE_FROM_BOTTOM in src/lib/voice/ribbon.ts.
      const base = Math.round(canvas.height - 178 * dpr);
      const x = Math.round(canvas.width / 2) - 20;
      let best = 0;
      for (let k = 0; k < 12; k++) {
        await new Promise((r) => setTimeout(r, 80));
        const top = base - Math.round(170 * dpr);
        const data = ctx.getImageData(x, top, 40, base - top).data;
        for (let row = 0; row < base - top; row++) {
          let lit = false;
          for (let col = 0; col < 40 && !lit; col++) lit = data[(row * 40 + col) * 4 + 3] > 40;
          if (lit) { best = Math.max(best, (base - top - row) / dpr); break; }
        }
      }
      return best;
    });

    const quiet = await height();
    await page.evaluate(() => { (window as unknown as { __mic: GainNode }).__mic.gain.value = 0.5; });
    await expect.poll(height, { timeout: 5000 }).toBeGreaterThan(quiet + 20);
    await expect(stage.getByRole('status')).toHaveText('Listening');
  });
});
