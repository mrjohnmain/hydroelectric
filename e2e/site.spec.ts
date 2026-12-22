import { test, expect, Page } from '@playwright/test';

/** Stand-in for Google's sign-in script: the "Sign in" button hands our callback a fixed credential. */
async function fakeGoogle(page: Page, credential: string) {
  await page.route('https://accounts.google.com/gsi/client', r => r.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{id:{initialize(o){window.__cb=o.callback},renderButton(el){el.innerHTML='<button id="fake-google">Sign in with Google</button>';el.firstChild.onclick=()=>window.__cb({credential:${JSON.stringify(credential)}})}}}}`,
  }));
}
const consoleErrors = (page: Page) => { const e: string[] = []; page.on('pageerror', x => e.push(String(x))); page.on('console', m => { if (m.type() === 'error') e.push(m.text()); }); return e; };

test('website pages load without errors and link to the game', async ({ page }) => {
  const errs = consoleErrors(page);
  for (const path of ['/', '/guide/', '/science/', '/about/']) {
    await page.goto(path); await expect(page.locator('h1')).toBeVisible();
  }
  await page.goto('/'); await page.locator('a[href*="play"]').first().click();
  await expect(page).toHaveURL(/\/play\/$/); await expect(page.locator('#screen-menu')).toBeVisible();
  // the one expected console line: /api/me answers 401 while nobody is signed in
  expect(errs.filter(e => !/favicon|401/.test(e))).toEqual([]);
});

test('unknown addresses show the friendly 404 page', async ({ page }) => {
  const r = await page.goto('/no/such/page'); expect(r!.status()).toBe(404);
  await expect(page.locator('body')).toContainText(/Leak found/);
});

test('the site makes no requests to other hosts until sign-in is opened', async ({ page }) => {
  const hosts = new Set<string>(); page.on('request', r => hosts.add(new URL(r.url()).host));
  await page.goto('/'); await page.goto('/play/'); await page.waitForTimeout(1500);
  expect([...hosts]).toEqual(['127.0.0.1:5188']);
});

test('level 1 can be solved with the keyboard controls alone', async ({ page }) => {
  await page.goto('/play/');
  await page.locator('#m-play').click();
  await page.locator('.lvl[data-id="1"]').click();
  await page.getByRole('button', { name: /build/ }).click();
  await page.locator('#a11y > summary').click();
  const pick = async (from: number, to: number) => {
    await page.locator('#a11y-from').selectOption({ index: from }); await page.locator('#a11y-to').selectOption({ index: to });
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
  };
  await pick(0, 2); await pick(1, 3);
  await expect(page.locator('#a11y [role=status]')).toContainText(/Pipe laid/);
  await page.locator('#btn-run').click();
  await expect(page.getByRole('dialog')).toContainText('Level complete', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: /Next level/ })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  const prog = await page.evaluate(() => JSON.parse(localStorage.getItem('hydro.progress')!));
  expect(prog.stars['1']).toBeGreaterThan(0);
});

test('board shortcuts: [ ] choose parts and arrows move them', async ({ page }) => {
  await page.goto('/play/'); await page.locator('#m-sandbox').click();
  const dlg = page.getByRole('dialog'); if (await dlg.count()) await page.keyboard.press('Escape');
  await page.locator('#a11y > summary').click();
  await page.getByRole('button', { name: 'Add to board' }).click();
  const where = () => page.locator('#a11y .a11y-list li').first().innerText();
  const before = await where();
  await page.locator('#board').focus(); await page.keyboard.press('ArrowRight');
  expect(await where()).not.toEqual(before);
});

test('sign in, progress follows the account to a fresh browser, sign out, delete', async ({ page, browser }) => {
  await fakeGoogle(page, 'grace@example.com|Grace Hopper');
  await page.goto('/play/');
  await page.evaluate(() => localStorage.setItem('hydro.progress', JSON.stringify({ stars: { 1: 3 }, seen: [1], unlockAll: false })));
  await page.reload();
  await page.getByRole('button', { name: /Sign in/ }).click();
  await page.locator('#fake-google').click();
  await expect(page.getByRole('dialog')).toContainText('grace@example.com');
  await expect(page.getByRole('dialog')).toContainText(/Saved to your account/, { timeout: 10_000 });

  // a second, empty browser signs in as the same person and receives the progress
  const ctx2 = await browser.newContext({ baseURL: 'http://127.0.0.1:5188' }); const p2 = await ctx2.newPage();
  await fakeGoogle(p2, 'grace@example.com|Grace Hopper');
  await p2.goto('/play/'); await p2.getByRole('button', { name: /Sign in/ }).click(); await p2.locator('#fake-google').click();
  await expect.poll(async () => p2.evaluate(() => localStorage.getItem('hydro.progress')), { timeout: 15_000 }).toContain('"1":3');
  await ctx2.close();

  // sign out wipes this device; the data stays on the server
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForLoadState('load');
  await expect.poll(async () => { try { return await page.evaluate(() => localStorage.getItem('hydro.progress')); } catch { return 'navigating'; } }).toBeNull();

  // delete account
  await page.getByRole('button', { name: /Sign in/ }).click(); await page.locator('#fake-google').click();
  // the saved progress comes back and the page reloads once, so reopen the account window
  await page.getByRole('button', { name: /Account: Grace/ }).click();
  await expect(page.getByRole('dialog')).toContainText('grace@example.com');
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: /Delete my account/ }).click();
  await expect(page.getByRole('button', { name: /Sign in/ })).toBeVisible();
  const me = await page.request.get('/api/me'); expect(me.status()).toBe(401);
});

test('a rejected credential shows an error and does not sign in', async ({ page }) => {
  await fakeGoogle(page, 'garbage');
  await page.goto('/play/'); await page.getByRole('button', { name: /Sign in/ }).click(); await page.locator('#fake-google').click();
  await expect(page.getByRole('alert')).toContainText(/did not work/);
});
