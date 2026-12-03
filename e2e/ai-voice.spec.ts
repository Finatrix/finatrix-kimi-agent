import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './support/fixtures';
import { backend, pause, say, signIn } from './support/voice';

/**
 * Voice in FinatriX AI, in real browsers, with scripted speech
 * (support/voice.ts): the mic sits behind the AI consent, a heard question
 * goes through the chat, the answer is read aloud, and the conversation
 * listens again and ends after a pause. The full-screen voice mode itself is
 * checked in ai-voice-stage.spec.ts.
 */

// page.route cannot stub a request that goes through the service worker.
test.use({ serviceWorkers: 'block' });

test('talks hands-free with FinatriX AI after the AI consent', async ({ page }, testInfo) => {
  test.skip(!backend, 'This browser fixture requires a configured client URL.');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const calls = await signIn(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/tools/dashboard?help=setup');
  const dialog = page.getByRole('dialog', { name: 'FinatriX AI' });
  const mic = dialog.getByRole('button', { name: 'Talk hands-free' });
  await mic.click();

  // The existing AI consent covers voice, asked before the microphone opens.
  const consent = dialog.getByRole('group', { name: 'Talk to FinatriX AI?' });
  await expect(consent).toBeVisible();
  await expect(consent).toContainText('never receives the audio');
  expect(await page.evaluate(() => window.__voice.recs.length)).toBe(0);
  await consent.getByRole('button', { name: 'Allow and start talking' }).click();

  // Listening, full screen: what it is doing, the language, and a way to stop.
  const stage = page.getByRole('dialog', { name: 'Ask FinatriX' });
  await expect(stage.getByRole('status')).toHaveText('Listening');
  await expect(stage.getByLabel('Language you speak')).toHaveValue('en-IN');
  await expect(stage.getByRole('button', { name: 'Stop talking' })).toBeVisible();
  await expect(mic).toHaveAttribute('aria-pressed', 'true');
  const accessibility = await new AxeBuilder({ page }).include('.fx-voice').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(accessibility.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('voice-listening.png') });

  // A spoken setup question is answered on the device and read aloud, then it listens again.
  await say(page, 'How do I import expenses?');
  await expect.poll(() => page.evaluate(() => window.__voice.spoken.length)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__voice.recs.length)).toBe(2);
  await expect(stage.getByRole('status')).toHaveText('Listening');
  expect(calls.ai).toBe(0);

  // A money question goes to the AI like a typed one would.
  const spokenBefore = await page.evaluate(() => window.__voice.spoken.length);
  await say(page, 'Where did my money go this month?');
  await expect.poll(() => calls.ai).toBe(1);
  // The AI is offline in this test: the reason is read out, and voice stops rather than looping.
  await expect(mic).toHaveAttribute('aria-pressed', 'false');
  await expect(stage).toHaveCount(0);
  expect(await page.evaluate(() => window.__voice.spoken.length)).toBeGreaterThan(spokenBefore);
  // Both turns stay in the chat as text.
  await expect(dialog.getByText('How do I import expenses?', { exact: true }).last()).toBeVisible();
  await expect(dialog.getByText('Where did my money go this month?', { exact: true }).last()).toBeVisible();

  // Started again, a pause ends it with a line saying so.
  await mic.click();
  await expect(stage.getByRole('status')).toHaveText('Listening');
  await pause(page);
  await expect(dialog.getByText('Voice ended after a pause. Tap the mic to talk again.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('says "stop" to end, and never offers voice where the browser cannot listen', async ({ page }) => {
  test.skip(!backend, 'This browser fixture requires a configured client URL.');
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem('fx_ai_consent', '1'));
  await page.goto('/tools/dashboard?help=setup');
  const dialog = page.getByRole('dialog', { name: 'FinatriX AI' });
  const mic = dialog.getByRole('button', { name: 'Talk hands-free' });
  await mic.click();
  await expect(page.getByRole('dialog', { name: 'Ask FinatriX' }).getByRole('status')).toHaveText('Listening');
  await say(page, 'Stop.');
  await expect(dialog.getByText('Voice stopped.')).toBeVisible();
  await expect(mic).toHaveAttribute('aria-pressed', 'false');

  await page.addInitScript(() => {
    delete (window as Partial<Window> & { SpeechRecognition?: unknown }).SpeechRecognition;
    delete (window as Partial<Window> & { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
  });
  // The app drops ?help=setup once the panel opens, so a reload would not reopen it.
  await page.goto('/tools/dashboard?help=setup');
  await expect(page.getByRole('dialog', { name: 'FinatriX AI' }).getByLabel(/Ask FinatriX AI/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Talk hands-free' })).toHaveCount(0);
});
