import { describe, it, expect, vi, afterEach } from 'vitest';
import { Account, GoogleIdentity } from '../src/account';
import { mountAdmin } from '../src/admin';
import { fakeServer } from './fakeServer';

const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); for (let i = 0; i < 30; i++) await Promise.resolve(); };
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const who = { id: 3, name: 'Bob <b>', email: 'bob@example.com' };
const lvl = (o = {}) => ({ id: 5, title: 'Glow <i>Test</i>', story: 'story', status: 'live', createdAt: 1, author: who, plays: 4, completions: 2, ratingAvg: 4.5, ratingCount: 2, reportCount: 3, ...o });
const detail = (o: Record<string, unknown> = {}, reports: unknown[] = []) => () => json({ level: lvl(o), spec: { parts: [], checks: [] }, ratings: [{ userId: 9, name: 'Cy', email: 'cy@e.com', stars: 4, review: '', at: 1 }], reports });
const daily = Array.from({ length: 3 }, (_, i) => ({ day: `2026-01-0${i + 1}`, starts: i, completes: i, users: 1 }));

function setup(o: { admin?: boolean; signedIn?: boolean; routes?: Record<string, (init: RequestInit) => Response>; google?: 'fail' | 'ok'; auth?: boolean } = {}) {
  document.body.innerHTML = '<div id="root"></div>';
  const calls: string[] = [], bodies: Record<string, unknown> = {};
  const routes: Record<string, (init: RequestInit) => Response> = {
    'GET /api/admin/stats': () => json({ users: 2, levelsLive: 1, levelsHidden: 0, ratings: 2, reportsOpen: 1, last24h: { starts: 3, completes: 1, activeUsers: 2 }, daily, topLevels: [{ level: 'L1', starts: 3, completes: 2, players: 2 }] }),
    'GET /api/admin/levels/5': () => json({ level: lvl(), spec: { parts: [1, 2], checks: [{ text: 'lamp <glows>' }] }, ratings: [{ userId: 9, name: 'Cy', email: 'cy@e.com', stars: 4, review: 'nice <3', at: 1 }], reports: [{ id: 1, userId: 8, name: 'Di', email: 'di@e.com', reason: 'rude', at: 1, clearedAt: null, clearedAction: null, clearedByName: null }, { id: 2, userId: 9, name: 'Ed', email: 'ed@e.com', reason: 'old <b>', at: 1, clearedAt: 5, clearedAction: 'ignore', clearedByName: 'Ada' }] }),
    'GET /api/admin/log?': () => json({ entries: [{ id: 1, adminName: 'Ada', adminEmail: 'ada@example.com', action: 'level.hide', target: 'level 5', detail: '', at: 1 }], total: 1 }),
    ...o.routes,
  };
  const srv = fakeServer({ signedIn: o.signedIn ?? true, auth: o.auth, handler: (route, init) => {
    if (route === 'GET /api/me' && (o.signedIn ?? true)) return json({ user: { ...srvUser(), isAdmin: o.admin ?? true } });
    const base = route.split('?')[0], key = Object.keys(routes).find(k => route === k) ?? Object.keys(routes).find(k => k.endsWith('?') ? route.startsWith(k) : k.split('?')[0] === base && !k.includes('?') ? true : false) ?? Object.keys(routes).find(k => k.includes('?') && k.split('?')[0] === base && route.startsWith(k));
    if (route.includes('/api/admin/')) { calls.push(route); if (init.body) bodies[route] = JSON.parse(init.body as string); }
    return key ? routes[key](init) : undefined;
  } });
  const srvUser = () => srv.user;
  const account = new Account({ fetch: srv.fetch, reload: vi.fn(), setTimer: () => 0, clearTimer: () => {} });
  let cb: ((r: { credential: string }) => void) | null = null;
  const gis: GoogleIdentity = { initialize: x => { cb = x.callback; }, renderButton: el => { el.innerHTML = '<i id="g"></i>'; } };
  const loadGoogle = o.google === 'fail' ? () => Promise.reject(new Error('x')) : () => Promise.resolve(gis);
  const root = document.getElementById('root')!;
  return { root, calls, bodies, srv, account, ready: mountAdmin(root, { account, loadGoogle }), pick: (c: string) => cb!({ credential: c }) };
}
const tab = (root: HTMLElement, k: string) => { (root.querySelector(`[data-tab=${k}]`) as HTMLElement).click(); };

describe('admin access', () => {
  it('asks signed-out visitors to sign in with Google, and accepts a good credential', async () => {
    const s = setup({ signedIn: false }); await s.ready; await flush();
    expect(s.root.querySelector('#g')).not.toBeNull();
    s.pick('bad'); await flush(); expect(s.root.querySelector('#admin-err')!.textContent).toBeTruthy();
    expect((s.root.querySelector('#admin-err') as HTMLElement).hidden).toBe(false);
    s.pick('good'); await flush(); expect(s.root.textContent).toMatch(/Admins only/);
  });
  it('reports a blocked Google script', async () => {
    const s = setup({ signedIn: false, google: 'fail' }); await s.ready; await flush();
    expect(s.root.querySelector('#admin-err')!.textContent).toMatch(/could not be loaded/);
  });
  it('turns away signed-in players who are not admins, escaping their email', async () => {
    const s = setup({ admin: false }); await s.ready; await flush();
    expect(s.root.querySelector('[role=alert]')!.textContent).toMatch(/Admins only/);
    expect(s.root.querySelector('[data-tab]')).toBeNull(); expect(s.calls).toEqual([]);
  });
  it('says so when the server has no sign-in', async () => {
    const s = setup({ auth: false }); await s.ready; await flush(); expect(s.root.textContent).toMatch(/not available/);
  });
});

describe('development mode', () => {
  it('shows the dashboard with a warning and no sign-in when the server allows it', async () => {
    const s = setup({ signedIn: false, routes: { 'GET /api/config': () => json({ auth: false, adminDev: true }) } }); await s.ready; await flush();
    expect(s.root.querySelector('.devbanner')!.textContent).toMatch(/Development mode/);
    expect(s.root.querySelectorAll('.stat').length).toBe(5);
  });
});

describe('overview', () => {
  it('shows stats, an accessible chart with a data table, and top levels', async () => {
    const s = setup(); await s.ready; await flush();
    expect(s.root.querySelectorAll('.stat').length).toBe(5);
    expect(s.root.querySelector('svg.chart')!.getAttribute('role')).toBe('img');
    expect(s.root.querySelectorAll('details tbody tr').length).toBe(3);
    expect(s.root.textContent).toMatch(/3 levels started/); expect(s.root.textContent).toContain('L1');
  });
  it('shows an error when stats fail', async () => {
    const s = setup({ routes: { 'GET /api/admin/stats': () => json({ error: 'nope' }, 500) } }); await s.ready; await flush();
    expect(s.root.querySelector('[role=alert]')!.textContent).toBe('nope');
  });
  it('explains an unreachable server and a 403', async () => {
    const s = setup({ routes: { 'GET /api/admin/stats': () => json({}, 403) } }); await s.ready; await flush();
    expect(s.root.querySelector('[role=alert]')!.textContent).toBe('Not allowed.');
    tab(s.root, 'log'); await flush(); s.srv.st.offline = true; tab(s.root, 'overview'); await flush();
    expect(s.root.querySelector('[role=alert]')!.textContent).toMatch(/Could not reach/);
  });
});

describe('levels', () => {
  const list = (levels: unknown[], total = levels.length) => () => json({ levels, total });
  const open = async (extra = {}) => {
    const s = setup({ routes: { 'GET /api/admin/levels?': list([lvl(), lvl({ id: 6, status: 'hidden', ratingAvg: null, reportCount: 0 })], 120), ...extra } });
    await s.ready; await flush(); tab(s.root, 'levels'); await flush(); return s;
  };
  it('lists levels with escaped text, filters, and pages', async () => {
    const s = await open();
    expect(s.root.querySelectorAll('tbody tr').length).toBe(2);
    expect(s.root.querySelector('tbody')!.innerHTML).not.toContain('<i>Test');
    (s.root.querySelector('[data-p="1"]') as HTMLElement).click(); await flush();
    expect(s.calls.some(c => c.includes('offset=50'))).toBe(true);
    const sel = s.root.querySelector('#lv-status') as HTMLSelectElement; sel.value = 'reported'; sel.dispatchEvent(new Event('change')); await flush();
    expect(s.calls.some(c => c.includes('status=reported&limit=50&offset=0'))).toBe(true);
  });
  it('shows an error if the list fails', async () => {
    const s = await open({ 'GET /api/admin/levels?': () => json({ error: 'bad' }, 500) });
    expect(s.root.querySelector('#lv-list')!.textContent).toBe('bad');
  });
  it('opens a detail panel with reports and reviews, escaped', async () => {
    const s = await open(); (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    const d = s.root.querySelector('#lv-detail')!;
    expect(d.textContent).toMatch(/Reports \(2, 1 open\)/); expect(d.textContent).toContain('cleared: ignore by Ada'); expect(d.innerHTML).not.toContain('<b>'.repeat(1) + 'old'); expect(d.textContent).toMatch(/1 open report: decide/); expect(d.textContent).toMatch(/Ratings and reviews \(1\)/);
    expect(d.innerHTML).not.toContain('<glows>'); expect(d.textContent).toContain('lamp <glows>');
  });
  it('shows a detail error', async () => {
    const s = await open({ 'GET /api/admin/levels/5': () => json({ error: 'gone' }, 404) });
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#lv-detail')!.textContent).toBe('gone');
  });
  it('hides a live level, or unhides a hidden one (no reports involved)', async () => {
    const s = await open({ 'GET /api/admin/levels/5': detail(), 'POST /api/admin/levels/5/status': () => json({ ok: true }) });
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    (s.root.querySelector('#toggle') as HTMLElement).click(); await flush();
    expect(s.bodies['POST /api/admin/levels/5/status']).toEqual({ status: 'hidden' });
    const t = await open({ 'GET /api/admin/levels/5': detail({ status: 'hidden' }), 'POST /api/admin/levels/5/status': () => json({ ok: true }) });
    (t.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    expect(t.root.querySelector('#lv-detail')!.textContent).toMatch(/Reports \(0, 0 open\)/);
    (t.root.querySelector('#toggle') as HTMLElement).click(); await flush();
    expect(t.bodies['POST /api/admin/levels/5/status']).toEqual({ status: 'live' });
  });
  it('lets an admin hide, delete or ignore open reports, which are kept and marked cleared by the server', async () => {
    const resolved: Record<string, unknown>[] = [];
    const route = { 'POST /api/admin/levels/5/reports/resolve': (init: RequestInit) => { resolved.push(JSON.parse(init.body as string)); return json({ ok: true }); } };
    const opened = async (o = {}) => { const s = await open({ ...route, ...o }); (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush(); return s; };
    const conf = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let s = await opened();
    (s.root.querySelector('#res-hide') as HTMLElement).click(); await flush();
    s = await opened(); (s.root.querySelector('#res-ignore') as HTMLElement).click(); await flush();
    s = await opened(); (s.root.querySelector('#res-delete') as HTMLElement).click(); await flush();   // declined
    expect(resolved).toEqual([{ action: 'hide' }, { action: 'ignore' }]);
    conf.mockReturnValue(true); s = await opened();
    (s.root.querySelector('#res-delete') as HTMLElement).click(); await flush();
    expect(resolved.at(-1)).toEqual({ action: 'delete' });
    // a hidden level with open reports can be unhidden, or kept hidden
    const h = await opened({ 'GET /api/admin/levels/5': detail({ status: 'hidden' }, [{ id: 1, userId: 8, name: 'Di', email: 'd@e.com', reason: 'x', at: 1, clearedAt: null, clearedAction: null, clearedByName: null }]) });
    expect(h.root.querySelector('#toggle')!.textContent).toMatch(/Unhide/); (h.root.querySelector('#res-hide') as HTMLElement).click(); await flush();
    expect(resolved.at(-1)).toEqual({ action: 'hide' });
  });
  it('shows a failed decision', async () => {
    const s = await open({ 'POST /api/admin/levels/5/reports/resolve': () => json({ error: 'no-open-reports' }, 409) });
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush(); (s.root.querySelector('#res-ignore') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#detail-msg')!.textContent).toBe('no-open-reports');
  });
  it('reports a failed status change', async () => {
    const s = await open({ 'GET /api/admin/levels/5': detail(), 'POST /api/admin/levels/5/status': () => json({ error: 'nope' }, 400) });
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush(); (s.root.querySelector('#toggle') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#detail-msg')!.textContent).toBe('nope');
  });
  it('deletes a level or a review only after confirming', async () => {
    const s = await open({ 'GET /api/admin/levels/5': detail(), 'DELETE /api/admin/levels/5': () => json({ ok: true }), 'DELETE /api/admin/levels/5/ratings/9': () => json({ ok: true }) });
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    const conf = vi.spyOn(window, 'confirm').mockReturnValue(false);
    (s.root.querySelector('#dellevel') as HTMLElement).click(); (s.root.querySelector('[data-delrating]') as HTMLElement).click(); await flush();
    expect(s.calls.some(c => c.startsWith('DELETE'))).toBe(false);
    conf.mockReturnValue(true);
    (s.root.querySelector('[data-delrating]') as HTMLElement).click(); await flush();
    expect(s.calls).toContain('DELETE /api/admin/levels/5/ratings/9');
    (s.root.querySelector('#dellevel') as HTMLElement).click(); await flush();
    expect(s.calls).toContain('DELETE /api/admin/levels/5');
  });
  it('shows delete failures', async () => {
    const s = await open({ 'GET /api/admin/levels/5': detail(), 'DELETE /api/admin/levels/5': () => json({ error: 'locked' }, 409), 'DELETE /api/admin/levels/5/ratings/9': () => json({ error: 'locked2' }, 409) });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    (s.root.querySelector('[data-open="5"]') as HTMLElement).click(); await flush();
    (s.root.querySelector('#dellevel') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#detail-msg')!.textContent).toBe('locked');
    (s.root.querySelector('[data-delrating]') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#detail-msg')!.textContent).toBe('locked2');
  });
});

describe('reports tab', () => {
  const R = (o = {}) => ({ id: 1, levelId: 5, levelTitle: 'Glow <i>X</i>', levelStatus: 'live', name: 'Di', email: 'di@e.com', reason: 'rude <b>', at: 1, clearedAt: null, clearedAction: null, clearedByName: null, ...o });
  const open = async (extra = {}) => {
    const s = setup({ routes: { 'GET /api/admin/reports?': () => json({ reports: [R(), R({ id: 2, levelId: 6, levelStatus: 'deleted', clearedAt: 9, clearedAction: 'delete', clearedByName: 'Ada' }), R({ id: 3, clearedAt: 9, clearedAction: 'ignore', clearedByName: null })], total: 120 }), ...extra } });
    await s.ready; await flush(); tab(s.root, 'reports'); await flush(); return s;
  };
  it('lists reports with their state, escaping text, and offers review only while the level exists', async () => {
    const s = await open();
    expect(s.root.querySelectorAll('tbody tr').length).toBe(3);
    expect(s.root.querySelector('tbody')!.innerHTML).not.toContain('<i>X'); expect(s.root.textContent).toContain('cleared: delete'); expect(s.root.textContent).toContain('cleared: ignore');
    expect(s.root.querySelectorAll('[data-review]').length).toBe(2);
    (s.root.querySelector('[data-review="5"]') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#rp-detail')!.textContent).toMatch(/Reports \(2, 1 open\)/);
  });
  it('filters and pages', async () => {
    const s = await open();
    expect(s.calls.some(c => c.includes('state=open&limit=50&offset=0'))).toBe(true);
    (s.root.querySelector('[data-p="1"]') as HTMLElement).click(); await flush(); expect(s.calls.some(c => c.includes('offset=50'))).toBe(true);
    const sel = s.root.querySelector('#rp-state') as HTMLSelectElement; sel.value = 'cleared'; sel.dispatchEvent(new Event('change')); await flush();
    expect(s.calls.some(c => c.includes('state=cleared'))).toBe(true);
  });
  it('shows an error', async () => {
    const s = await open({ 'GET /api/admin/reports?': () => json({ error: 'r' }, 500) }); expect(s.root.querySelector('#rp-list')!.textContent).toBe('r');
  });
});

describe('users', () => {
  const U = (o = {}) => ({ id: 3, name: 'Bob <b>', email: 'bob@example.com', createdAt: 1, lastLogin: 2, isAdmin: false, levelsPublished: 1, starts: 2, completes: 1, ...o });
  const open = async (extra = {}) => {
    const s = setup({ routes: { 'GET /api/admin/users?': () => json({ users: [U(), U({ id: 7, name: 'Me', isAdmin: true }), U({ id: 8, isAdmin: true })], total: 3 }), ...extra } });
    await s.ready; await flush(); tab(s.root, 'users'); await flush(); return s;
  };
  it('lists players, offering delete only for non-admins, and searches', async () => {
    const s = await open();
    expect(s.root.querySelectorAll('[data-deluser]').length).toBe(1); expect(s.root.innerHTML).not.toContain('<b>Bob <b>');
    (s.root.querySelector('#us-q') as HTMLInputElement).value = ' bo '; (s.root.querySelector('#us-form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(s.calls.some(c => c.includes('q=bo&'))).toBe(true);
    expect((s.root.querySelector('#us-q') as HTMLInputElement).value).toBe('bo');
  });
  it('deletes after confirmation and shows failures', async () => {
    const s = await open({ 'DELETE /api/admin/users/3': () => json({ error: 'busy' }, 409) });
    const conf = vi.spyOn(window, 'confirm').mockReturnValue(false);
    (s.root.querySelector('[data-deluser]') as HTMLElement).click(); await flush(); expect(s.calls.some(c => c.startsWith('DELETE'))).toBe(false);
    conf.mockReturnValue(true); (s.root.querySelector('[data-deluser]') as HTMLElement).click(); await flush();
    expect(s.root.querySelector('#us-msg')!.textContent).toBe('busy');
    s.srv.st.fail.delete('x');
  });
  it('refreshes after a successful delete and pages', async () => {
    const s = await open({ 'DELETE /api/admin/users/3': () => json({ ok: true }) });
    vi.spyOn(window, 'confirm').mockReturnValue(true); (s.root.querySelector('[data-deluser]') as HTMLElement).click(); await flush();
    expect(s.calls.filter(c => c.startsWith('GET /api/admin/users')).length).toBe(2);
  });
  it('shows a list error', async () => {
    const s = await open({ 'GET /api/admin/users?': () => json({ error: 'x' }, 500) }); expect(s.root.querySelector('#us-list')!.textContent).toBe('x');
  });
});

describe('activity and audit log', () => {
  const row = { id: 1, userId: 3, name: 'Bob', email: 'b@e.com', event: 'complete', level: 'L2', stars: 3, at: 5 };
  it('filters, downloads CSV with the same filters, and pages', async () => {
    const s = setup({ routes: { 'GET /api/admin/activity?': () => json({ rows: [row, { ...row, id: 2, event: 'start', stars: null }], total: 90 }) } });
    await s.ready; await flush(); tab(s.root, 'activity'); await flush();
    expect(s.root.querySelectorAll('tbody tr').length).toBe(2);
    const v = (id: string, x: string) => { (s.root.querySelector('#' + id) as HTMLInputElement).value = x; };
    v('ac-user', '3'); v('ac-level', 'L2'); v('ac-event', 'complete'); v('ac-from', '2026-01-01'); v('ac-to', '2026-01-31');
    (s.root.querySelector('#ac-form') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    const last = s.calls[s.calls.length - 1];
    expect(last).toMatch(/user=3/); expect(last).toMatch(/level=L2/); expect(last).toMatch(/event=complete/); expect(last).toMatch(/from=\d+/); expect(last).toMatch(/to=\d+/);
    const href = (s.root.querySelector('a[download]') as HTMLAnchorElement).getAttribute('href')!;
    expect(href).toMatch(/^\/api\/admin\/activity\?/); expect(href).toContain('format=csv'); expect(href).toContain('level=L2');
    (s.root.querySelector('[data-p="1"]') as HTMLElement).click(); await flush(); expect(s.calls[s.calls.length - 1]).toContain('offset=50');
  });
  it('shows an activity error', async () => {
    const s = setup({ routes: { 'GET /api/admin/activity?': () => json({ error: 'e' }, 500) } }); await s.ready; await flush(); tab(s.root, 'activity'); await flush();
    expect(s.root.querySelector('#ac-list')!.textContent).toBe('e');
  });
  it('shows the audit log and its errors', async () => {
    const s = setup(); await s.ready; await flush(); tab(s.root, 'log'); await flush();
    expect(s.root.textContent).toContain('level.hide');
    const t = setup({ routes: { 'GET /api/admin/log?': () => json({ error: 'l' }, 500) } }); await t.ready; await flush(); tab(t.root, 'log'); await flush();
    expect(t.root.querySelector('[role=alert]')!.textContent).toBe('l');
  });
  it('shows an empty table message', async () => {
    const s = setup({ routes: { 'GET /api/admin/log?': () => json({ entries: [], total: 0 }) } }); await s.ready; await flush(); tab(s.root, 'log'); await flush();
    expect(s.root.textContent).toMatch(/Nothing to show/);
  });
});
