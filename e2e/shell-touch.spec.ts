import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';

/**
 * The app shell on a phone, in real engines (2.0.1 shell lane).
 *
 * Runs on the desktop, Pixel 7 and iPhone (WebKit) projects. Touch checks use
 * `tap()`, which sends what a finger does; the desktop project clicks.
 */

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('fx_walkthrough_seen', '1');
    localStorage.setItem('fx_tour_optout', '1');
  });
});

const press = (hasTouch: boolean) => (loc: ReturnType<Page['locator']>) => (hasTouch ? loc.tap() : loc.click());

test('the AI chat and search boxes never zoom an iPhone, and Back closes them (M38, M42)', async ({ page, hasTouch }) => {
  const tap = press(hasTouch);
  await page.goto('/tools/budget');
  await page.waitForLoadState('networkidle');
  const url = page.url();

  // Search.
  await tap(page.getByRole('button', { name: 'Search tools, guides and actions' }).first());
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible({ timeout: 15_000 });
  const search = palette.getByRole('combobox');
  await expect(search).toBeFocused();
  if (hasTouch) expect(parseFloat(await search.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.goBack();
  await expect(palette).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');

  // The AI chat: the phone launcher is in the app bar, the wide one floats.
  await tap(page.getByRole('button', { name: 'Open FinatriX AI' }).first());
  const chat = page.getByRole('dialog', { name: 'FinatriX AI' });
  await expect(chat).toBeVisible({ timeout: 15_000 });
  const box = chat.getByRole('textbox');
  await expect(box).toBeFocused();
  if (hasTouch) expect(parseFloat(await box.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.goBack();
  await expect(chat).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);

  // Back again now leaves the page as usual: nothing was left behind in history.
  await page.goBack();
  expect(page.url()).not.toBe(url);
});

test('closing a panel any other way leaves Back alone (M42)', async ({ page, hasTouch }) => {
  const tap = press(hasTouch);
  await page.goto('/tools/expenses');
  await page.goto('/tools/budget');
  await page.waitForLoadState('networkidle');
  await tap(page.getByRole('button', { name: 'Search tools, guides and actions' }).first());
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/tools\/expenses$/);
});

test('closing search or the AI chat leaves the page where it was (M42)', async ({ page }) => {
  await page.goto('/tools/budget');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
  // Opened from script: a Playwright tap first scrolls its target into view,
  // which here would move the page before the app does anything.
  const open = (name: string) => page.getByRole('button', { name }).first().evaluate((el) => (el as HTMLElement).click());
  for (const [trigger, dialog] of [['Search tools, guides and actions', 'Command palette'], ['Open FinatriX AI', 'FinatriX AI']]) {
    for (const close of ['Escape', 'Back']) {
      await open(trigger);
      await expect(page.getByRole('dialog', { name: dialog })).toBeVisible({ timeout: 15_000 });
      // Focus lands once the panel's effects have run (its Escape and Back
      // handlers among them); a person cannot press anything sooner.
      await expect(page.getByRole('dialog', { name: dialog }).getByRole(dialog === 'FinatriX AI' ? 'textbox' : 'combobox')).toBeFocused();
      if (close === 'Back') await page.goBack(); else await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: dialog })).toHaveCount(0);
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.scrollY), `${dialog}, ${close}`).toBe(900);
    }
  }
});

test('the search window shows no keyboard hints on a phone (m130)', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'A keyboard is the point on a desktop.');
  await page.goto('/tools/budget');
  await page.getByRole('button', { name: 'Search tools, guides and actions' }).first().tap();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible({ timeout: 15_000 });
  await expect(palette.getByText(/to move|to close/)).toHaveCount(0);
  await expect(palette.getByRole('button', { name: 'Close' })).toBeVisible();
});

test('standalone links and the search close button are 44px under a finger (m136)', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'The 44px floor is for touch; a mouse keeps compact targets.');
  await page.goto('/tools/settings');
  const links = page.locator('.fx-plan-actions > a:not([class])');
  await expect(links.first()).toBeVisible({ timeout: 15_000 });
  for (const h of await links.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) {
    expect(h).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole('button', { name: 'Search tools, guides and actions' }).first().tap();
  const close = page.getByRole('dialog', { name: 'Command palette' }).getByRole('button', { name: 'Close' });
  const box = await close.boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
});

test('the tools pages do not shift while they load (m135)', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  for (const path of ['/tools', '/tools/dashboard']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
    const cls = await page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0);
    expect(cls, path).toBeLessThan(0.02);
  }
});

test('the tab bar hides what scrolls beneath it (m134)', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'The tab bar is the phone navigation.');
  await page.goto('/tools/budget');
  const alpha = await page.locator('nav.fx-mobnav').evaluate((el) => {
    const bg = getComputedStyle(el).backgroundColor;
    const m = /rgba?\(([^)]+)\)/.exec(bg) ?? /color\(srgb ([^)]+)\)/.exec(bg);
    const parts = m ? m[1].split(/[\s,/]+/).filter(Boolean) : [];
    return parts.length === 4 ? Number(parts[3]) : 1;
  });
  expect(alpha).toBeGreaterThanOrEqual(0.9);
});

test('the tool tab bar stays below the app bar when the page scrolls (M44)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'The tool tab bar is the wide-screen navigation.');
  for (const width of [1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/tools/budget');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
    const [bar, tabs] = await Promise.all([
      page.locator('.fx-appbar').boundingBox(),
      page.locator('.nav-wrap').boundingBox(),
    ]);
    expect(tabs!.y, `${width}px`).toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
  }
});

test('the Expenses tour starts at once, and the page has one footer line (M41, m133)', async ({ page, hasTouch }) => {
  await page.goto('/tools/expenses');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/not financial advice/i)).toHaveCount(1);

  const tap = press(hasTouch);
  await tap(page.locator('[data-tour="shell-tour"]').first());
  await tap(page.getByRole('button', { name: 'Show me around' }));
  await expect(page.locator('.tour-card')).toBeVisible({ timeout: 2500 });
});
