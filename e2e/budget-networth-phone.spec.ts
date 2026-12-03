import { test, expect, type Page } from '@playwright/test';

/**
 * Net Worth and Budget on small phones, WITH large real-looking figures.
 *
 * responsive-finance.spec walks every tool empty, which is why it never saw
 * these: a 12-digit balance cut off in a fixed 110px box (m76), the month
 * table pushing the whole page sideways (M40), and budget labels truncated to
 * "Utilities / B…" at 320px (m78).
 */
const WIDTHS = [320, 375, 430];

function ym(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function seed(page: Page) {
  const now = new Date();
  const months = Array.from({ length: 6 }, (_, i) => ym(new Date(now.getFullYear(), now.getMonth() - 5 + i, 1)));
  const bal = (v: number) => Object.fromEntries(months.map((m, i) => [m, v + i * 1234567]));
  const data: Record<string, string> = {
    fx_currency: 'USD', fx_market: 'US', fx_walkthrough_seen: '1', fx_onboarding_done: '1',
    fx_networth: JSON.stringify([
      { id: 'a1', name: 'Brokerage', kind: 'asset', category: 'investments', balances: bal(98765432109) },
      { id: 'a2', name: 'Savings', kind: 'asset', category: 'cash', balances: bal(123456789012) },
      { id: 'l1', name: 'Home loan', kind: 'liability', category: 'mortgage', balances: bal(45678901234) },
    ]),
  };
  await page.addInitScript((d) => {
    if (sessionStorage.getItem('fx-e2e-seeded')) return;
    for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v);
    sessionStorage.setItem('fx-e2e-seeded', '1');
  }, data);
}

const pageScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of WIDTHS) {
  test(`Net Worth fits a ${width}px phone with large balances`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await seed(page);
    await page.goto('/tools/networth');
    await expect(page.locator('.nw-row-field input').first()).toBeVisible();
    await page.locator('.nw-table-toggle summary').click();
    expect(await pageScroll(page)).toBeLessThanOrEqual(0);
    const clipped = await page.locator('.nw-row-field input').evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => (el as HTMLInputElement).value));
    expect(clipped).toEqual([]);
  });

  test(`Budget labels are readable on a ${width}px phone`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await seed(page);
    await page.goto('/tools/budget');
    await expect(page.locator('.bb-label', { hasText: 'Utilities / Bills' })).toBeVisible();
    expect(await pageScroll(page)).toBeLessThanOrEqual(0);
    const cut = await page.locator('.bb-label').evaluateAll((els) =>
      els.filter((el) => el.getBoundingClientRect().width > 0 && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    expect(cut).toEqual([]);
  });
}
