import { test, expect } from './support/fixtures';

/**
 * A tab switch keeps the page being left on screen until the next page's code
 * arrives. On a slow connection the header's loading bar must say the tap
 * landed, and must go away once the page is there. Phones tap, a desktop clicks.
 */

// Requests a service worker answers never reach page.route().
test.use({ serviceWorkers: 'block' });

test('a slow page download shows the header loading bar until the page arrives', async ({ page, hasTouch }) => {
  await page.addInitScript(() => {
    for (const [key, value] of Object.entries({
      fx_currency: 'USD', fx_market: 'US', fx_walkthrough_seen: '1', fx_onboarding_done: '1',
    })) localStorage.setItem(key, value);
  });
  await page.goto('/tools/expenses');
  const bar = page.locator('.fx-route-loading');
  await expect(bar).toBeAttached();
  await expect(bar).not.toHaveAttribute('data-active');

  // From here on, hold every script for 1.5 s, as a slow connection would.
  let held = 0;
  await page.route(/\.js(?:\?|$)/, async (route) => {
    held += 1;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });

  const budget = page.locator('a[href="/tools/budget"]:visible').first();
  await (hasTouch ? budget.tap() : budget.click());

  await expect(bar).toHaveAttribute('data-active', 'true');
  await expect(bar).toHaveText('Loading page');
  await expect(bar).not.toHaveAttribute('data-active', { timeout: 15_000 });
  await expect(bar).toBeEmpty();
  await expect(page).toHaveURL(/\/tools\/budget$/);
  expect(held).toBeGreaterThan(0);
  await page.unrouteAll({ behavior: 'wait' });
});
