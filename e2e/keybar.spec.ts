import { expect, test } from './support/fixtures';

/**
 * The formula key bar (components/KeyboardBar.tsx), tapped for real (M7).
 *
 * Its unit test once fired only focus + click and passed while the owner's
 * iPhone showed the bar vanish and nothing typed: a real tap blurs the field
 * (iOS) or hands focus to the key (Android) before any click arrives. These
 * use `tap()`, which sends the touch events a phone does.
 *
 * The bar appears where the app detects a touch screen: `(pointer: coarse)`,
 * or the native app. The iPhone and Pixel profiles report a coarse pointer, so
 * nothing is faked here. On the desktop project the bar must stay away.
 */

test.use({ serviceWorkers: 'block' });

test('a tapped + types into the amount, and the field keeps focus', async ({ page, hasTouch }) => {
  await page.goto('/tools/budget');
  const rent = page.getByLabel(/^Rent amount/);
  const bar = page.getByRole('toolbar', { name: 'Formula keys' });

  if (!hasTouch) {
    await rent.click();
    await page.keyboard.type('12');
    await expect(bar).toHaveCount(0);
    return;
  }

  await rent.tap();
  await page.keyboard.type('12');
  await bar.getByRole('button', { name: 'Plus' }).tap();
  await page.keyboard.type('3');

  await expect(rent).toHaveValue('12+3');
  await expect(page.locator('.fx-amt-hint')).toHaveText(/^=\s*\S*15$/);
  expect(await rent.evaluate((el) => el === document.activeElement)).toBe(true);
  await expect(bar).toBeVisible();

  await bar.getByRole('button', { name: 'Done' }).tap();
  await expect(bar).toHaveCount(0);
  await expect(rent).toHaveValue('15');
});

test('the Add expense sheet keeps its Save above the bar (m61)', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'The bar only appears on a touch screen.');
  await page.goto('/tools/expenses');
  await page.getByRole('button', { name: 'Add an expense' }).tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Amount/).first().tap();

  const bar = page.getByRole('toolbar', { name: 'Formula keys' });
  await expect(bar).not.toHaveClass(/is-settling/);
  const barBox = await bar.boundingBox();
  // The sheet itself ends above the bar, so nothing in it can sit underneath.
  const cardBox = await dialog.boundingBox();
  expect(cardBox && barBox && cardBox.y + cardBox.height <= barBox.y + 1).toBe(true);
  const save = dialog.getByRole('button', { name: 'Add transaction' });
  await save.scrollIntoViewIfNeeded();
  const saveBox = await save.boundingBox();
  expect(saveBox && barBox && saveBox.y + saveBox.height <= barBox.y + 1).toBe(true);
});
