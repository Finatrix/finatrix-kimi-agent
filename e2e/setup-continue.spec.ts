import { expect, test } from './support/fixtures';

/** m70 / m71: setup's Continue says why it is off, and refuses scientific notation. */
test('Continue explains itself and 1e9 is refused', async ({ page, hasTouch }) => {
  await page.goto('/welcome');
  const next = page.getByRole('button', { name: 'Continue' });
  await expect(next).toBeDisabled();
  await expect(next).toHaveAttribute('aria-describedby', 'onb-why');
  await expect(page.locator('#onb-why')).toContainText('Enter your monthly income');

  const income = page.getByLabel(/Monthly income/);
  if (hasTouch) await income.tap(); else await income.click();
  await income.fill('1e9');
  await income.blur();
  await expect(next).toBeDisabled();
  await expect(page.locator('#onb-why')).toContainText('plain number');

  await income.fill('50,000');
  await income.blur();
  await expect(next).toBeEnabled();
  if (hasTouch) await next.tap(); else await next.click();
  await expect(page.getByLabel(/emergency savings/)).toBeVisible();
});
