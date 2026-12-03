import { expect, test, devices } from '@playwright/test';

// M43: on a phone the Create account button sits below the fold of a tall form,
// and the error used to render at the top of the card, off screen. The error now
// sits by the button, is announced, and is scrolled into view.
const { viewport, hasTouch, isMobile, userAgent, deviceScaleFactor } = devices['iPhone 15'];
test.use({ viewport, hasTouch, isMobile, userAgent, deviceScaleFactor });

test('sign-up error is visible in the viewport and announced after tapping Create account', async ({ page }) => {
  await page.goto('/signup', { waitUntil: 'networkidle' });
  await page.getByLabel('Full name').fill('Test Person');
  await page.getByLabel('Email').fill('test@example.com');
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByLabel('Confirm password').fill('short');
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole('button', { name: 'Create account' }).tap();

  const alert = page.getByRole('alert').filter({ hasText: 'at least 8 characters' });
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await page.getByLabel('Password', { exact: true }).getAttribute('aria-describedby');
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText('at least 8 characters');
});
