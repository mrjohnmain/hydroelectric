import { describe, it, expect, vi, afterEach } from 'vitest';
import { Account, GoogleIdentity } from '../src/account';
import { mountAccountUi } from '../src/accountUi';
import { store } from '../src/store';
import { fakeServer } from './fakeServer';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers(); });

function setup(srvOpts = {}, google?: Partial<GoogleIdentity> | 'fail') {
  document.body.innerHTML = '<nav><button id="b" hidden></button></nav><div id="root"></div>';
  const srv = fakeServer(srvOpts), reload = vi.fn();
  const account = new Account({ fetch: srv.fetch, reload, setTimer: () => 0, clearTimer: () => {} });
  const calls: { init: unknown[]; render: unknown[] } = { init: [], render: [] };
  let cb: ((r: { credential: string }) => void) | null = null;
  const gis: GoogleIdentity = { initialize: o => { calls.init.push(o); cb = o.callback; }, renderButton: (el, o) => { calls.render.push(o); el.innerHTML = '<div id="fake-google">G</div>'; }, ...(google === 'fail' ? {} : google) };
  const loadGoogle = google === 'fail' ? () => Promise.reject(new Error('blocked')) : () => Promise.resolve(gis);
  const button = document.getElementById('b')!, root = document.getElementById('root')!;
  const ui = mountAccountUi({ account, button, root, loadGoogle });
  return { srv, account, button, root, ui, calls, reload, pick: (c: string) => cb!({ credential: c }) };
}

describe('account button and dialog', () => {
  it('is hidden until the server offers sign-in', async () => {
    const s = setup(); expect(s.button.hidden).toBe(true);
    await s.account.init(); expect(s.button.hidden).toBe(false);
    expect(s.button.textContent).toBe('👤Sign in'); expect(s.button.getAttribute('aria-label')).toMatch(/Sign in/);
  });
  it('stays hidden on a static host with no API', async () => {
    const s = setup({ auth: false }); await s.account.init(); expect(s.button.hidden).toBe(true);
  });
  it('opens an accessible dialog with Google’s button, explaining what is stored', async () => {
    const s = setup(); await s.account.init(); s.button.click(); await flush();
    const dlg = s.root.querySelector('[role=dialog]')!;
    expect(dlg.getAttribute('aria-modal')).toBe('true'); expect(dlg.getAttribute('aria-labelledby')).toBe('acct-title');
    expect(dlg.textContent).toMatch(/name, email address and your game progress/);
    expect(s.root.querySelector('a')!.getAttribute('href')).toBe('../about/#faq');
    expect(s.root.querySelector('#fake-google')).not.toBeNull();
    expect(s.calls.init.length).toBe(1); expect(s.calls.init[0]).toMatchObject({ client_id: 'client-123' });
    expect(s.calls.render[0]).toMatchObject({ theme: 'outline', size: 'large' });
    expect(document.activeElement!.closest('.modal')).not.toBeNull();       // focus moved into the dialog
    s.button.click(); expect(s.root.querySelectorAll('.modal').length).toBe(1);   // opening twice does nothing
  });
  it('closes with the Close button or Escape and returns focus to the header button', async () => {
    const s = setup(); await s.account.init();
    s.button.click(); await flush(); (s.root.querySelector('#acct-close') as HTMLElement).click();
    expect(s.root.innerHTML).toBe(''); expect(document.activeElement).toBe(s.button);
    s.button.click(); await flush(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); expect(s.root.innerHTML).toBe('');
    s.button.click(); await flush(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); expect(s.root.innerHTML).not.toBe('');
    s.ui.close(); s.ui.close(); expect(s.root.innerHTML).toBe('');
  });
  it('signing in through Google switches the dialog to the account view', async () => {
    const s = setup(); await s.account.init(); s.button.click(); await flush();
    s.pick('good'); await flush(); await flush();
    expect(s.root.querySelector('#acct-title')!.textContent).toContain('Ada Lovelace');
    expect(s.root.textContent).toContain('ada@example.com'); expect(s.root.querySelector('[role=status]')!.textContent).toMatch(/Saved to your account/);
    expect(s.button.textContent).toContain('Ada'); expect(s.button.getAttribute('aria-label')).toBe('Account: Ada Lovelace');
  });
  it('shows a failed sign-in as an alert, and reuses Google’s initialisation', async () => {
    const s = setup(); await s.account.init(); s.button.click(); await flush();
    s.pick('nope'); await flush(); await flush();
    expect(s.root.querySelector('[role=alert]')!.textContent).toMatch(/did not work/);
    s.ui.close(); s.button.click(); await flush(); expect(s.calls.init.length).toBe(1);
  });
  it('says so if Google’s script cannot be loaded', async () => {
    const s = setup({}, 'fail'); await s.account.init(); s.button.click(); await flush();
    expect(s.root.querySelector('#google-button [role=alert]')!.textContent).toMatch(/could not be loaded/);
  });
  it('shows an avatar when Google provides one, escaping names', async () => {
    const s = setup({ signedIn: true }); s.srv.user.picture = 'https://lh3.googleusercontent.com/a.png'; s.srv.user.name = '<b>Eve</b> Smith';
    await s.account.init();
    expect(s.button.querySelector('img')!.getAttribute('src')).toBe('https://lh3.googleusercontent.com/a.png');
    s.button.click(); expect(s.root.querySelector('b')).toBeNull(); expect(s.root.textContent).toContain('<b>Eve</b> Smith');
  });
  it('syncing, errors and times are announced in the account view', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const s = setup({ signedIn: true }); await s.account.init(); s.button.click();
    const status = () => s.root.querySelector('[role=status]')!.textContent!;
    expect(status()).toContain('just now');
    vi.setSystemTime(1_000_000 + 30_000); (s.account as unknown as { set(p: object): void }).set({}); expect(status()).toContain('30 seconds ago');
    vi.setSystemTime(1_000_000 + 300_000); (s.account as unknown as { set(p: object): void }).set({}); expect(status()).toContain('5 minutes ago');
    (s.account as unknown as { set(p: object): void }).set({ syncing: true }); expect(status()).toBe('Saving…');
    (s.account as unknown as { set(p: object): void }).set({ syncing: false, lastSync: null }); expect(status()).toBe('Signed in');
    (s.account as unknown as { set(p: object): void }).set({ error: 'Could not sync' }); expect(s.root.querySelector('[role=alert]')!.textContent).toBe('Could not sync');
  });
  it('Sync now pushes immediately; focus survives the redraw', async () => {
    const s = setup({ signedIn: true }); await s.account.init(); store.set('hydro.speed', '4'); s.button.click();
    (s.root.querySelector('#acct-sync') as HTMLElement).focus(); (s.root.querySelector('#acct-sync') as HTMLElement).click(); await flush(); await flush();
    expect(s.srv.st.saves['hydro.speed'].value).toBe('4'); expect(document.activeElement!.id).toBe('acct-sync');
  });
  it('signing out closes the dialog; failing to sign out keeps it open', async () => {
    const s = setup({ signedIn: true }); await s.account.init(); s.button.click();
    s.srv.st.offline = true; (s.root.querySelector('#acct-out') as HTMLElement).click(); await flush(); await flush();
    expect(s.root.querySelector('.modal')).not.toBeNull();
    s.srv.st.offline = false; (s.account as unknown as { set(p: object): void }).set({ error: null });
    (s.root.querySelector('#acct-out') as HTMLElement).click(); await flush(); await flush(); await flush();
    expect(s.root.innerHTML).toBe(''); expect(s.reload).toHaveBeenCalled();
  });
  it('deleting the account asks first', async () => {
    const s = setup({ signedIn: true }); await s.account.init(); s.button.click();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    (s.root.querySelector('#acct-del') as HTMLElement).click(); await flush();
    expect(confirmSpy.mock.calls[0][0]).toMatch(/cannot be undone/); expect(s.srv.st.deleted).toBe(false);
    confirmSpy.mockReturnValue(true);
    s.srv.st.fail.add('DELETE /api/me'); (s.root.querySelector('#acct-del') as HTMLElement).click(); await flush(); await flush();
    expect(s.root.querySelector('.modal')).not.toBeNull();
    s.srv.st.fail.clear(); (s.account as unknown as { set(p: object): void }).set({ error: null });
    (s.root.querySelector('#acct-del') as HTMLElement).click(); await flush(); await flush(); await flush();
    expect(s.srv.st.deleted).toBe(true); expect(s.root.innerHTML).toBe('');
  });
  it('honours a custom privacy link', async () => {
    document.body.innerHTML = '<button id="b" hidden></button><div id="root"></div>';
    const srv = fakeServer(); const account = new Account({ fetch: srv.fetch });
    mountAccountUi({ account, button: document.getElementById('b')!, root: document.getElementById('root')!, loadGoogle: () => new Promise(() => {}), privacyHref: '/privacy' });
    await account.init(); document.getElementById('b')!.click();
    expect(document.querySelector('a')!.getAttribute('href')).toBe('/privacy');
  });
});
