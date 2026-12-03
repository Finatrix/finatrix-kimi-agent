import { test, expect, type Page } from '@playwright/test';

/**
 * Expense Tracker — real-browser lifecycle.
 *
 * Covers the exact regression that started this work (a visible, usable submit
 * action) plus the full save → persist-across-reload → edit → delete → undo
 * journey, in a shipped production build. Guest/local-only, so no account is
 * touched; each test starts from a clean localStorage.
 */

async function gotoFresh(page: Page) {
  await page.goto('/tools/expenses');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { name: /Your money, tracked and understood/i })).toBeVisible();
}

/** Open the add-transaction modal via the transactions list "+ Add" / empty CTA. */
async function openAddModal(page: Page) {
  const add = page.getByRole('button', { name: '+ Add' });
  const emptyCta = page.getByRole('button', { name: /Add your first transaction/i });
  if (await add.isVisible().catch(() => false)) await add.click();
  else await emptyCta.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await chooseCategory(page);
}

/** A fresh ledger has no default category (M14): choose one, as a person must. */
async function chooseCategory(page: Page) {
  const rent = page.getByRole('dialog').getByRole('button', { name: 'Rent (Needs)' });
  await rent.click();
  await expect(rent).toHaveAttribute('aria-pressed', 'true');
}

/**
 * Open the same sheet from the Overview tab's own button.
 *
 * The Overview card used to carry a second, smaller structured form of its own,
 * while the transaction list below opened this richer one — two forms for one
 * job, and the shorter one could not express a whole transaction. The card now
 * carries the one-line quick add plus a button onto this sheet, so every test
 * below that used to drive the inline form drives the sheet instead.
 */
async function openAddSheetFromCard(page: Page) {
  await page.getByRole('button', { name: 'Add an expense' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await chooseCategory(page);
  return dialog;
}

/** Save the open sheet. */
async function saveSheet(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Add transaction' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

async function addExpense(page: Page, amount: string, category: RegExp) {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Amount/).fill(amount);
  await dialog.getByRole('button', { name: category }).click();
  const submit = dialog.getByRole('button', { name: 'Add transaction' });
  await expect(submit).toBeVisible();
  await submit.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('shows a visible submit and saves a transaction that survives reload', async ({ page }) => {
  await gotoFresh(page);
  await openAddModal(page);
  await addExpense(page, '249.99', /Groceries/);

  // Reflected in the list + persisted.
  const txCard = page.locator('.card', { hasText: 'Transactions' });
  await expect(txCard.getByText('Groceries').first()).toBeVisible();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(stored).toHaveLength(1);
  expect(stored[0].amount).toBeCloseTo(249.99);

  // Hard reload → still there and still totalled.
  await page.reload();
  await expect(page.locator('.card', { hasText: 'Transactions' }).getByText('Groceries').first()).toBeVisible();
  const afterReload = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(afterReload).toHaveLength(1);
});

test('validates an empty amount inline without saving', async ({ page }) => {
  await gotoFresh(page);
  await openAddModal(page);
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add transaction' }).click();
  await expect(dialog).toBeVisible(); // stays open
  await expect(dialog.getByRole('alert')).toContainText(/enter an amount/i);
  const stored = await page.evaluate(() => localStorage.getItem('fx_expenses'));
  expect(stored).toBeNull();
});

/**
 * A rejected submission must always say why. The form this originally guarded
 * swallowed an empty submit entirely — no message, no invalid state, no focus
 * move — and the contract survives its move into the sheet.
 */
test('the add sheet refuses an empty amount out loud, from the Overview button', async ({ page }) => {
  await gotoFresh(page);
  const dialog = await openAddSheetFromCard(page);
  await dialog.getByRole('button', { name: 'Add transaction' }).click();

  await expect(dialog.getByRole('alert')).toContainText(/enter an amount/i);
  const amount = dialog.getByLabel(/^Amount/);
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('fx_expenses'))).toBeNull();

  // Correcting the amount clears the rejection and the entry saves.
  await amount.fill('320');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await saveSheet(page);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(stored).toHaveLength(1);
  expect(stored[0].amount).toBeCloseTo(320);
});

/**
 * Refunds. A negative amount belongs to the category it reverses, so the
 * category total nets rather than double-counting the original spend. Proven in
 * a real browser because the number has to survive `saveExpenses` →
 * localStorage → `normalizeExpense` on reload, and a clamp anywhere along that
 * path would silently turn the refund into a second charge.
 */
test('accepts a negative amount as a refund and nets it against the spend', async ({ page }) => {
  await gotoFresh(page);
  for (const value of ['1200', '-200']) {
    const dialog = await openAddSheetFromCard(page);
    await dialog.getByLabel(/^Amount/).fill(value);
    await saveSheet(page);
  }

  // Survives a hard reload with its sign intact.
  await page.reload();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(stored.map((e: { amount: number }) => e.amount).sort((a: number, b: number) => a - b))
    .toEqual([-200, 1200]);

  // Rendered with a true minus sign, and the month totals the net figure.
  await expect(page.locator('.card', { hasText: 'Transactions' }).getByText('−₹200').first()).toBeVisible();
  await expect(page.getByText('₹1,000').first()).toBeVisible();
});

/**
 * Spreadsheet muscle memory — `=10+5+3+2`. The arithmetic itself already
 * worked; the leading `=` used to be rejected outright as a bad character,
 * which is the one thing an Excel user is most likely to type first.
 */
test('adds up a spreadsheet-style formula and previews the total', async ({ page }) => {
  await gotoFresh(page);
  const dialog = await openAddSheetFromCard(page);

  await dialog.getByLabel(/^Amount/).fill('=10+5+3+2');
  await expect(dialog.getByText('= ₹20')).toBeVisible(); // live preview before saving
  await saveSheet(page);

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(stored).toHaveLength(1);
  expect(stored[0].amount).toBe(20);
});

test('rejects = used as an operator with the honest character message', async ({ page }) => {
  await gotoFresh(page);
  const dialog = await openAddSheetFromCard(page);
  await dialog.getByLabel(/^Amount/).fill('1=2');
  await dialog.getByRole('button', { name: 'Add transaction' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Use only numbers');
  expect(await page.evaluate(() => localStorage.getItem('fx_expenses'))).toBeNull();
});

test('still refuses a zero amount', async ({ page }) => {
  await gotoFresh(page);
  const dialog = await openAddSheetFromCard(page);
  await dialog.getByLabel(/^Amount/).fill('0');
  await dialog.getByRole('button', { name: 'Add transaction' }).click();
  await expect(dialog.getByRole('alert')).toContainText(/amount other than 0/i);
  expect(await page.evaluate(() => localStorage.getItem('fx_expenses'))).toBeNull();
});

/**
 * The one-line route, in a real browser: the words a person would use anyway,
 * with the category recognised from the ledger's own vocabulary rather than
 * chosen from a grid.
 */
test('logs a spend from the quick-add line, category and all', async ({ page }) => {
  await gotoFresh(page);
  await page.getByLabel('Quick add').fill('340 lunch yesterday upi');
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'));
  expect(stored).toHaveLength(1);
  expect(stored[0].amount).toBe(340);
  expect(stored[0].category).toBe('eating_out');
  expect(stored[0].paymentMethod).toBe('UPI');
});

test('the add sheet is dismissed by pulling its header down, and stays for a short pull', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width > 560, 'the form is a centred dialog above 560px; only the bottom sheet drags');
  await gotoFresh(page);
  await openAddModal(page);
  const dialog = page.getByRole('dialog');
  // Measure once the sheet has finished sliding up, not mid-entrance.
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  // Pointer events are dispatched in the page rather than synthesised from
  // page.mouse: mobile emulation turns mouse input into pointer events
  // differently per platform (it passed on macOS and failed on Linux CI), and
  // what is under test is the gesture logic, not the emulator.
  const pull = (steps: number, px: number, gapMs: number) => page.evaluate(async ({ steps, px, gapMs }) => {
    const head = document.querySelector<HTMLElement>('.fx-tx-head')!;
    const r = head.getBoundingClientRect();
    const x = r.left + 40;
    const y = r.top + 12;
    const fire = (target: EventTarget, type: string, cy: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 7, isPrimary: true, pointerType: 'touch', button: 0, buttons: 1, clientX: x, clientY: cy, bubbles: true }));
    fire(head, 'pointerdown', y);
    for (let i = 1; i <= steps; i++) {
      await new Promise((resolve) => setTimeout(resolve, gapMs));
      fire(window, 'pointermove', y + i * px);
    }
    fire(window, 'pointerup', y + steps * px);
  }, { steps, px, gapMs });

  // A short, slow pull (24px at ~0.07 px/ms, under both thresholds) settles back.
  await pull(6, 4, 60);
  await page.waitForTimeout(400);
  await expect(dialog).toBeVisible();

  // A long pull past the threshold closes it.
  await pull(10, 22, 8);
  await expect(dialog).toHaveCount(0);
});

test('mobile navigation is one tab bar of real links, with no hidden menu', async ({ page }) => {
  await gotoFresh(page);
  const state = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>('nav[aria-label="Primary"]');
    return {
      // The off-canvas drawer and its hamburger are gone: nothing navigable
      // sits hidden in the DOM waiting to be tabbed into.
      drawer: document.getElementById('fx-tools-drawer') !== null,
      menuButton: document.querySelector('[aria-label="Open menu"]') !== null,
      tabs: bar ? [...bar.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')) : [],
      buttons: bar ? bar.querySelectorAll('button').length : -1,
    };
  });
  expect(state.drawer).toBe(false);
  expect(state.menuButton).toBe(false);
  expect(state.tabs).toEqual(['/tools/dashboard', '/tools/budget', '/tools/expenses', '/tools/goals', '/tools/all']);
  expect(state.buttons).toBe(0);
});

test('edits a transaction in place, then deletes with confirm + undo', async ({ page }) => {
  await gotoFresh(page);
  await openAddModal(page);
  await addExpense(page, '500', /Rent/);

  const txCard = page.locator('.card', { hasText: 'Transactions' });

  // Edit 500 → 750.
  // The row-main button (label includes the amount) opens the edit modal on
  // both desktop and mobile; the compact row-action button is hidden < 560px.
  await txCard.getByRole('button', { name: /^Edit Rent, ₹/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Amount/).fill('750');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'))).toHaveLength(1);

  // Delete via the modal's confirmation layer.
  // The row-main button (label includes the amount) opens the edit modal on
  // both desktop and mobile; the compact row-action button is hidden < 560px.
  await txCard.getByRole('button', { name: /^Edit Rent, ₹/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByText('Delete this transaction?')).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'))).toHaveLength(0);

  // The undo bar must be ON SCREEN, not merely in the DOM.
  //
  // It was neither. The bar is portaled to <body> and carries `.fx-tools` to
  // pick up the tools' design tokens — which also brought `min-height: 100%`,
  // and on a `position: fixed` element a percentage height resolves against the
  // VIEWPORT. So a 44px toast was laid out 839px tall with its button at the
  // top of that box, i.e. above the top of the screen: present, "visible" to
  // the accessibility tree, and unclickable. Deleting a transaction on a phone
  // had no working undo. Asserting the geometry rather than just the click
  // names the failure instead of reporting a timeout.
  const bar = page.locator('.fx-undo');
  const geometry = await bar.evaluate((el) => ({
    height: el.getBoundingClientRect().height,
    viewport: window.innerHeight,
  }));
  expect(
    geometry.height,
    `undo bar is ${geometry.height}px tall in a ${geometry.viewport}px viewport`,
  ).toBeLessThan(geometry.viewport / 2);
  await expect(bar.getByRole('button', { name: /^Undo/ })).toBeInViewport();

  // Undo restores it.
  await page.getByRole('button', { name: /^Undo/ }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]'))).toHaveLength(1);
});

test('surfaces a one-tap Recent category shortcut from history', async ({ page }) => {
  await page.goto('/tools/expenses');
  // Seed a guest history (raw localStorage: no cloud, no fx:write) so the most-
  // used categories are unambiguous, then reload to pick it up.
  await page.evaluate(() => {
    const m = new Date();
    const mk = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
    const items = [
      ...[1, 2, 3, 4].map((d) => ({ id: `g${d}`, amount: 100, category: 'groceries', date: `${mk}-0${d}` })),
      ...[1, 2].map((d) => ({ id: `e${d}`, amount: 80, category: 'eating_out', date: `${mk}-1${d}` })),
      { id: 'r1', amount: 5000, category: 'rent', date: `${mk}-05` },
    ];
    localStorage.setItem('fx_expenses', JSON.stringify(items));
  });
  await page.reload();

  const add = page.getByRole('button', { name: '+ Add' });
  await add.click();
  const dialog = page.getByRole('dialog');

  // The Recent row appears with the most-used category first, and tapping it
  // selects that category (aria-pressed) without scrolling the full grid.
  const recentGroceries = dialog.getByRole('button', { name: 'Groceries (recent)' });
  await expect(recentGroceries).toBeVisible();
  await recentGroceries.click();
  await expect(recentGroceries).toHaveAttribute('aria-pressed', 'true');

  // The full category picker is still available below.
  await expect(dialog.getByRole('button', { name: /^Rent \(Needs\)/ })).toBeVisible();
});

test('add-transaction submit is reachable on a mobile viewport', async ({ page }) => {
  await gotoFresh(page);
  await openAddModal(page);
  const submit = page.getByRole('dialog').getByRole('button', { name: 'Add transaction' });
  await expect(submit).toBeVisible();
  await expect(submit).toBeInViewport();
});

/* ── Phone touch and layout (2.0.1: M12, M15, M39, m59, m62, m77) ─────────── */

const LONG_NAME = 'Supercalifragilisticexpialidocious_Merchant_Name_That_Goes_On';

/** A ledger on this month and last, with a long unbroken name and paise. */
async function seedPhoneLedger(page: Page) {
  await page.goto('/tools/expenses');
  await page.evaluate((name) => {
    localStorage.clear();
    const d = new Date();
    const ym = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
    const m = ym(d);
    const prev = ym(new Date(d.getFullYear(), d.getMonth() - 1, 1));
    const rows = [
      { id: 'a', amount: 1200.5, category: 'subscriptions', date: `${m}-01`, merchant: name, recurring: true },
      { id: 'b', amount: 1200.5, category: 'subscriptions', date: `${prev}-01`, merchant: name, recurring: true },
    ];
    for (let i = 0; i < 24; i++) rows.push({ id: `g${i}`, amount: 99999.99 - i, category: 'groceries', date: `${prev}-${String((i % 27) + 2).padStart(2, '0')}`, merchant: `Shop ${i}`, recurring: false });
    localStorage.setItem('fx_expenses', JSON.stringify(rows));
  }, LONG_NAME);
  await page.reload();
  await expect(page.getByRole('heading', { name: /Your money, tracked and understood/i })).toBeVisible();
}

test.describe('on a phone', () => {
  test.skip(({ hasTouch }) => !hasTouch, 'touch and phone-layout checks');

  test('tapping a heatmap day shows its detail (M12)', async ({ page }) => {
    await seedPhoneLedger(page);
    await page.getByRole('tab', { name: 'Analytics' }).tap();
    const day = page.getByRole('button', { name: /^1 [A-Z][a-z]+ \d{4}: ₹1,201/ });
    await day.tap();
    await expect(day).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.fx-hm-read')).toContainText('1 transaction');
  });

  test('long names never push the page sideways (M39)', async ({ page }) => {
    await seedPhoneLedger(page);
    for (const tab of ['Overview', 'Analytics', 'Recurring']) {
      await page.getByRole('tab', { name: tab }).tap();
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways, `${tab} scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });

  test('rows show the whole amount, paise and all, and bulk actions are full-size targets (m55, m59, m77)', async ({ page }) => {
    await seedPhoneLedger(page);
    const card = page.locator('.card', { hasText: 'Transactions' });
    const amount = card.locator('.tx-amt', { hasText: '₹1,200.50' }).first();
    await expect(amount).toBeVisible();
    // Not clipped by the row: every pixel of the figure is inside its clipping box.
    const clipped = await amount.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowX !== 'visible') {
          const b = p.getBoundingClientRect();
          return r.right > b.right + 0.5 || r.left < b.left - 0.5;
        }
      }
      return false;
    });
    expect(clipped).toBe(false);

    await card.getByRole('button', { name: 'Select', exact: true }).tap();
    await card.getByLabel('Select all shown').tap();
    for (const btn of await card.locator('.tx-bulkbtn').all()) {
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  test('the + steps aside while scrolling down over figures and comes back on the way up (m62)', async ({ page }) => {
    await seedPhoneLedger(page);
    const dock = page.locator('.fx-add-dock');
    await expect(dock).not.toHaveClass(/is-away/);
    const scrollBy = (top: number) => page.evaluate((y) => window.scrollBy({ top: y, behavior: 'instant' }), top);
    await scrollBy(900);
    await expect(dock).toHaveClass(/is-away/);
    await expect(dock).toHaveCSS('opacity', '0');
    await scrollBy(-300);
    await expect(dock).not.toHaveClass(/is-away/);
  });

  test('Duplicate saves nothing until the copy is confirmed (M15)', async ({ page }) => {
    await seedPhoneLedger(page);
    const before = await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]').length);
    const card = page.locator('.card', { hasText: 'Transactions' });
    // On a phone, Duplicate is in the row's edit sheet.
    const duplicate = async () => {
      await card.getByRole('button', { name: new RegExp(`^Edit ${LONG_NAME}`) }).first().tap();
      await page.getByRole('dialog', { name: 'Edit transaction' }).getByRole('button', { name: 'Duplicate' }).tap();
      return page.getByRole('dialog', { name: 'Duplicate transaction' });
    };
    await (await duplicate()).getByRole('button', { name: 'Cancel' }).tap();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]').length)).toBe(before);

    await (await duplicate()).getByRole('button', { name: 'Add copy' }).tap();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fx_expenses') || '[]').length)).toBe(before + 1);
  });

  test('the first tap on a category after typing an amount lands (keybar)', async ({ page }) => {
    await gotoFresh(page);
    await page.getByRole('button', { name: 'Add an expense' }).tap();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/^Amount/).tap();
    await dialog.getByLabel(/^Amount/).fill('42');
    await expect(page.getByRole('toolbar', { name: 'Formula keys' })).toBeVisible();
    const groceries = dialog.getByRole('button', { name: 'Groceries (Needs)' });
    await groceries.tap();
    await expect(groceries).toHaveAttribute('aria-pressed', 'true');
  });
});
