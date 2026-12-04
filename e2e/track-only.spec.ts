import type { Locator, Page } from '@playwright/test';
import { test, expect } from './support/fixtures';

/**
 * F4 "Track expenses only". The Expense Tracker switch hides every budget
 * figure and keeps the spending, survives a reload and switches back; the
 * onboarding choice sets the same mode. Phones tap, a desktop clicks.
 */

const now = new Date();
const CM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

/** Text only a budget puts on the Expense Tracker. */
const BUDGET_UI = ['Monthly budget', 'Budget used', 'Daily safe spend', 'Month score', 'Budget warnings', 'Free to spend', 'Free per day'];

async function seed(page: Page) {
  const data: Record<string, string> = {
    fx_currency: 'USD', fx_market: 'US', fx_walkthrough_seen: '1', fx_onboarding_done: '1',
    fx_bb_data: JSON.stringify({ [CM]: { income: '6000', n: '50', w: '30', s: '20', vals: { groceries: 400, eating_out: 200, rent: 1500 } } }),
    fx_expenses: JSON.stringify([
      { id: 'e1', date: `${CM}-01`, category: 'groceries', amount: 520 },
      { id: 'e2', date: `${CM}-01`, category: 'eating_out', amount: 60 },
    ]),
  };
  await page.addInitScript((d) => {
    // Once per test, so a reload shows what the app saved, not the seed again.
    if (sessionStorage.getItem('fx-e2e-seeded')) return;
    for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v);
    sessionStorage.setItem('fx-e2e-seeded', '1');
  }, data);
}

const press = (target: Locator, hasTouch: boolean) => (hasTouch ? target.tap() : target.click());

async function expectNoBudget(page: Page) {
  for (const text of BUDGET_UI) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
}

test('Track expenses only hides the budget, keeps the spending, survives a reload and switches back', async ({ page, hasTouch }) => {
  await seed(page);
  await page.goto('/tools/expenses');
  const group = page.getByRole('radiogroup', { name: 'Expense Tracker' });
  const linked = group.getByRole('radio', { name: 'Linked to budget' });
  const track = group.getByRole('radio', { name: 'Track expenses only' });
  await expect(linked).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Monthly budget', { exact: true }).first()).toBeVisible();

  await press(track, hasTouch);
  await expect(track).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Budget figures are hidden. Totals, categories and trends stay.')).toBeVisible();
  await expectNoBudget(page);
  // The month's total, its categories and its transactions stay.
  await expect(page.getByText(/\$580\b/).first()).toBeVisible();
  await expect(page.getByText('Groceries').first()).toBeVisible();
  await expect(page.getByText('Eating Out').first()).toBeVisible();

  await page.reload();
  await expect(track).toHaveAttribute('aria-checked', 'true');
  await expectNoBudget(page);
  await expect(page.getByText(/\$580\b/).first()).toBeVisible();

  // Analytics: a spending timeline, with no budget line to measure against.
  await press(page.getByRole('tab', { name: 'Analytics' }), hasTouch);
  await expect(page.getByText('Spending timeline').first()).toBeVisible();
  await expect(page.getByText('Budget timeline')).toHaveCount(0);

  await press(page.getByRole('tab', { name: 'Overview' }), hasTouch);
  await press(linked, hasTouch);
  await expect(linked).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('Monthly budget', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/\$580\b/).first()).toBeVisible();
});

test('the switch fits a 320px phone with 44px targets', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'phone layout');
  await page.setViewportSize({ width: 320, height: 640 });
  await seed(page);
  await page.goto('/tools/expenses');
  const radios = page.getByRole('radiogroup', { name: 'Expense Tracker' }).getByRole('radio');
  await expect(radios).toHaveCount(2);
  for (const radio of await radios.all()) {
    const box = await radio.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('choosing Track expenses only in onboarding sets the Expense Tracker mode', async ({ page, hasTouch }) => {
  await page.goto('/welcome');
  const income = page.getByRole('textbox', { name: 'Monthly income (after tax)' });
  await income.fill('5000');
  // On a phone the formula key bar sits over the page while the field has
  // focus; a person closes the keyboard before tapping Continue.
  await income.blur();
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  await press(next, hasTouch);
  await press(next, hasTouch);
  await expect(page.getByRole('heading', { name: 'How should your Expense Tracker work?' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Linked to budget/ })).toBeChecked();
  await press(page.getByText('Track expenses only', { exact: true }), hasTouch);
  await expect(page.getByRole('radio', { name: /Track expenses only/ })).toBeChecked();
  await press(next, hasTouch);
  await press(next, hasTouch);
  await press(page.getByRole('button', { name: 'Finish', exact: true }), hasTouch);

  await page.goto('/tools/expenses');
  await expect(page.getByRole('radiogroup', { name: 'Expense Tracker' }).getByRole('radio', { name: 'Track expenses only' }))
    .toHaveAttribute('aria-checked', 'true');
  await expectNoBudget(page);
});
