import { test, expect, Browser, Page } from '@playwright/test';

/** Stand-in for Google's sign-in script (see site.spec.ts). */
async function fakeGoogle(page: Page, credential: string) {
  await page.route('https://accounts.google.com/gsi/client', r => r.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{id:{initialize(o){window.__cb=o.callback},renderButton(el){el.innerHTML='<button id="fake-google">Sign in with Google</button>';el.firstChild.onclick=()=>window.__cb({credential:${JSON.stringify(credential)}})}}}}`,
  }));
}
const part = (id: string, type: string, x: number, y: number, extra = {}) => ({ id, type, variant: type === 'pump' ? 1 : 0, x, y, rot: 0, ...extra });
const parts = [part('pump', 'pump', 3, 6), part('lamp', 'lamp', 20, 6, { watch: true })];
const wires = [{ id: 'w1', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } }, { id: 'w2', a: { part: 'lamp', term: 1 }, b: { part: 'pump', term: 1 } }];
const spec = (title: string) => ({ id: 4242, title, story: 'Make it glow.', duration: 4, pulse: false, parts, wires, checks: [] as unknown[] });   // the server works out the real goals itself

const uniq = (who: string) => who.replace('@', `+${test.info().project.name}@`);
async function signedIn(browser: Browser, who: string, ls: Record<string, string> = {}) {
  const ctx = await browser.newContext({ baseURL: 'http://127.0.0.1:5188' }); const page = await ctx.newPage();
  await fakeGoogle(page, uniq(who));
  await page.goto('/play/');
  await page.evaluate(entries => { for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v); }, ls);
  await page.reload();
  await page.getByRole('button', { name: /Sign in/ }).click(); await page.locator('#fake-google').click();
  await expect(page.getByRole('dialog')).toContainText(/Saved to your account|@/, { timeout: 10_000 });
  await page.keyboard.press('Escape');
  return { ctx, page };
}

test('community levels cannot be seen without signing in', async ({ page }) => {
  await page.goto('/play/'); await page.locator('#m-play').click();
  await expect(page.locator('#l-community')).toHaveCount(0);
  expect((await page.request.get('/api/levels')).status()).toBe(401);
});

test('publish a level, play it as someone else, rate it, and see it ranked', async ({ browser }, info) => {
  const title = `Glow Test ${info.project.name}`;
  const ada = await signedIn(browser, 'ada@example.com|Ada Lovelace', { 'hydro.custom': JSON.stringify([spec(title)]) });
  await ada.page.locator('#m-play').click();
  await ada.page.locator('.lvl.custom [data-a=pub]').click();
  await ada.page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(ada.page.getByRole('dialog')).toContainText('Published!');
  await ada.page.getByRole('button', { name: 'Great' }).click();
  await expect(ada.page.locator('.lvl.custom [data-a=unpub]')).toBeVisible();

  const bo = await signedIn(browser, 'bo@example.com|Bo Kim');
  const list = await (await bo.page.request.get('/api/levels?sort=popular')).json() as { levels: { id: number; author: string; title: string }[] };
  const mine = list.levels.find(l => l.title === title)!; expect(mine.author).toBe('Ada L.');
  // Bo's circuit is already built (pipes laid), so the test can be run straight away
  await bo.page.evaluate(([k, w]) => localStorage.setItem(k as string, JSON.stringify({ parts: [], wires: w, uid: 50 })), [`hydro.board.${2_000_000 + mine.id}`, wires]);
  await bo.page.locator('#m-play').click(); await bo.page.locator('#l-community').click();
  await expect(bo.page.locator('.cm', { hasText: title })).toContainText('by Ada L.');
  await bo.page.locator('.cm', { hasText: title }).locator('[data-a=play]').click();
  await bo.page.getByRole('button', { name: /build/ }).click();
  await bo.page.locator('#btn-run').click();
  await expect(bo.page.getByRole('dialog')).toContainText('Level complete', { timeout: 30_000 });
  await bo.page.getByRole('button', { name: /Rate it/ }).click();
  await bo.page.locator('input[name=cm-stars][value="5"]').check();
  await bo.page.locator('#cm-review').fill('Lovely and bright');
  await bo.page.getByRole('button', { name: /Save rating/ }).click();
  await expect(bo.page.locator('#cm-msg')).toContainText('rating was saved');
  await bo.page.getByRole('button', { name: 'Close' }).click();
  await bo.page.locator('#nav-levels').click(); await bo.page.locator('#l-community').click();
  await bo.page.locator('.cm', { hasText: title }).locator('[data-a=info]').click();
  await expect(bo.page.getByRole('dialog')).toContainText('Lovely and bright');
  await bo.page.getByRole('button', { name: 'Close' }).click();
  await expect(bo.page.locator('.cm', { hasText: title })).toContainText('5.0 (1)');
  await expect(bo.page.locator('.cm', { hasText: title })).toContainText('1 played'.replace('1 played', '1 played'));

  // the author sees the review and cannot rate their own level
  await ada.page.reload(); await ada.page.locator('#m-play').click(); await ada.page.locator('#l-community').click();
  await ada.page.locator('.cm', { hasText: title }).locator('[data-a=info]').click();
  await expect(ada.page.getByRole('dialog')).toContainText('Lovely and bright'); await expect(ada.page.getByRole('dialog')).toContainText('can’t rate it');
  await ada.ctx.close(); await bo.ctx.close();
});
