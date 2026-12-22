// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { csvCell, likeEscape } from '../../server/admin.js';
import { alice, bob, goodSpec, startApp, T0, testConfig, type Harness } from './helpers.js';

const carol = { sub: 'sub-carol', email: 'carol@school.org', email_verified: true, name: 'Carol 100%_Done' };
const erin = { sub: 'sub-erin', email: 'Erin@School.org', email_verified: true, name: 'Erin Admin' };
const evil = { sub: 'sub-evil', email: 'evil@x.io', email_verified: true, name: '=HYPERLINK("http://x")' };
const IDS = { alice, bob, carol, erin, evil };
const DAY = 86_400_000;

let h: Harness;
afterEach(async () => { await h?.close(); h = undefined as never; });

interface Ctx { a: string; b: string; c: string; e: string }
const ENV = { ADMIN_EMAILS: ' ALICE@school.org, erin@school.org nobody ,, ' };

/** alice(1, admin), bob(2), carol(3), erin(4, admin). */
async function boot(env: Record<string, string> = ENV): Promise<Ctx> {
  h = await startApp({ env, identities: IDS });
  return { a: await h.login('alice'), b: await h.login('bob'), c: await h.login('carol'), e: await h.login('erin') };
}
const get = (cookie: string, path: string) => h.call('GET', `/api/admin${path}`, { cookie });
const post = (cookie: string, path: string, body?: unknown) => h.call('POST', `/api/admin${path}`, { cookie, body });
const del = (cookie: string, path: string) => h.call('DELETE', `/api/admin${path}`, { cookie });

async function level(author: number, title: string, created: number, status = 'live'): Promise<number> {
  const r = await h.db.run('INSERT INTO levels (author_id, title, story, spec, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [author, title, `${title} story`, JSON.stringify(goodSpec({ title })), status, created, created]);
  return r.insertId;
}
const act = (user: number, event: string, key: string, at: number, stars: number | null = null) =>
  h.db.run('INSERT INTO activity (user_id, event, level_key, stars, created_at) VALUES (?, ?, ?, ?, ?)', [user, event, key, stars, at]);
const rate = (lvl: number, user: number, stars: number, review: string | null, at: number) =>
  h.db.run('INSERT INTO ratings (level_id, user_id, stars, review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [lvl, user, stars, review, at, at]);
const report = (lvl: number, user: number, reason: string, at: number) =>
  h.db.run('INSERT INTO level_reports (level_id, user_id, reason, created_at, level_title) VALUES (?, ?, ?, ?, (SELECT title FROM levels WHERE id = ?))', [lvl, user, reason, at, lvl]);
const rows = (sql: string, p: Array<string | number> = []) => h.db.all<any>(sql, p);

/** L1 (bob, live, 1 report), L2 (bob, hidden, 3 reports), L3 (carol, live, no reports). */
async function seed(): Promise<{ l1: number; l2: number; l3: number }> {
  const l1 = await level(2, 'Alpha', 1000);
  const l2 = await level(2, 'Beta', 2000, 'hidden');
  const l3 = await level(3, 'Gamma', 3000);
  await rate(l1, 3, 5, 'great', 10);
  await rate(l1, 1, 4, null, 20);
  await rate(l3, 2, 2, 'meh', 30);
  await report(l1, 3, 'spam', 100);
  for (const [u, t] of [[1, 101], [3, 102], [4, 103]] as const) await report(l2, u, `bad ${u}`, t);
  await act(2, 'start', `U${l1}`, T0 - 3600_000);
  await act(3, 'start', `U${l1}`, T0 - 3600_000 + 1);
  await act(3, 'complete', `U${l1}`, T0 - 1800_000, 3);
  return { l1, l2, l3 };
}

describe('access control', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['GET', '/stats'],
    ['GET', '/levels'],
    ['GET', '/levels/1'],
    ['POST', '/levels/1/status', { status: 'hidden' }],
    ['DELETE', '/levels/1'],
    ['POST', '/levels/1/reports/resolve', { action: 'ignore' }],
    ['GET', '/reports'],
    ['DELETE', '/levels/1/ratings/3'],
    ['GET', '/users'],
    ['DELETE', '/users/3'],
    ['GET', '/activity'],
    ['GET', '/activity?format=csv'],
    ['GET', '/log'],
    ['GET', '/nonexistent'],
  ];
  it('401 without a session, 403 for non-admins, and nothing changes for them', async () => {
    const { b } = await boot();
    await seed();
    for (const [m, p, body] of routes) {
      const anon = await h.call(m, `/api/admin${p}`, { body });
      expect([m, p, anon.status, anon.json]).toEqual([m, p, 401, { error: 'Not signed in' }]);
      const no = await h.call(m, `/api/admin${p}`, { body, cookie: b });
      expect([m, p, no.status, no.json]).toEqual([m, p, 403, { error: 'Admin only' }]);
      expect(no.headers.get('cache-control')).toBe('no-store');
    }
    expect(await rows('SELECT 1 FROM levels')).toHaveLength(3);
    expect(await rows('SELECT 1 FROM users')).toHaveLength(4);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(0);
  });
  it('admins get 200/204 on every route', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    for (const p of ['/stats', '/levels', `/levels/${l1}`, '/reports', '/users', '/activity', '/activity?format=csv', '/log']) {
      const r = await get(a, p);
      expect([p, r.status]).toEqual([p, 200]);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect((await post(a, `/levels/${l1}/status`, { status: 'hidden' })).status).toBe(200);
    expect((await post(a, `/levels/${l1}/reports/resolve`, { action: 'ignore' })).status).toBe(409);
    expect((await del(a, `/levels/${l1}/ratings/3`)).status).toBe(204);
    expect((await del(a, `/levels/${l1}`)).status).toBe(204);
    expect((await del(a, '/users/3')).status).toBe(204);
    expect((await get(a, '/nonexistent')).status).toBe(404);
  });
  it('a stale session of a revoked admin loses access at once; the list is not a database flag', async () => {
    const { a } = await boot();
    const cfg = h.config;
    expect((await get(a, '/stats')).status).toBe(200);
    cfg.adminEmails = [];
    expect((await get(a, '/stats')).status).toBe(403);
    expect((await h.call('GET', '/api/me', { cookie: a })).json.user.isAdmin).toBe(false);
  });
  it('nobody can grant themselves admin through the API', async () => {
    const { b } = await boot();
    const before = await rows('SELECT * FROM users ORDER BY id');
    await h.call('PUT', '/api/saves', { cookie: b, body: { saves: { 'hydro.admin': { value: 'true', updatedAt: 1 } } } });
    for (const body of [{ isAdmin: true }, { admin: true, email: 'alice@school.org' }]) {
      expect((await h.call('POST', '/api/admin/users', { cookie: b, body })).status).toBe(403);
      expect((await h.call('PUT', '/api/me', { cookie: b, body })).status).toBe(404);
    }
    expect((await h.call('GET', '/api/me', { cookie: b })).json.user.isAdmin).toBe(false);
    expect(await rows('SELECT * FROM users ORDER BY id')).toEqual(before);
    expect(await rows("SELECT sql FROM sqlite_master WHERE name = 'users'")).not.toEqual([]);
    expect(JSON.stringify(await rows("SELECT sql FROM sqlite_master WHERE name = 'users'"))).not.toMatch(/admin/i);
  });
  it('a different user with a look-alike email is not an admin; matching ignores case', async () => {
    h = await startApp({ env: { ADMIN_EMAILS: 'Erin@School.org' }, identities: { ...IDS, kin: { sub: 'k', email: 'erin@school.org.evil.io', email_verified: true, name: 'K' } } });
    const e = await h.login('erin');
    const k = await h.login('kin');
    expect((await h.call('GET', '/api/me', { cookie: e })).json.user.isAdmin).toBe(true);
    expect((await h.call('GET', '/api/me', { cookie: k })).json.user.isAdmin).toBe(false);
    expect((await get(k, '/stats')).status).toBe(403);
  });
  it('with no ADMIN_EMAILS nobody is an admin', async () => {
    const { a } = await boot({});
    expect((await get(a, '/stats')).status).toBe(403);
  });
});

describe('GET /api/me isAdmin', () => {
  it('adds isAdmin inside user and keeps the rest', async () => {
    const { a, b, e } = await boot();
    expect((await h.call('GET', '/api/me', { cookie: a })).json).toEqual({ user: { id: 1, name: 'Alice A', email: 'alice@school.org', picture: 'https://lh3.googleusercontent.com/a/alice', isAdmin: true } });
    expect((await h.call('GET', '/api/me', { cookie: b })).json.user).toEqual({ id: 2, name: 'Bob B', email: 'bob@other.com', picture: null, isAdmin: false });
    expect((await h.call('GET', '/api/me', { cookie: e })).json.user.isAdmin).toBe(true);
  });
  it('sign-in response also says whether the player is an admin', async () => {
    h = await startApp({ env: ENV });
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(Object.keys(r.json.user)).toEqual(['id', 'name', 'email', 'picture', 'isAdmin']);
  });
});

describe('mutation rules (CSRF, content type)', () => {
  it('needs X-Requested-With, a same-origin Origin and a JSON content type', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    const mutations: Array<[string, string, unknown]> = [
      ['POST', `/api/admin/levels/${l1}/status`, { status: 'hidden' }],
      ['DELETE', `/api/admin/levels/${l1}`, undefined],
      ['DELETE', `/api/admin/levels/${l1}/ratings/3`, undefined],
      ['DELETE', '/api/admin/users/3', undefined],
    ];
    for (const [m, p, body] of mutations) {
      const noHeader = await h.call(m, p, { cookie: a, body, headers: { 'X-Requested-With': undefined } });
      expect([p, noHeader.status]).toEqual([p, 403]);
      expect(noHeader.json.error).toMatch(/X-Requested-With/);
      const evilOrigin = await h.call(m, p, { cookie: a, body, headers: { Origin: 'https://evil.example' } });
      expect([p, evilOrigin.status]).toEqual([p, 403]);
      expect(evilOrigin.json.error).toMatch(/Cross-origin/);
    }
    const ok = await h.call('POST', `/api/admin/levels/${l1}/status`, { cookie: a, body: { status: 'hidden' }, headers: { Origin: h.url } });
    expect(ok.status).toBe(200);
    const ct = await h.call('POST', `/api/admin/levels/${l1}/status`, { cookie: a, body: { status: 'live' }, headers: { 'Content-Type': 'text/plain' } });
    expect(ct.status).toBe(415);
    expect((await h.call('POST', `/api/admin/levels/${l1}/status`, { cookie: a, rawBody: '{nope' })).status).toBe(400);
    expect(await rows('SELECT 1 FROM levels')).toHaveLength(3);
    expect(await rows('SELECT status FROM levels WHERE id = ?', [l1])).toEqual([{ status: 'hidden' }]);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(1);
  });
  it('GET routes need no CSRF header', async () => {
    const { a } = await boot();
    expect((await h.call('GET', '/api/admin/stats', { cookie: a, headers: { Origin: 'https://evil.example' } })).status).toBe(200);
  });
});

describe('rate limit', () => {
  it('allows 120 per minute per admin, then 429 with Retry-After, and resets', async () => {
    const { a, e } = await boot();
    for (let i = 0; i < 120; i++) expect((await get(a, '/log')).status).toBe(200);
    const r = await get(a, '/log');
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await get(e, '/log')).status).toBe(200); // per user
    h.clock.t += 61_000;
    expect((await get(a, '/log')).status).toBe(200);
  });
});

describe('GET /stats', () => {
  it('counts a known dataset with a zero-filled 30-day UTC series', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    await level(3, 'Delta', 4000);
    const day0 = T0 - (T0 % DAY); // 2023-11-14 UTC
    await act(2, 'start', 'L3', day0 + 1000);
    await act(2, 'complete', 'L3', day0 + 2000, 2);
    await act(3, 'start', 'L3', day0 - 5 * DAY + 5);
    await act(3, 'start', 'sandbox', day0 - 5 * DAY + 6);
    await act(2, 'start', 'L3', day0 - 29 * DAY); // first day of the window
    await act(2, 'start', 'L3', day0 - 30 * DAY - 1); // outside the window
    const r = await get(a, '/stats');
    expect(r.status).toBe(200);
    const s = r.json;
    expect(s).toMatchObject({ users: 4, levelsLive: 3, levelsHidden: 1, ratings: 3, reportsOpen: 2 });
    // last 24h: seeded (bob start, carol start, carol complete) + bob start/complete L3 (day0+1000/2000 are before T0? T0 is 22:13)
    expect(s.last24h).toEqual({ starts: 3, completes: 2, activeUsers: 2 });
    expect(s.daily).toHaveLength(30);
    expect(s.daily[29]).toEqual({ day: '2023-11-14', starts: 3, completes: 2, users: 2 });
    expect(s.daily[0]).toEqual({ day: '2023-10-16', starts: 1, completes: 0, users: 1 });
    expect(s.daily[24]).toEqual({ day: '2023-11-09', starts: 2, completes: 0, users: 1 });
    expect(s.daily[1]).toEqual({ day: '2023-10-17', starts: 0, completes: 0, users: 0 });
    expect(s.daily.map((d: any) => d.day)).toEqual([...s.daily.map((d: any) => d.day)].sort());
    expect(new Set(s.daily.map((d: any) => d.day)).size).toBe(30);
    expect(s.topLevels[0]).toEqual({ level: 'L3', starts: 4, completes: 1, players: 2 }); // all-time: includes the row outside the 30-day window
    expect(s.topLevels).toContainEqual({ level: `U${l1}`, starts: 2, completes: 1, players: 2 });
    expect(s.topLevels.find((t: any) => t.level === 'sandbox')).toEqual({ level: 'sandbox', starts: 1, completes: 0, players: 1 });
  });
  it('is all zeros (and 30 empty days) on an empty database, and caps topLevels at 20 by distinct starters', async () => {
    const { a } = await boot();
    const s = (await get(a, '/stats')).json;
    expect(s).toMatchObject({ users: 4, levelsLive: 0, levelsHidden: 0, ratings: 0, reportsOpen: 0, last24h: { starts: 0, completes: 0, activeUsers: 0 }, topLevels: [] });
    expect(s.daily.every((d: any) => d.starts === 0 && d.completes === 0 && d.users === 0)).toBe(true);
    for (let i = 1; i <= 25; i++) await act(2, 'start', `L${i}`, T0);
    await act(3, 'start', 'L25', T0);
    await act(2, 'complete', 'L24', T0, 1);
    const top = (await get(a, '/stats')).json.topLevels;
    expect(top).toHaveLength(20);
    expect(top[0]).toEqual({ level: 'L25', starts: 2, completes: 0, players: 2 });
    expect(top[1].level).toBe('L1'); // ties: more starts, then key
  });
});

describe('GET /levels', () => {
  it('lists newest first with the full shape', async () => {
    const { a } = await boot();
    const { l1, l2, l3 } = await seed();
    const r = await get(a, '/levels');
    expect(r.json.total).toBe(3);
    expect(r.json.levels.map((l: any) => l.id)).toEqual([l3, l2, l1]);
    expect(r.json.levels[2]).toEqual({
      id: l1, title: 'Alpha', story: 'Alpha story', status: 'live', createdAt: 1000,
      author: { id: 2, name: 'Bob B', email: 'bob@other.com' },
      plays: 2, completions: 1, ratingAvg: 4.5, ratingCount: 2, reportCount: 1,
    });
    expect(r.json.levels[0]).toMatchObject({ ratingAvg: 2, ratingCount: 1, reportCount: 0, plays: 0 });
    expect(r.json.levels[1]).toMatchObject({ status: 'hidden', ratingAvg: null, ratingCount: 0, reportCount: 3 });
    expect(JSON.stringify(r.json)).not.toContain('"spec"');
  });
  it('filters by status; reported orders by report count', async () => {
    const { a } = await boot();
    const { l1, l2, l3 } = await seed();
    const ids = async (q: string) => (await get(a, `/levels${q}`)).json;
    expect((await ids('?status=live')).levels.map((l: any) => l.id)).toEqual([l3, l1]);
    expect((await ids('?status=hidden')).levels.map((l: any) => l.id)).toEqual([l2]);
    const rep = await ids('?status=reported');
    expect(rep.levels.map((l: any) => l.id)).toEqual([l2, l1]);
    expect(rep.total).toBe(2);
    expect((await ids('?status=all')).total).toBe(3);
    expect((await ids('?status=live')).total).toBe(2);
  });
  it('paginates and validates', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    const p = (await get(a, '/levels?limit=1&offset=1')).json;
    expect(p.levels.map((l: any) => l.id)).toEqual([l2]);
    expect(p.total).toBe(3);
    expect((await get(a, '/levels?limit=1&offset=2')).json.levels.map((l: any) => l.id)).toEqual([l1]);
    expect((await get(a, '/levels?offset=50')).json).toEqual({ levels: [], total: 3 });
    for (const q of ['status=nope', 'status=live&status=hidden', 'limit=0', 'limit=101', 'limit=-1', 'limit=abc', 'offset=-1', 'offset=x']) {
      const r = await get(a, `/levels?${q}`);
      expect([q, r.status]).toEqual([q, 400]);
      expect(typeof r.json.error).toBe('string');
    }
    expect((await get(a, '/levels?limit=100')).status).toBe(200);
  });
});

describe('GET /levels/:id', () => {
  it('returns level, spec, all ratings and reports with identities', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    const r = await get(a, `/levels/${l1}`);
    expect(r.status).toBe(200);
    expect(r.json.level).toMatchObject({ id: l1, title: 'Alpha', reportCount: 1, ratingCount: 2 });
    expect(r.json.spec.title).toBe('Alpha');
    expect(r.json.spec.parts).toHaveLength(3);
    expect(r.json.ratings).toEqual([
      { userId: 1, name: 'Alice A', email: 'alice@school.org', stars: 4, review: '', at: 20 },
      { userId: 3, name: 'Carol 100%_Done', email: 'carol@school.org', stars: 5, review: 'great', at: 10 },
    ]);
    expect(r.json.reports).toEqual([
      { id: 1, userId: 3, name: 'Carol 100%_Done', email: 'carol@school.org', reason: 'spam', at: 100, clearedAt: null, clearedAction: null, clearedBy: null, clearedByName: null },
    ]);
  });
  it('404 for unknown ids and 400 for malformed ones', async () => {
    const { a } = await boot();
    await seed();
    expect((await get(a, '/levels/999')).status).toBe(404);
    for (const id of ['abc', '1.5', '-1', '1234567890123']) expect([id, (await get(a, `/levels/${id}`)).status]).toEqual([id, 400]);
  });
});

describe('POST /levels/:id/status', () => {
  it('hiding clears the open reports (history stays), unhiding does not touch them; audits', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    h.clock.t += 5;
    const r = await post(a, `/levels/${l1}/status`, { status: 'hidden' });
    expect(r.status).toBe(200);
    expect(r.json.level).toMatchObject({ id: l1, status: 'hidden', reportCount: 0 });
    expect(await rows('SELECT status FROM levels WHERE id = ?', [l1])).toEqual([{ status: 'hidden' }]);
    expect(await rows('SELECT cleared_at, cleared_action, cleared_by FROM level_reports WHERE level_id = ?', [l1])).toEqual([{ cleared_at: T0 + 5, cleared_action: 'hide', cleared_by: 1 }]);
    expect(await rows('SELECT admin_id, action, target, detail, created_at FROM admin_log')).toEqual([{ admin_id: 1, action: 'level.status', target: `level:${l1}`, detail: 'hidden; reports cleared', created_at: T0 + 5 }]);
    // other levels untouched; unhiding leaves reports alone (l2 is hidden with 3 open reports)
    expect(await rows('SELECT 1 FROM level_reports WHERE cleared_at IS NULL')).toHaveLength(3);
    const u = await post(a, `/levels/${l2}/status`, { status: 'live', clearReports: true }); // clearReports is ignored
    expect(u.json.level).toMatchObject({ status: 'live', reportCount: 3 });
    expect(await rows('SELECT 1 FROM level_reports WHERE cleared_at IS NULL')).toHaveLength(3);
    expect((await rows('SELECT detail FROM admin_log ORDER BY id'))[1].detail).toBe('live');
    // hiding a level with no open reports clears nothing and says so
    await post(a, `/levels/${l1}/status`, { status: 'hidden' });
    expect((await rows('SELECT detail FROM admin_log ORDER BY id'))[2].detail).toBe('hidden');
  });
  it('validates the body and the id', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    for (const body of [{}, { status: 'deleted' }, { status: 1 }, [], null, 'x']) {
      const r = await post(a, `/levels/${l1}/status`, body);
      expect([JSON.stringify(body), r.status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await h.call('POST', `/api/admin/levels/${l1}/status`, { cookie: a, rawBody: '' })).status).toBe(400);
    expect((await post(a, '/levels/abc/status', { status: 'live' })).status).toBe(400);
    expect((await post(a, '/levels/999/status', { status: 'live' })).status).toBe(404);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(0);
  });
});

describe('deletions', () => {
  it('DELETE /levels/:id removes the level and ratings, keeps reports (cleared) and activity, and audits', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    const r = await del(a, `/levels/${l1}`);
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect(await rows('SELECT 1 FROM levels WHERE id = ?', [l1])).toHaveLength(0);
    expect(await rows('SELECT 1 FROM ratings WHERE level_id = ?', [l1])).toHaveLength(0);
    expect(await rows('SELECT level_title, cleared_action, cleared_by FROM level_reports WHERE level_id = ?', [l1])).toEqual([{ level_title: 'Alpha', cleared_action: 'delete', cleared_by: 1 }]);
    expect(await rows('SELECT 1 FROM activity WHERE level_key = ?', [`U${l1}`])).toHaveLength(3);
    expect(await rows('SELECT 1 FROM level_reports WHERE level_id = ? AND cleared_at IS NULL', [l2])).toHaveLength(3);
    expect(await rows('SELECT action, target, detail FROM admin_log')).toEqual([{ action: 'level.delete', target: `level:${l1}`, detail: '"Alpha" by bob@other.com' }]);
    expect((await del(a, `/levels/${l1}`)).status).toBe(404);
    expect((await del(a, '/levels/x')).status).toBe(400);
  });
  it('DELETE /levels/:id/ratings/:userId removes just that rating, audits, 404s when absent', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    expect((await del(a, `/levels/${l1}/ratings/3`)).status).toBe(204);
    expect(await rows('SELECT user_id FROM ratings WHERE level_id = ?', [l1])).toEqual([{ user_id: 1 }]);
    expect(await rows('SELECT action, target, detail FROM admin_log')).toEqual([{ action: 'rating.delete', target: `level:${l1}`, detail: 'rating by user:3' }]);
    expect((await del(a, `/levels/${l1}/ratings/3`)).status).toBe(404);
    expect((await del(a, `/levels/${l1}/ratings/x`)).status).toBe(400);
    expect((await del(a, `/levels/x/ratings/3`)).status).toBe(400);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(1);
  });
  it('DELETE /users/:id cascades exactly like DELETE /api/me and spares everyone else', async () => {
    const { a } = await boot();
    const { l1, l2, l3 } = await seed(); // bob (2) owns l1, l2
    await h.db.run("INSERT INTO saves (user_id, save_key, save_value, updated_at) VALUES (2, 'hydro.x', 'v', 1), (3, 'hydro.x', 'v', 1)");
    await report(l3, 2, 'r', 6);
    const r = await del(a, '/users/2');
    expect(r.status).toBe(204);
    expect(await rows('SELECT id FROM users ORDER BY id')).toEqual([{ id: 1 }, { id: 3 }, { id: 4 }]);
    expect(await rows('SELECT id FROM levels')).toEqual([{ id: l3 }]);
    expect(await rows('SELECT 1 FROM ratings WHERE level_id IN (?, ?) OR user_id = 2', [l1, l2])).toHaveLength(0);
    expect(await rows('SELECT 1 FROM level_reports WHERE level_id IN (?, ?) OR user_id = 2', [l1, l2])).toHaveLength(0);
    expect(await rows('SELECT level_id FROM level_reports ORDER BY id')).toEqual([]);
    expect(await rows('SELECT 1 FROM activity WHERE user_id = 2')).toHaveLength(0);
    expect(await rows('SELECT user_id FROM saves')).toEqual([{ user_id: 3 }]);
    expect(await rows('SELECT 1 FROM sessions WHERE user_id = 2')).toHaveLength(0);
    expect(await rows('SELECT 1 FROM activity WHERE user_id = 3')).toHaveLength(2);
    expect(await rows('SELECT action, target, detail FROM admin_log')).toEqual([{ action: 'user.delete', target: 'user:2', detail: 'deleted bob@other.com' }]);
    // identical result to the user deleting themselves
    const g = await h.db.all("SELECT COUNT(*) AS n FROM levels");
    expect(g).toEqual([{ n: 1 }]);
  });
  it('refuses to delete yourself (400 self) or another admin (403), 404s unknown users, validates ids', async () => {
    const { a } = await boot();
    expect(await del(a, '/users/1')).toMatchObject({ status: 400, json: { error: 'self' } });
    expect((await del(a, '/users/4')).status).toBe(403);
    expect((await del(a, '/users/999')).status).toBe(404);
    expect((await del(a, '/users/abc')).status).toBe(400);
    expect(await rows('SELECT 1 FROM users')).toHaveLength(4);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(0);
  });
  it('a deleted user can no longer use their session', async () => {
    const { a, b } = await boot();
    await del(a, '/users/2');
    expect((await h.call('GET', '/api/me', { cookie: b })).status).toBe(401);
  });
});

describe('POST /levels/:id/reports/resolve', () => {
  it('hide: hides the level, clears its open reports, audits, returns the level', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    h.clock.t += 7;
    const r = await post(a, `/levels/${l1}/reports/resolve`, { action: 'hide' });
    expect(r.status).toBe(200);
    expect(r.json.level).toMatchObject({ id: l1, status: 'hidden', reportCount: 0 });
    expect(await rows('SELECT cleared_at, cleared_action, cleared_by FROM level_reports WHERE level_id = ?', [l1])).toEqual([{ cleared_at: T0 + 7, cleared_action: 'hide', cleared_by: 1 }]);
    expect(await rows('SELECT action, target, detail FROM admin_log')).toEqual([{ action: 'level.reports', target: `level:${l1}`, detail: 'hide; 1 report cleared' }]);
    // already-hidden l2 resolves too (3 reports)
    expect((await post(a, `/levels/${l2}/reports/resolve`, { action: 'hide' })).json.level).toMatchObject({ status: 'hidden', reportCount: 0 });
    expect((await rows('SELECT detail FROM admin_log ORDER BY id'))[1].detail).toBe('hide; 3 reports cleared');
  });
  it('ignore: leaves the level alone and clears the reports', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    const r = await post(a, `/levels/${l1}/reports/resolve`, { action: 'ignore' });
    expect(r.json.level).toMatchObject({ status: 'live', reportCount: 0 });
    expect(await rows('SELECT cleared_action FROM level_reports WHERE level_id = ?', [l1])).toEqual([{ cleared_action: 'ignore' }]);
    expect((await rows('SELECT detail FROM admin_log'))[0].detail).toBe('ignore; 1 report cleared');
    expect((await post(a, `/levels/${l1}/reports/resolve`, { action: 'ignore' })).json).toEqual({ error: 'no-open-reports' });
  });
  it('delete: removes the level and ratings, keeps the reports as cleared history, 204', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    const r = await post(a, `/levels/${l1}/reports/resolve`, { action: 'delete' });
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect(await rows('SELECT 1 FROM levels WHERE id = ?', [l1])).toHaveLength(0);
    expect(await rows('SELECT 1 FROM ratings WHERE level_id = ?', [l1])).toHaveLength(0);
    expect(await rows('SELECT level_title, cleared_action, cleared_by FROM level_reports WHERE level_id = ?', [l1])).toEqual([{ level_title: 'Alpha', cleared_action: 'delete', cleared_by: 1 }]);
    expect((await rows('SELECT detail FROM admin_log'))[0].detail).toBe('delete; 1 report cleared; "Alpha" by bob@other.com');
  });
  it('validates action, id and body; 404 unknown level; 409 without open reports', async () => {
    const { a } = await boot();
    const { l3 } = await seed();
    for (const body of [{}, { action: 'live' }, { action: 1 }, [], null, 'x']) {
      expect([JSON.stringify(body), (await post(a, `/levels/${l3}/reports/resolve`, body)).status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await post(a, '/levels/abc/reports/resolve', { action: 'hide' })).status).toBe(400);
    expect((await post(a, '/levels/999/reports/resolve', { action: 'hide' })).status).toBe(404);
    for (const action of ['hide', 'delete', 'ignore']) {
      const r = await post(a, `/levels/${l3}/reports/resolve`, { action });
      expect([action, r.status, r.json]).toEqual([action, 409, { error: 'no-open-reports' }]);
    }
    expect(await rows('SELECT status FROM levels WHERE id = ?', [l3])).toEqual([{ status: 'live' }]);
    expect(await rows('SELECT 1 FROM admin_log')).toHaveLength(0);
  });
});

describe('report history', () => {
  it('stats count levels with open reports; the reported filter and reportCount use open reports only', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    await post(a, `/levels/${l2}/reports/resolve`, { action: 'ignore' });
    expect((await get(a, '/stats')).json.reportsOpen).toBe(1);
    expect((await get(a, '/levels?status=reported')).json.levels.map((l: any) => [l.id, l.reportCount])).toEqual([[l1, 1]]);
    expect((await get(a, '/levels?status=reported')).json.total).toBe(1);
    await report(l2, 3, 'again', 500); // may report anew after clearing
    expect((await get(a, '/levels?status=reported')).json.levels.map((l: any) => [l.id, l.reportCount])).toEqual([[l2, 1], [l1, 1]]); // ties: newest level first
  });
  it('level detail lists open reports first, then cleared newest first, with who cleared them', async () => {
    const { a } = await boot();
    const { l2 } = await seed();
    await h.db.run("UPDATE level_reports SET cleared_at = 900, cleared_action = 'ignore', cleared_by = 1 WHERE level_id = ? AND user_id = 1", [l2]);
    await h.db.run("UPDATE level_reports SET cleared_at = 950, cleared_action = 'hide', cleared_by = 77 WHERE level_id = ? AND user_id = 3", [l2]);
    const r = (await get(a, `/levels/${l2}`)).json;
    expect(r.level.reportCount).toBe(1);
    expect(r.reports.map((x: any) => [x.userId, x.clearedAt, x.clearedAction, x.clearedBy, x.clearedByName])).toEqual([
      [4, null, null, null, null],
      [3, 950, 'hide', 77, null],
      [1, 900, 'ignore', 1, 'Alice A'],
    ]);
  });
  it('GET /reports filters by state, shows live/hidden/deleted level titles, newest first, paginates', async () => {
    const { a } = await boot();
    const { l1, l2 } = await seed();
    await post(a, `/levels/${l1}/reports/resolve`, { action: 'delete' });
    await h.db.run("UPDATE levels SET title = 'Beta2' WHERE id = ?", [l2]);
    const all = (await get(a, '/reports?state=all')).json;
    expect(all.total).toBe(4);
    expect(all.reports.map((x: any) => x.at)).toEqual([103, 102, 101, 100]);
    expect(all.reports[0]).toEqual({
      id: 4, levelId: l2, levelTitle: 'Beta2', levelStatus: 'hidden', userId: 4, name: 'Erin Admin', email: 'Erin@School.org', reason: 'bad 4', at: 103,
      clearedAt: null, clearedAction: null, clearedByName: null,
    });
    expect(all.reports[3]).toMatchObject({ levelId: l1, levelTitle: 'Alpha', levelStatus: 'deleted', clearedAction: 'delete', clearedByName: 'Alice A', clearedAt: T0 });
    await h.db.run("UPDATE levels SET status = 'live' WHERE id = ?", [l2]);
    expect((await get(a, '/reports')).json.reports.every((x: any) => x.levelStatus === 'live' && x.clearedAt === null)).toBe(true);
    expect((await get(a, '/reports')).json.total).toBe(3);
    const cleared = (await get(a, '/reports?state=cleared')).json;
    expect([cleared.total, cleared.reports.length]).toEqual([1, 1]);
    expect((await get(a, '/reports?state=all&limit=1&offset=1')).json.reports.map((x: any) => x.at)).toEqual([102]);
  });
  it('GET /reports: name/email are null when the reporter is gone; validates params', async () => {
    const { a } = await boot();
    const { l3 } = await seed();
    await report(l3, 99, 'ghost', 700);
    expect((await get(a, '/reports')).json.reports[0]).toMatchObject({ userId: 99, name: null, email: null, levelId: l3 });
    for (const q of ['state=nope', 'state=open&state=all', 'limit=0', 'limit=101', 'offset=-1']) {
      expect([q, (await get(a, `/reports?${q}`)).status]).toEqual([q, 400]);
    }
  });
  it('deleting an account keeps other people\'s cleared history on other levels', async () => {
    const { a } = await boot();
    const { l3 } = await seed();
    await report(l3, 3, 'old', 5); // a row by the author herself (impossible via the API): goes with her account anyway
    await report(l3, 1, 'by alice', 6);
    await h.db.run("UPDATE level_reports SET cleared_at = 9, cleared_action = 'ignore', cleared_by = 1 WHERE level_id = ?", [l3]);
    expect((await del(a, '/users/2')).status).toBe(204);
    expect(await rows('SELECT user_id FROM level_reports WHERE level_id = ? ORDER BY id', [l3])).toEqual([{ user_id: 3 }, { user_id: 1 }]);
    expect((await del(a, '/users/3')).status).toBe(204);
    expect(await rows('SELECT 1 FROM level_reports')).toHaveLength(0);
  });
});

describe('GET /users', () => {
  it('returns the shape with counts and isAdmin from the env list, newest first', async () => {
    const { a } = await boot();
    await seed();
    h.clock.t += 1000;
    const r = await get(a, '/users');
    expect(r.json.total).toBe(4);
    expect(r.json.users.map((u: any) => u.id)).toEqual([4, 3, 2, 1]);
    expect(r.json.users.map((u: any) => u.isAdmin)).toEqual([true, false, false, true]);
    expect(r.json.users[2]).toEqual({ id: 2, name: 'Bob B', email: 'bob@other.com', createdAt: T0, lastLogin: T0, isAdmin: false, levelsPublished: 2, starts: 1, completes: 0 });
    expect(r.json.users[1]).toMatchObject({ id: 3, levelsPublished: 1, starts: 1, completes: 1 });
  });
  it('searches name or email case-insensitively and escapes LIKE wildcards', async () => {
    const { a } = await boot();
    const names = async (q: string) => (await get(a, `/users?q=${encodeURIComponent(q)}`)).json;
    expect((await names('BOB')).users.map((u: any) => u.id)).toEqual([2]);
    expect((await names('@school.ORG')).users.map((u: any) => u.id)).toEqual([4, 3, 1]);
    expect((await names('alice a')).total).toBe(1);
    expect((await names('')).total).toBe(4);
    expect((await names('  ')).total).toBe(4);
    expect((await names('%')).users.map((u: any) => u.id)).toEqual([3]); // only Carol's name has a literal %
    expect((await names('_')).users.map((u: any) => u.id)).toEqual([3]);
    expect((await names('100%_d')).users.map((u: any) => u.id)).toEqual([3]);
    expect((await names('b_b')).total).toBe(0); // _ is not a wildcard
    expect((await names('!')).total).toBe(0);
    expect((await names('nomatch')).total).toBe(0);
    expect(likeEscape('a%b_c!')).toBe('a!%b!_c!!');
  });
  it('paginates and validates', async () => {
    const { a } = await boot();
    const r = (await get(a, '/users?limit=2&offset=1')).json;
    expect(r.users.map((u: any) => u.id)).toEqual([3, 2]);
    expect(r.total).toBe(4);
    expect((await get(a, '/users?q=school&limit=1')).json).toMatchObject({ total: 3 });
    for (const q of ['limit=0', 'limit=101', 'offset=-1', 'q=a&q=b', `q=${'x'.repeat(101)}`]) expect([q, (await get(a, `/users?${q}`)).status]).toEqual([q, 400]);
  });
});

describe('GET /activity', () => {
  async function actSeed() {
    const { l1 } = await seed();
    await act(2, 'start', 'L1', 5000);
    await act(2, 'complete', 'L1', 6000, 3);
    await act(3, 'start', 'L2', 7000);
    return l1;
  }
  it('lists newest first with names, emails and the full shape', async () => {
    const { a } = await boot();
    await actSeed();
    const r = (await get(a, '/activity?to=10000')).json;
    expect(r.total).toBe(3);
    expect(r.rows).toEqual([
      { id: 6, userId: 3, name: 'Carol 100%_Done', email: 'carol@school.org', event: 'start', level: 'L2', stars: null, at: 7000 },
      { id: 5, userId: 2, name: 'Bob B', email: 'bob@other.com', event: 'complete', level: 'L1', stars: 3, at: 6000 },
      { id: 4, userId: 2, name: 'Bob B', email: 'bob@other.com', event: 'start', level: 'L1', stars: null, at: 5000 },
    ]);
    expect((await get(a, '/activity')).json.total).toBe(6);
  });
  it('filters by user, level, event and the from/to range', async () => {
    const { a } = await boot();
    const l1 = await actSeed();
    const q = async (s: string) => (await get(a, `/activity?${s}${s.includes('to=') ? '' : '&to=10000'}`)).json;
    expect((await q('user=2')).rows.map((x: any) => x.id)).toEqual([5, 4]);
    expect((await q('level=L1')).total).toBe(2);
    expect((await q('event=complete')).rows.map((x: any) => x.id)).toEqual([5]);
    expect((await q('from=5500')).rows.map((x: any) => x.id)).toEqual([6, 5]);
    expect((await q('from=5000&to=6000')).total).toBe(2);
    expect((await get(a, '/activity?to=6000&from=6000')).json.rows.map((x: any) => x.id)).toEqual([5]);
    expect((await q(`user=3&level=U${l1}&event=start&to=${T0}`)).total).toBe(1);
    expect((await q('user=999')).total).toBe(0);
  });
  it('paginates and validates', async () => {
    const { a } = await boot();
    await actSeed();
    const p = (await get(a, '/activity?to=10000&limit=1&offset=1')).json;
    expect(p.rows.map((x: any) => x.id)).toEqual([5]);
    expect(p.total).toBe(3);
    for (const q of ['limit=0', 'limit=501', 'offset=-1', 'user=x', 'user=1.5', 'level=bad', 'level=L1;DROP', 'event=login', 'from=x', 'to=-1', 'format=xml', 'event=start&event=complete']) {
      expect([q, (await get(a, `/activity?${q}`)).status]).toEqual([q, 400]);
    }
    expect((await get(a, '/activity?limit=500')).status).toBe(200);
  });
  it('keeps rows whose user no longer exists', async () => {
    const { a } = await boot();
    await act(77, 'start', 'L9', 1);
    const r = (await get(a, '/activity?level=L9')).json;
    expect(r.rows[0]).toMatchObject({ userId: 77, name: null, email: null });
  });
  it('exports CSV with a header, attachment headers and proper quoting', async () => {
    const { a } = await boot();
    await act(1, 'start', 'L1', 1);
    await act(2, 'complete', 'L1', 2, 2);
    const r = await get(a, '/activity?format=csv&to=100&limit=1');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="hydro-activity.csv"');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.text).toBe('id,userId,name,email,event,level,stars,at\r\n2,2,Bob B,bob@other.com,complete,L1,2,2\r\n1,1,Alice A,alice@school.org,start,L1,,1\r\n'); // limit is ignored, offset/filters honoured
    expect((await get(a, '/activity?format=csv&event=start&to=100&offset=0')).text.split('\r\n')).toHaveLength(3);
    expect((await get(a, '/activity?format=csv&level=L5')).text).toBe('id,userId,name,email,event,level,stars,at\r\n');
  });
  it('guards against formula injection and quotes commas, quotes and newlines', async () => {
    const { a } = await boot();
    const ev = await h.login('evil');
    await h.db.run("UPDATE users SET name = 'He said \"hi\", ok\nline2' WHERE id = 1");
    await act(5, 'start', 'L1', 1); // evil is user 5, name begins with =
    await act(1, 'start', 'L1', 2);
    const text = (await get(a, '/activity?format=csv')).text;
    expect(text).toContain(`1,5,"'=HYPERLINK(""http://x"")",evil@x.io,start,L1,,1`);
    expect(text).toContain('"He said ""hi"", ok\nline2"');
    void ev;
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('\t=1')).toBe("'\t=1");
    expect(csvCell("'=x,y")).toBe(`"'=x,y"`);
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
    expect(csvCell('=a,"b"')).toBe(`"'=a,""b"""`);
  });
});

describe('GET /log', () => {
  it('records one row per mutation, newest first, keeps them when the admin deletes their account', async () => {
    const { a, e } = await boot();
    const { l1, l2 } = await seed();
    h.clock.t += 1;
    await post(a, `/levels/${l1}/status`, { status: 'hidden' });
    h.clock.t += 1;
    await del(e, `/levels/${l1}/ratings/3`);
    h.clock.t += 1;
    await del(a, `/levels/${l2}`);
    h.clock.t += 1;
    await del(e, '/users/3');
    const r = (await get(e, '/log')).json;
    expect(r.total).toBe(4);
    expect(r.entries.map((x: any) => [x.action, x.target, x.adminId])).toEqual([
      ['user.delete', 'user:3', 4], ['level.delete', `level:${l2}`, 1], ['rating.delete', `level:${l1}`, 4], ['level.status', `level:${l1}`, 1],
    ]);
    expect(r.entries[0]).toEqual({ id: 4, adminId: 4, adminName: 'Erin Admin', adminEmail: 'Erin@School.org', action: 'user.delete', target: 'user:3', detail: 'deleted carol@school.org', at: T0 + 4 });
    // failed / refused attempts write nothing
    await del(a, '/users/4');
    await del(a, '/levels/999');
    expect((await get(e, '/log')).json.total).toBe(4);
    // the user deleting themselves (DELETE /api/me) does not erase log rows
    expect((await h.call('DELETE', '/api/me', { cookie: a })).status).toBe(204);
    const after = (await get(e, '/log')).json;
    expect(after.total).toBe(4);
    expect(after.entries[1]).toMatchObject({ adminId: 1, adminName: null, adminEmail: null, action: 'level.delete' });
    expect(await rows('SELECT 1 FROM admin_log WHERE admin_id = 1')).toHaveLength(2);
  });
  it('paginates and validates', async () => {
    const { a } = await boot();
    const { l1 } = await seed();
    for (let i = 0; i < 3; i++) await post(a, `/levels/${l1}/status`, { status: i % 2 ? 'live' : 'hidden' });
    const p = (await get(a, '/log?limit=1&offset=1')).json;
    expect(p.entries.map((x: any) => x.id)).toEqual([2]);
    expect(p.total).toBe(3);
    for (const q of ['limit=0', 'limit=201', 'offset=-1', 'limit=x']) expect([q, (await get(a, `/log?${q}`)).status]).toEqual([q, 400]);
    expect((await get(a, '/log?limit=200')).status).toBe(200);
  });
  it('the detail column is capped at 500 characters', async () => {
    const { a } = await boot();
    const l = await level(2, 'T'.repeat(60), 5);
    await h.db.run('UPDATE users SET email = ? WHERE id = 2', [`${'x'.repeat(300)}@${'y'.repeat(30)}.io`]);
    await del(a, `/levels/${l}`);
    expect((await rows('SELECT detail FROM admin_log'))[0].detail.length).toBeLessThanOrEqual(500);
  });
});

describe('non-admin routes never expose admin data', () => {
  it('level summaries and /me carry no email, report counts or admin flags for others', async () => {
    const { b } = await boot();
    await seed();
    const list = (await h.call('GET', '/api/levels', { cookie: b })).text;
    expect(list).not.toMatch(/reportCount|isAdmin|email|@/);
    expect((await h.call('GET', '/api/admin/log', { cookie: b })).json).toEqual({ error: 'Admin only' });
  });
});

describe('errors', () => {
  it('a database failure is a clean 500', async () => {
    const { a } = await boot();
    await h.db.run('DROP TABLE admin_log');
    const r = await get(a, '/log');
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: 'Internal server error' });
  });
});

describe('development mode (no sign-in from this machine)', () => {
  it('opens the admin API without a session, as a built-in admin, and advertises itself in /config', async () => {
    h = await startApp({ env: { ADMIN_DEV: '1' } });
    expect((await h.call('GET', '/api/config')).json.adminDev).toBe(true);
    expect((await h.call('GET', '/api/admin/stats')).status).toBe(200);
    expect((await h.call('POST', '/api/admin/levels/999/status', { body: { status: 'hidden' } })).status).toBe(404);
  });
  it('is not used for proxied requests', async () => {
    h = await startApp({ env: { ADMIN_DEV: '1' } });
    expect((await h.call('GET', '/api/admin/stats', { headers: { 'X-Forwarded-For': '8.8.8.8' } })).status).toBe(401);
    expect((await h.call('GET', '/api/config', { headers: { 'X-Forwarded-For': '8.8.8.8' } })).json.adminDev).toBeUndefined();
  });
  it('still signs real admins in, and refuses others, when it is on', async () => {
    h = await startApp({ env: { ADMIN_DEV: '1' }, identities: IDS });
    const b = await h.login('bob');
    expect((await h.call('GET', '/api/admin/stats', { headers: { 'X-Forwarded-For': '1.2.3.4' }, cookie: b })).status).toBe(403);
  });
  it('is off with ADMIN_EMAILS, in production, off loopback, or with ADMIN_DEV=0', async () => {
    h = await startApp({ env: ENV });
    expect((await h.call('GET', '/api/admin/stats')).status).toBe(401);
    expect((await h.call('GET', '/api/config')).json.adminDev).toBeUndefined();
    expect(testConfig({ ADMIN_DEV: '1', NODE_ENV: 'production' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '1', HOST: '0.0.0.0' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '1', ADMIN_EMAILS: 'a@b.co' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '0' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '1', HOST: 'localhost' }).adminDev).toBe(true);
    expect(testConfig({ ADMIN_DEV: undefined }).adminDev).toBe(true);   // on by default when nothing says it is a real deployment
  });
});
