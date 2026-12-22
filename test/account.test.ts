import { describe, it, expect, vi, afterEach } from 'vitest';
import { Account, loadGoogleIdentity } from '../src/account';
import { store } from '../src/store';
import { fakeServer } from './fakeServer';

const mk = (srv = fakeServer({ signedIn: false })) => {
  const timers: { fn: () => void; ms: number }[] = [];
  const reload = vi.fn();
  const a = new Account({ fetch: srv.fetch, reload, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  return { a, srv, reload, timers };
};
afterEach(() => { vi.restoreAllMocks(); document.head.innerHTML = ''; delete (window as unknown as Record<string, unknown>).google; });

describe('Account', () => {
  it('stays unavailable when the server has no sign-in, is unreachable, or errors', async () => {
    const off = mk(fakeServer({ auth: false })); await off.a.init(); expect(off.a.state.available).toBe(false);
    const down = fakeServer(); down.st.offline = true; const d = mk(down); await d.a.init(); expect(d.a.state.available).toBe(false);
    const bad = fakeServer(); bad.st.fail.add('GET /api/config'); const b = mk(bad); await b.a.init(); expect(b.a.state.available).toBe(false);
    const noId = new Account({ fetch: (async () => new Response(JSON.stringify({ auth: true }), { status: 200 })) as never }); await noId.init(); expect(noId.state.available).toBe(false);
  });
  it('offers sign-in when configured, and notices an existing session', async () => {
    const s = mk(); await s.a.init();
    expect(s.a.state).toMatchObject({ available: true, clientId: 'client-123', user: null });
    const t = mk(fakeServer({ signedIn: true })); await t.a.init();
    expect(t.a.state.user!.name).toBe('Ada Lovelace'); expect(t.a.state.lastSync).not.toBeNull();
  });
  it('signs in with a Google credential and sends this device’s progress to the server', async () => {
    localStorage.clear(); store.set('hydro.progress', JSON.stringify({ stars: { 1: 3 }, seen: [1], unlockAll: false }));
    const s = mk(); await s.a.init();
    const seen: boolean[] = []; s.a.onChange(st => seen.push(st.syncing));
    expect(await s.a.signIn('good')).toBe(true);
    expect(s.a.state.user!.email).toBe('ada@example.com');
    expect(JSON.parse(s.srv.st.saves['hydro.progress'].value!).stars).toEqual({ 1: 3 });
    expect(seen).toContain(true);
    expect(s.reload).not.toHaveBeenCalled();                           // nothing new came down, so no reload
    // the request carried the headers the server requires
    expect(s.srv.st.calls).toContain('POST /api/auth/google');
  });
  it('merges server progress into this device and reloads once so the game sees it', async () => {
    store.set('hydro.progress', JSON.stringify({ stars: { 1: 1 }, seen: [1] }));
    const srv = fakeServer({ signedIn: true, saves: { 'hydro.progress': { value: JSON.stringify({ stars: { 1: 3, 2: 2 }, seen: [1, 2] }), updatedAt: Date.now() + 5000 }, 'hydro.board.2': { value: '{"parts":[]}', updatedAt: 1 } } });
    const s = mk(srv); await s.a.init();
    expect(JSON.parse(store.get('hydro.progress')!).stars).toEqual({ 1: 3, 2: 2 });
    expect(store.get('hydro.board.2')).toBe('{"parts":[]}');
    expect(s.reload).toHaveBeenCalledTimes(1);
    await s.a.sync(); expect(s.reload).toHaveBeenCalledTimes(1);          // already in step: no second reload
  });
  it('reports failed and forbidden sign-ins without signing in', async () => {
    const s = mk(); await s.a.init();
    expect(await s.a.signIn('nope')).toBe(false); expect(s.a.state.error).toMatch(/did not work/);
    expect(await s.a.signIn('forbidden')).toBe(false); expect(s.a.state.error).toMatch(/not allowed/);
    s.srv.st.offline = true; expect(await s.a.signIn('good')).toBe(false); expect(s.a.state.error).toMatch(/reach the server/);
    expect(s.a.state.user).toBeNull();
  });
  it('pushes local edits after a short pause, batching them, and not when signed out', async () => {
    const out = mk(); store.set('hydro.speed', '2'); expect(out.timers.length).toBe(0);     // signed out: nothing scheduled
    const s = mk(); await s.a.init(); await s.a.signIn('good'); s.srv.st.calls.length = 0;
    store.set('hydro.speed', '4'); store.set('hydro.draft', '{"title":"x"}');
    expect(s.timers.length).toBe(2); expect(s.timers[0].ms).toBe(1500);
    s.timers.at(-1)!.fn(); await s.a.sync();
    expect(s.srv.st.saves['hydro.speed'].value).toBe('4'); expect(s.srv.st.saves['hydro.draft'].value).toBe('{"title":"x"}');
    expect(s.srv.st.calls.filter(c => c === 'PUT /api/saves').length).toBeGreaterThanOrEqual(1);
  });
  it('shares one sync between simultaneous callers', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init(); s.srv.st.calls.length = 0;
    await Promise.all([s.a.sync(), s.a.sync(), s.a.sync()]);
    expect(s.srv.st.calls.filter(c => c === 'GET /api/saves').length).toBe(1);
    expect(await mk().a.sync()).toBe(false);                                  // signed out: nothing to do
  });
  it('keeps playing when the server is unreachable or errors, and says so', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init();
    s.srv.st.offline = true; store.set('hydro.speed', '8'); await s.a.sync();
    expect(s.a.state.error).toMatch(/safe on this device/); expect(store.get('hydro.speed')).toBe('8');
    s.srv.st.offline = false; s.srv.st.fail.add('GET /api/saves'); await s.a.sync(); expect(s.a.state.error).not.toBeNull();
    s.srv.st.fail.clear(); s.srv.st.fail.add('PUT /api/saves'); store.set('hydro.speed', '2'); await s.a.sync(); expect(s.a.state.error).not.toBeNull();
    s.srv.st.fail.clear(); await s.a.sync(); expect(s.a.state.error).toBeNull(); expect(s.srv.st.saves['hydro.speed'].value).toBe('2');
  });
  it('drops the session (but keeps local data) if the server says we are signed out', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init();
    s.srv.st.signedIn = false; await s.a.sync();
    expect(s.a.state.user).toBeNull(); expect(s.a.state.error).toMatch(/signed out/);
    const t = mk(fakeServer({ signedIn: true })); await t.a.init();
    const real = t.srv.fetch; let first = true;
    (t.a as unknown as { f: typeof fetch }).f = (async (u: string, i: RequestInit) => { if (i?.method === 'PUT' && first) { first = false; t.srv.st.signedIn = false; } return real(u, i); }) as never;
    store.set('hydro.speed', '4'); await t.a.sync(); expect(t.a.state.user).toBeNull();
  });
  it('flush() pushes pending edits immediately (page hidden), and does nothing when nothing is pending', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init(); s.srv.st.calls.length = 0;
    expect(await s.a.flush()).toBe(false); expect(s.srv.st.calls.length).toBe(0);
    store.set('hydro.speed', '4'); await s.a.flush(); expect(s.srv.st.saves['hydro.speed'].value).toBe('4');
  });
  it('sign out saves first, then clears this device’s copy and reloads', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init();
    store.set('hydro.progress', JSON.stringify({ stars: { 1: 2 }, seen: [1] }));
    expect(await s.a.signOut()).toBe(true);
    expect(JSON.parse(s.srv.st.saves['hydro.progress'].value!).stars).toEqual({ 1: 2 });
    expect(store.get('hydro.progress')).toBeNull(); expect(s.a.state.user).toBeNull(); expect(s.reload).toHaveBeenCalled();
    expect(s.srv.st.signedIn).toBe(false);
  });
  it('sign out refuses to wipe local data if it could not be saved', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init();
    store.set('hydro.speed', '4'); s.srv.st.offline = true;
    expect(await s.a.signOut()).toBe(false); expect(store.get('hydro.speed')).toBe('4'); expect(s.a.state.user).not.toBeNull();
    s.srv.st.offline = false; s.a.state.error = null;
    const orig = s.srv.fetch; (s.a as unknown as { f: typeof fetch }).f = (async (u: string, i: RequestInit) => { if (u === '/api/auth/logout') throw new Error('x'); return orig(u, i); }) as never;
    expect(await s.a.signOut()).toBe(false); expect(store.get('hydro.speed')).toBe('4');
    expect(await mk().a.signOut()).toBe(true);                                 // signed out already: still tidies up
  });
  it('deletes the account and tells the player when it cannot', async () => {
    const s = mk(fakeServer({ signedIn: true })); await s.a.init();
    s.srv.st.fail.add('DELETE /api/me'); expect(await s.a.deleteAccount()).toBe(false); expect(s.a.state.error).toMatch(/Could not delete/);
    s.srv.st.fail.clear(); s.srv.st.offline = true; expect(await s.a.deleteAccount()).toBe(false); expect(s.a.state.error).toMatch(/reach the server/);
    s.srv.st.offline = false; store.set('hydro.speed', '4');
    expect(await s.a.deleteAccount()).toBe(true); expect(s.srv.st.deleted).toBe(true); expect(s.a.state.user).toBeNull();
    expect(store.get('hydro.speed')).toBe('4');                                // this device's copy is kept
    expect(await mk(fakeServer({ signedIn: false })).a.deleteAccount()).toBe(true);   // 401 counts as already gone
  });
  it('uses the global fetch and a real page reload by default', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ auth: false }), { status: 200 })); vi.stubGlobal('fetch', f);
    const a = new Account(); await a.init(); expect(f).toHaveBeenCalledWith('/api/config', expect.objectContaining({ credentials: 'same-origin' }));
    vi.unstubAllGlobals();
  });
  it('real timers are used by default for the debounce', async () => {
    vi.useFakeTimers();
    const srv = fakeServer({ signedIn: true }); const a = new Account({ fetch: srv.fetch, reload: () => {} }); await a.init();
    store.set('hydro.speed', '2'); store.set('hydro.speed', '4');
    await vi.advanceTimersByTimeAsync(1600);
    expect(srv.st.saves['hydro.speed'].value).toBe('4');
    vi.useRealTimers();
  });
});

describe('loadGoogleIdentity', () => {
  it('reuses Google’s script if it is already there', async () => {
    const id = { initialize() {}, renderButton() {} };
    (window as unknown as Record<string, unknown>).google = { accounts: { id } };
    expect(await loadGoogleIdentity()).toBe(id);
  });
  it('adds the script on demand and resolves when it loads', async () => {
    const p = loadGoogleIdentity();
    const s = document.head.querySelector('script')!; expect(s.src).toBe('https://accounts.google.com/gsi/client');
    const id = { initialize() {}, renderButton() {} };
    (window as unknown as Record<string, unknown>).google = { accounts: { id } };
    s.onload!(new Event('load')); expect(await p).toBe(id);
  });
  it('rejects if the script fails or does not provide the API', async () => {
    const p1 = loadGoogleIdentity(); document.head.querySelector('script')!.onerror!(new Event('error')); await expect(p1).rejects.toThrow(/could not be loaded/);
    document.head.innerHTML = '';
    const p2 = loadGoogleIdentity(); document.head.querySelector('script')!.onload!(new Event('load')); await expect(p2).rejects.toThrow(/did not load/);
  });
});
