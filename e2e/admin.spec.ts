import { test, expect, Page } from '@playwright/test';

async function fakeGoogle(page: Page, credential: string) {
  await page.route('https://accounts.google.com/gsi/client', r => r.fulfill({
    contentType: 'text/javascript',
    body: `window.google={accounts:{id:{initialize(o){window.__cb=o.callback},renderButton(el){el.innerHTML='<button id="fake-google">Sign in with Google</button>';el.firstChild.onclick=()=>window.__cb({credential:${JSON.stringify(credential)}})}}}}`,
  }));
}
const uniq = (who: string) => who.replace('@', `+${test.info().project.name}@`);

test('admins see the dashboard; other players are turned away', async ({ browser }) => {
  const as = async (who: string) => {
    const ctx = await browser.newContext({ baseURL: 'http://127.0.0.1:5188' }); const page = await ctx.newPage();
    await fakeGoogle(page, uniq(who)); await page.goto('/admin/');
    await page.locator('#fake-google').click(); return { ctx, page };
  };
  const player = await as('plain@example.com|Plain Player');
  await expect(player.page.getByRole('alert')).toContainText('Admins only');
  expect((await player.page.request.get('/api/admin/stats')).status()).toBe(403);
  await player.ctx.close();

  const boss = await as('boss@example.com|The Boss');
  await expect(boss.page.getByRole('tab', { name: /Overview/ })).toBeVisible();
  await expect(boss.page.locator('.stat')).toHaveCount(5);
  await boss.page.getByRole('tab', { name: /Users/ }).click();
  await expect(boss.page.locator('.admintable')).toContainText('The Boss');
  await boss.page.getByRole('tab', { name: /Audit log/ }).click();
  await expect(boss.page.locator('#adminpane')).toBeVisible();
  await boss.ctx.close();
});
