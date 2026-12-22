// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import type { GoogleIdentity } from '../../server/auth.js';
import { displayName } from '../../server/levels.js';
import { alice, bob, goodSpec, goodSolution, startApp, T0, type Harness } from './helpers.js';

const carol: GoogleIdentity = { sub: 'sub-carol', email: 'carol@school.org', email_verified: true, name: 'Mary Ann Carol-Smith' };
const dave: GoogleIdentity = { sub: 'sub-dave', email: 'dave@school.org', email_verified: true, name: 'Dave' };
const erin: GoogleIdentity = { sub: 'sub-erin', email: 'erin@school.org', email_verified: true, name: 'erin@school.org' };
const IDS = { alice, bob, carol, dave, erin };
const EMAILS = [alice.email, bob.email, carol.email, dave.email, erin.email];

let h: Harness;
afterEach(async () => { await h?.close(); h = undefined as never; });

const start = () => startApp({ identities: IDS });
let seen: string[] = [];
/** All responses are collected so the privacy test can scan them. */
const call = async (method: string, path: string, opts: Parameters<Harness['call']>[2] = {}) => {
  const r = await h.call(method, path, opts);
  seen.push(r.text);
  return r;
};
const publish = async (cookie: string, over: Record<string, unknown> = {}): Promise<number> => {
  const r = await call('POST', '/api/levels', { cookie, body: { spec: goodSpec(over) } });
  expect(r.status, r.text).toBe(201);
  return r.json.level.id;
};
/** Completing a community level (U<id>) sends the board, which the server replays; pass `solution` to send something else (false: nothing). */
const act = (cookie: string, event: string, level: string, stars?: number, solution?: unknown) =>
  call('POST', '/api/activity', { cookie, body: {
    event, level, ...(stars === undefined ? {} : { stars }),
    ...(event === 'complete' && level.startsWith('U') && solution !== false ? { solution: solution ?? goodSolution() } : {}),
  } });
const rate = (cookie: string, id: number, body: unknown) => call('PUT', `/api/levels/${id}/rating`, { cookie, body });
const completeAs = async (cookie: string, id: number) => { await act(cookie, 'start', `U${id}`); await act(cookie, 'complete', `U${id}`, 3); };

describe('authentication and CSRF on every community route', () => {
  const routes: Array<[string, string, unknown?]> = [
    ['GET', '/api/levels'],
    ['POST', '/api/levels', { spec: {} }],
    ['GET', '/api/levels/1'],
    ['PUT', '/api/levels/1', { spec: {} }],
    ['DELETE', '/api/levels/1'],
    ['PUT', '/api/levels/1/rating', { stars: 3 }],
    ['DELETE', '/api/levels/1/rating'],
    ['POST', '/api/levels/1/report', { reason: 'x' }],
    ['POST', '/api/activity', { event: 'start', level: 'L1' }],
  ];
  it.each(routes)('%s %s needs a session (401)', async (method, path, body) => {
    h = await start();
    const r = await h.call(method, path, { body });
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: 'Not signed in' });
  });
  it.each(routes.filter((r) => r[0] !== 'GET'))('%s %s refuses a missing X-Requested-With (403) and a foreign Origin (403)', async (method, path, body) => {
    h = await start();
    const cookie = await h.login();
    expect((await h.call(method, path, { cookie, body, headers: { 'X-Requested-With': undefined } })).status).toBe(403);
    const r = await h.call(method, path, { cookie, body, headers: { Origin: 'https://evil.example' } });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: 'Cross-origin request refused' });
    expect(await h.db.all('SELECT 1 FROM levels')).toHaveLength(0);
    expect(await h.db.all('SELECT 1 FROM activity')).toHaveLength(0);
  });
  it('requires application/json on writes (415) and rejects broken JSON (400)', async () => {
    h = await start();
    const cookie = await h.login();
    const mk = (path: string, method = 'POST') => fetch(h.url + path, { method, headers: { 'X-Requested-With': 'hydro', 'Content-Type': 'text/plain', Cookie: cookie }, body: '{}' });
    for (const [m, p] of [['POST', '/api/levels'], ['PUT', '/api/levels/1'], ['PUT', '/api/levels/1/rating'], ['POST', '/api/levels/1/report'], ['POST', '/api/activity']]) {
      expect((await mk(p!, m)).status).toBe(415);
    }
    expect((await call('POST', '/api/activity', { cookie, rawBody: '{nope' })).status).toBe(400);
  });
});

describe('publishing and verification', () => {
  it('verifies a real working level and answers 201 with a summary', async () => {
    h = await start();
    const cookie = await h.login('alice');
    const r = await call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } });
    expect(r.status).toBe(201);
    expect(r.json).toEqual({
      level: { id: 1, title: 'Glow lamp', story: 'Light the lamp.', author: 'Alice A.', createdAt: T0, plays: 0, completions: 0, ratingAvg: null, ratingCount: 0, myStars: null, mine: true, parts: 3, goals: 3 },
    });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('ignores client checks/issues/junk and stores the server-recomputed spec without issues', async () => {
    h = await start();
    const cookie = await h.login();
    const spec = goodSpec({ title: '  Padded title  ', story: '  a story ', checks: [{ text: 'cheat', id: 'lamp', key: 'b', t0: 0, t1: 1, lo: -9, hi: 9, abs: false }], issues: ['stale'], extra: 'junk' });
    spec.parts[0].fixed = true;
    spec.parts[1].on = true;
    spec.parts[2].zzz = 1;
    const id = (await call('POST', '/api/levels', { cookie, body: { spec } })).json.level.id;
    const got = (await call('GET', `/api/levels/${id}`, { cookie })).json;
    expect(got.level.title).toBe('Padded title');
    expect(got.spec.title).toBe('Padded title');
    expect(got.spec.story).toBe('a story');
    expect(got.spec.issues).toBeUndefined();
    expect(got.spec.extra).toBeUndefined();
    expect(got.spec.checks).toHaveLength(3);
    expect(got.spec.checks.map((c: any) => c.text)).not.toContain('cheat');
    expect(got.spec.parts[0]).not.toHaveProperty('fixed');
    expect(got.spec.parts[1]).not.toHaveProperty('on');
    expect(got.spec.parts[2]).not.toHaveProperty('zzz');
    expect(Object.keys(got.spec).sort()).toEqual(['checks', 'duration', 'id', 'parts', 'pulse', 'story', 'title', 'wires']);
    const [row] = await h.db.all<{ spec: string; status: string; created_at: number; updated_at: number }>('SELECT * FROM levels');
    expect(JSON.parse(row!.spec)).toEqual(got.spec);
    expect([row!.status, row!.created_at, row!.updated_at]).toEqual(['live', T0, T0]);
  });

  it('accepts optional fields (dial, waypoints, flip) and a missing story', async () => {
    h = await start();
    const cookie = await h.login();
    const spec = goodSpec({ story: undefined });
    spec.wires[0].flip = true;
    spec.wires[0].pts = [{ x: 4, y: 3 }];
    const r = await call('POST', '/api/levels', { cookie, body: { spec } });
    expect(r.status).toBe(201);
    expect(r.json.level.story).toBe('');
    const stored = (await call('GET', '/api/levels/1', { cookie })).json.spec;
    expect(stored.wires[0].flip).toBe(true);
    expect(stored.wires[0].pts).toEqual([{ x: 4, y: 3 }]);
    const withDial = goodSpec();
    withDial.parts[1].dial = 0.5;
    expect((await call('POST', '/api/levels', { cookie, body: { spec: withDial } })).status).toBe(201);
  });

  const issuesOf = async (spec: any) => {
    h = await start();
    const cookie = await h.login();
    const r = await call('POST', '/api/levels', { cookie, body: { spec } });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe('issues');
    expect(Array.isArray(r.json.issues) && r.json.issues.every((s: unknown) => typeof s === 'string' && s.length > 0)).toBe(true);
    expect(await h.db.all('SELECT 1 FROM levels')).toHaveLength(0);
    return r.json.issues as string[];
  };

  it('422: no goal', async () => {
    const s = goodSpec();
    s.parts[2].watch = false;
    expect((await issuesOf(s))[0]).toMatch(/goal/i);
  });
  it('422: goal handed to the player', async () => {
    const s = goodSpec();
    s.parts[2].give = true;
    expect((await issuesOf(s))[0]).toMatch(/locked/);
  });
  it('422: something burns out', async () => {
    const s = goodSpec();
    s.parts[0].variant = 3; // 12 V straight into a lamp
    s.parts[1].give = false;
    expect((await issuesOf(s))[0]).toMatch(/burns out/);
  });
  it('422: no pump / no pipes (both reported together)', async () => {
    const noPump = goodSpec();
    noPump.parts = noPump.parts.filter((p: any) => p.type !== 'pump');
    noPump.wires = [];
    expect(await issuesOf(noPump)).toEqual(['The circuit has no pump', 'No pipes laid']);
    await h.close();
    expect(await issuesOf(goodSpec({ wires: [] }))).toEqual(['No pipes laid']);
  });

  it.each<[string, (s: any) => void, RegExp]>([
    ['title missing', (s) => delete s.title, /title/],
    ['title blank', (s) => (s.title = '   '), /at least 1/],
    ['title too long', (s) => (s.title = 'x'.repeat(61)), /max 60/],
    ['title not a string', (s) => (s.title = 5), /string/],
    ['title with control characters', (s) => (s.title = 'a\u0000b'), /control/],
    ['title with a newline', (s) => (s.title = 'a\nb'), /control/],
    ['title with a lone surrogate', (s) => (s.title = 'a\ud800'), /Unicode/],
    ['story too long', (s) => (s.story = 'x'.repeat(501)), /max 500/],
    ['story with a control character', (s) => (s.story = 'a\u0007'), /control/],
    ['story not a string', (s) => (s.story = {}), /string/],
    ['id not an integer', (s) => (s.id = 1.5), /spec\.id/],
    ['id negative', (s) => (s.id = -1), /spec\.id/],
    ['duration 0', (s) => (s.duration = 0), /duration/],
    ['duration 21', (s) => (s.duration = 21), /duration/],
    ['duration a string', (s) => (s.duration = '4'), /duration/],
    ['pulse not a boolean', (s) => (s.pulse = 'yes'), /pulse/],
    ['parts not a list', (s) => (s.parts = {}), /parts/],
    ['61 parts', (s) => (s.parts = Array.from({ length: 61 }, (_, i) => ({ ...s.parts[0], id: `p${i}` }))), /at most 60/],
    ['151 wires', (s) => (s.wires = Array.from({ length: 151 }, (_, i) => ({ ...s.wires[0], id: `w${i}` }))), /at most 150/],
    ['wires not a list', (s) => (s.wires = null), /wires/],
    ['part not an object', (s) => (s.parts[0] = 7), /parts\[0\]/],
    ['unknown part type', (s) => (s.parts[0].type = 'warpdrive'), /known part/],
    ['prototype-polluting part type', (s) => (s.parts[0].type = 'constructor'), /known part/],
    ['part type not a string', (s) => (s.parts[0].type = 1), /known part/],
    ['part id too long', (s) => (s.parts[0].id = 'x'.repeat(25)), /short string/],
    ['part id with a dot', (s) => (s.parts[0].id = 'a.b'), /short string/],
    ['part id not a string', (s) => (s.parts[0].id = 3), /short string/],
    ['duplicate part ids', (s) => (s.parts[1].id = 'pump'), /used twice/],
    ['variant out of range', (s) => (s.parts[0].variant = 9), /variant/],
    ['variant not an integer', (s) => (s.parts[0].variant = 0.5), /variant/],
    ['position missing', (s) => delete s.parts[0].x, /x and y/],
    ['position absurd', (s) => (s.parts[0].y = 1e9), /x and y/],
    ['rotation invalid', (s) => (s.parts[0].rot = 4), /rot/],
    ['dial out of range', (s) => (s.parts[0].dial = 2), /dial/],
    ['give not boolean', (s) => (s.parts[1].give = 'y'), /give/],
    ['watch not boolean', (s) => (s.parts[2].watch = 1), /watch/],
    ['wire not an object', (s) => (s.wires[0] = null), /wires\[0\]/],
    ['wire id invalid', (s) => (s.wires[0].id = ''), /short string/],
    ['duplicate wire ids', (s) => (s.wires[1].id = s.wires[0].id), /used twice/],
    ['wire end malformed', (s) => (s.wires[0].a = 'pump.0'), /\{part, term\}/],
    ['wire to unknown part', (s) => (s.wires[0].a.part = 'ghost'), /unknown part/],
    ['wire terminal missing', (s) => (s.wires[0].b.term = 5), /does not exist/],
    ['wire terminal negative', (s) => (s.wires[0].b.term = -1), /does not exist/],
    ['wire terminal fractional', (s) => (s.wires[0].b.term = 0.5), /\{part, term\}/],
    ['wire flip not boolean', (s) => (s.wires[0].flip = 'x'), /flip/],
    ['wire pts not a list', (s) => (s.wires[0].pts = 'x'), /pts/],
    ['wire pts too many', (s) => (s.wires[0].pts = Array.from({ length: 21 }, () => ({ x: 1, y: 1 }))), /pts/],
    ['wire pts malformed', (s) => (s.wires[0].pts = [{ x: 'a', y: 1 }]), /pts/],
  ])('400: %s', async (_n, mutate, re) => {
    h = await start();
    const cookie = await h.login();
    const s = goodSpec();
    mutate(s);
    const r = await call('POST', '/api/levels', { cookie, body: { spec: s } });
    expect(r.status, r.text).toBe(400);
    expect(r.json.error).toMatch(re);
    expect(await h.db.all('SELECT 1 FROM levels')).toHaveLength(0);
  });

  it('400 for a missing / non-object spec, and for a spec over 100,000 characters; 413 for a huge body', async () => {
    h = await start();
    const cookie = await h.login();
    for (const body of [{}, { spec: null }, { spec: [] }, { spec: 'x' }]) expect((await call('POST', '/api/levels', { cookie, body })).status).toBe(400);
    expect((await call('POST', '/api/levels', { cookie, body: [] })).status).toBe(400);
    const big = await call('POST', '/api/levels', { cookie, body: { spec: goodSpec({ junk: 'x'.repeat(100_000) }) } });
    expect(big.status).toBe(400);
    expect(big.json.error).toMatch(/too large/);
    expect((await call('POST', '/api/levels', { cookie, body: { spec: goodSpec({ junk: 'x'.repeat(400_000) }) } })).status).toBe(413);
  });

  it('allows exactly 60 parts and 150 wires through validation (then verification decides)', async () => {
    h = await start();
    const cookie = await h.login();
    const s = goodSpec();
    for (let i = 0; i < 57; i++) s.parts.push({ id: `r${i}`, type: 'resistor', variant: 0, x: 1, y: 1, rot: 0 });
    for (let i = 0; i < 147; i++) s.wires.push({ ...s.wires[0], id: `x${i}` });
    const r = await call('POST', '/api/levels', { cookie, body: { spec: s } });
    expect(r.status).not.toBe(400);
  });

  it('limits a user to 20 live levels (409 {error:"limit"}); hidden and deleted levels do not count', async () => {
    h = await start();
    const cookie = await h.login();
    for (let batch = 0; batch < 2; batch++) {
      for (let i = 0; i < 10; i++) await publish(cookie, { title: `L${batch}-${i}` });
      h.clock.t += 3_600_001; // the publishing rate limit is per hour
    }
    const over = await call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } });
    expect(over.status).toBe(409);
    expect(over.json).toEqual({ error: 'limit' });
    expect((await call('DELETE', '/api/levels/1', { cookie })).status).toBe(204);
    await publish(cookie, { title: 'again' });
    await h.db.run("UPDATE levels SET status = 'hidden' WHERE id = 2");
    await publish(cookie, { title: 'after hide' });
    expect((await call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } })).status).toBe(409);
    // the limit is per user
    const bobCookie = await h.login('bob');
    await publish(bobCookie);
  });

  it('rate limits publishing and updating to 10 per hour per user (429 + Retry-After)', async () => {
    h = await start();
    const cookie = await h.login();
    for (let i = 0; i < 9; i++) await publish(cookie, { title: `t${i}` });
    expect((await call('PUT', '/api/levels/1', { cookie, body: { spec: goodSpec() } })).status).toBe(200); // 10th hit
    const r = await call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await call('PUT', '/api/levels/1', { cookie, body: { spec: goodSpec() } })).status).toBe(429);
    const other = await h.login('bob');
    expect((await call('POST', '/api/levels', { cookie: other, body: { spec: goodSpec() } })).status).toBe(201);
    h.clock.t += 3_600_001;
    expect((await call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } })).status).toBe(201);
  });
});

describe('update and delete', () => {
  it('only the author can update; keeps ratings; re-verifies; others get 404', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const id = await publish(a);
    await completeAs(b, id);
    expect((await rate(b, id, { stars: 4, review: 'nice' })).status).toBe(200);
    h.clock.t += 5000;
    const r = await call('PUT', `/api/levels/${id}`, { cookie: a, body: { spec: goodSpec({ title: 'Renamed', story: 'new story' }) } });
    expect(r.status).toBe(200);
    expect(r.json.level).toMatchObject({ id, title: 'Renamed', story: 'new story', ratingAvg: 4, ratingCount: 1, plays: 1, completions: 1, createdAt: T0, mine: true });
    const [row] = await h.db.all<{ updated_at: number; created_at: number }>('SELECT * FROM levels');
    expect([row!.created_at, row!.updated_at]).toEqual([T0, T0 + 5000]);
    expect((await call('GET', `/api/levels/${id}`, { cookie: a })).json.reviews).toHaveLength(1);

    const bad = goodSpec();
    bad.parts[2].watch = false;
    const f = await call('PUT', `/api/levels/${id}`, { cookie: a, body: { spec: bad } });
    expect(f.status).toBe(422);
    expect(f.json.error).toBe('issues');
    expect((await call('GET', `/api/levels/${id}`, { cookie: a })).json.level.title).toBe('Renamed');
    expect((await call('PUT', `/api/levels/${id}`, { cookie: a, body: { spec: { title: '' } } })).status).toBe(400);

    const other = await call('PUT', `/api/levels/${id}`, { cookie: b, body: { spec: goodSpec({ title: 'Hijack' }) } });
    expect(other.status).toBe(404);
    expect(other.json).toEqual({ error: 'Level not found' });
    expect((await call('PUT', '/api/levels/999', { cookie: a, body: { spec: goodSpec() } })).status).toBe(404);
    expect((await call('PUT', '/api/levels/abc', { cookie: a, body: { spec: goodSpec() } })).status).toBe(404);
    expect((await call('GET', `/api/levels/${id}`, { cookie: b })).json.level.title).toBe('Renamed');
  });

  it('an author can still update a hidden level, which stays hidden', async () => {
    h = await start();
    const a = await h.login('alice');
    const id = await publish(a);
    await h.db.run("UPDATE levels SET status = 'hidden'");
    expect((await call('PUT', `/api/levels/${id}`, { cookie: a, body: { spec: goodSpec({ title: 'Fixed' }) } })).status).toBe(200);
    expect(await h.db.all('SELECT status FROM levels')).toEqual([{ status: 'hidden' }]);
  });

  it('only the author can delete; ratings go, reports stay as cleared history, activity stays', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const id = await publish(a);
    const keep = await publish(a, { title: 'other' });
    await completeAs(b, id);
    await completeAs(b, keep);
    await rate(b, id, { stars: 5 });
    await rate(b, keep, { stars: 5 });
    await call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason: 'meh' } });
    expect((await call('DELETE', `/api/levels/${id}`, { cookie: b })).status).toBe(404);
    expect((await call('DELETE', '/api/levels/777', { cookie: a })).status).toBe(404);
    expect((await call('DELETE', '/api/levels/zzz', { cookie: a })).status).toBe(404);
    const r = await call('DELETE', `/api/levels/${id}`, { cookie: a });
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    expect(await h.db.all('SELECT id FROM levels')).toEqual([{ id: keep }]);
    expect(await h.db.all('SELECT level_id FROM ratings')).toEqual([{ level_id: keep }]);
    expect(await h.db.all('SELECT level_id, level_title, cleared_action, cleared_by FROM level_reports')).toEqual([
      { level_id: id, level_title: 'Glow lamp', cleared_action: 'delete', cleared_by: null },
    ]);
    expect(await h.db.all('SELECT 1 FROM activity')).toHaveLength(4);
    expect((await call('GET', `/api/levels/${id}`, { cookie: a })).status).toBe(404);
  });
});

describe('listing, ordering and pagination', () => {
  async function seed() {
    h = await start();
    const c = { a: await h.login('alice'), b: await h.login('bob'), c: await h.login('carol'), d: await h.login('dave') };
    const ids: number[] = [];
    for (let i = 1; i <= 5; i++) {
      h.clock.t += 1000;
      ids.push(await publish(c.a, { title: `Level ${i}` }));
    }
    const [l1, l2, l3, l4] = ids as [number, number, number, number, number];
    // L1: 3 players, nobody finishes (bob starts twice: still one player)
    await act(c.b, 'start', `U${l1}`); await act(c.b, 'start', `U${l1}`); await act(c.c, 'start', `U${l1}`); await act(c.d, 'start', `U${l1}`);
    // L2: 2 players, both finish (bob finishes twice: still one completion)
    await completeAs(c.b, l2); await act(c.b, 'complete', `U${l2}`, 2); await completeAs(c.c, l2);
    // L3: 2 players, one finish, rated 5
    await completeAs(c.b, l3); await act(c.c, 'start', `U${l3}`);
    await rate(c.b, l3, { stars: 5 });
    // L4: 2 players, one finish, rated 3
    await completeAs(c.c, l4); await act(c.b, 'start', `U${l4}`);
    await rate(c.c, l4, { stars: 3 });
    // L5: nobody. Activity on built-in and local levels must not count for anyone.
    await act(c.b, 'start', 'L5'); await act(c.b, 'start', `C${l1}`);
    return { c, ids };
  }
  const titles = (r: any) => r.json.levels.map((l: any) => l.title);

  it('popular (default): players, then completions, then rating, then newest', async () => {
    const { c } = await seed();
    const r = await call('GET', '/api/levels', { cookie: c.a });
    expect(r.status).toBe(200);
    expect(titles(r)).toEqual(['Level 1', 'Level 2', 'Level 3', 'Level 4', 'Level 5']);
    expect(r.json.levels[0]).toMatchObject({ plays: 3, completions: 0, ratingAvg: null, ratingCount: 0, mine: true, myStars: null });
    expect(r.json.levels[1]).toMatchObject({ plays: 2, completions: 2 });
    expect(r.json.levels[2]).toMatchObject({ plays: 2, completions: 1, ratingAvg: 5, ratingCount: 1 });
    expect(r.json.levels[3]).toMatchObject({ ratingAvg: 3 });
    expect(titles(await call('GET', '/api/levels?sort=popular', { cookie: c.a }))).toEqual(titles(r));
  });

  it('popular falls back to newest when everything else ties', async () => {
    h = await start();
    const a = await h.login();
    await publish(a, { title: 'old' });
    h.clock.t += 10;
    await publish(a, { title: 'new' });
    expect(titles(await call('GET', '/api/levels', { cookie: a }))).toEqual(['new', 'old']);
  });

  it('sort=new and sort=rating', async () => {
    const { c } = await seed();
    expect(titles(await call('GET', '/api/levels?sort=new', { cookie: c.a }))).toEqual(['Level 5', 'Level 4', 'Level 3', 'Level 2', 'Level 1']);
    expect(titles(await call('GET', '/api/levels?sort=rating', { cookie: c.a }))).toEqual(['Level 3', 'Level 4', 'Level 1', 'Level 2', 'Level 5']);
  });

  it('shows myStars and mine per caller', async () => {
    const { c } = await seed();
    const r = await call('GET', '/api/levels', { cookie: c.b });
    const byTitle = Object.fromEntries(r.json.levels.map((l: any) => [l.title, l]));
    expect(byTitle['Level 3']).toMatchObject({ myStars: 5, mine: false });
    expect(byTitle['Level 4']).toMatchObject({ myStars: null, mine: false });
  });

  it('paginates with limit and offset; clamps limit; validates the query', async () => {
    const { c } = await seed();
    expect(titles(await call('GET', '/api/levels?limit=2', { cookie: c.a }))).toEqual(['Level 1', 'Level 2']);
    expect(titles(await call('GET', '/api/levels?limit=2&offset=2', { cookie: c.a }))).toEqual(['Level 3', 'Level 4']);
    expect(titles(await call('GET', '/api/levels?limit=2&offset=4', { cookie: c.a }))).toEqual(['Level 5']);
    expect(titles(await call('GET', '/api/levels?limit=2&offset=40', { cookie: c.a }))).toEqual([]);
    expect(titles(await call('GET', '/api/levels?limit=0', { cookie: c.a }))).toHaveLength(1);
    expect(titles(await call('GET', '/api/levels?limit=500', { cookie: c.a }))).toHaveLength(5);
    for (const q of ['sort=best', 'sort=new&sort=rating', 'limit=abc', 'limit=1.5', 'limit=-1', 'offset=-1', 'offset=x', 'limit=1&limit=2', 'offset=1000000000']) {
      const r = await call('GET', `/api/levels?${q}`, { cookie: c.a });
      expect(r.status, q).toBe(400);
      expect(typeof r.json.error).toBe('string');
    }
  });

  it('caps the page at 50 levels by default 30', async () => {
    h = await start();
    const a = await h.login();
    for (let i = 0; i < 55; i++) {
      await h.db.run("INSERT INTO levels (author_id, title, story, spec, status, created_at, updated_at) VALUES (1, ?, '', ?, 'live', ?, ?)", [`n${i}`, JSON.stringify(goodSpec()), i, i]);
    }
    expect((await call('GET', '/api/levels', { cookie: a })).json.levels).toHaveLength(30);
    expect((await call('GET', '/api/levels?limit=50', { cookie: a })).json.levels).toHaveLength(50);
    expect((await call('GET', '/api/levels?limit=50&offset=50', { cookie: a })).json.levels).toHaveLength(5);
  });

  it('counts distinct part types and goals; rounds averages to one decimal', async () => {
    h = await start();
    const a = await h.login('alice');
    const id = await publish(a);
    const cs = [await h.login('bob'), await h.login('carol'), await h.login('dave')];
    for (const [i, s] of [5, 4, 4].entries()) {
      await completeAs(cs[i]!, id);
      await rate(cs[i]!, id, { stars: s });
    }
    expect((await call('GET', `/api/levels/${id}`, { cookie: a })).json.level).toMatchObject({ ratingAvg: 4.3, ratingCount: 3, parts: 3, goals: 3, plays: 3, completions: 3 });
  });

  it('rate-limits the read/write community routes at 120 per minute per user', async () => {
    h = await start();
    const a = await h.login();
    for (let i = 0; i < 120; i++) await h.call('GET', '/api/levels', { cookie: a });
    const r = await call('GET', '/api/levels', { cookie: a });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBeTruthy();
    h.clock.t += 60_001;
    expect((await call('GET', '/api/levels', { cookie: a })).status).toBe(200);
  });
});

describe('GET /api/levels/:id', () => {
  it('returns summary, spec and reviews (newest first; text reviews and the caller\'s own)', async () => {
    h = await start();
    const a = await h.login('alice');
    const [b, c, d] = [await h.login('bob'), await h.login('carol'), await h.login('dave')];
    const id = await publish(a);
    for (const x of [b, c, d]) await completeAs(x, id);
    await rate(b, id, { stars: 5, review: 'first!' }); h.clock.t += 10;
    await rate(c, id, { stars: 2 }); h.clock.t += 10; // no text: only visible to carol
    await rate(d, id, { stars: 4, review: '  Great  ' }); h.clock.t += 10;
    const forA = (await call('GET', `/api/levels/${id}`, { cookie: a })).json;
    expect(forA.reviews).toEqual([
      { stars: 4, review: 'Great', author: 'Dave', at: T0 + 20, mine: false },
      { stars: 5, review: 'first!', author: 'Bob B.', at: T0, mine: false },
    ]);
    const forC = (await call('GET', `/api/levels/${id}`, { cookie: c })).json;
    expect(forC.reviews.map((r: any) => [r.stars, r.mine])).toEqual([[4, false], [2, true], [5, false]]);
    expect(forC.reviews[1]).toEqual({ stars: 2, review: '', author: 'Mary C.', at: T0 + 10, mine: true });
    expect(forC.level.myStars).toBe(2);
    expect(forC.spec.title).toBe('Glow lamp');
  });

  it('returns only the latest 50 text reviews', async () => {
    h = await start();
    const a = await h.login('alice');
    const id = await publish(a);
    for (let i = 0; i < 60; i++) {
      const u = await h.db.run('INSERT INTO users (sub, email, name, created_at, last_login) VALUES (?, ?, ?, 1, 1)', [`s${i}`, `e${i}@y.z`, 'Zed Q']);
      await h.db.run('INSERT INTO ratings (level_id, user_id, stars, review, created_at, updated_at) VALUES (?, ?, 3, ?, ?, ?)', [id, u.insertId, `r${i}`, i, i]);
    }
    const users = Array.from({ length: 60 });
    const r = (await call('GET', `/api/levels/${id}`, { cookie: a })).json;
    expect(r.reviews).toHaveLength(50);
    expect(r.reviews[0].review).toBe(`r${users.length - 1}`);
    expect(r.level.ratingCount).toBe(users.length);
  });

  it('404 for unknown ids and non-numeric ids', async () => {
    h = await start();
    const a = await h.login();
    for (const p of ['/api/levels/5', '/api/levels/abc', '/api/levels/1e3', '/api/levels/9999999999999']) {
      const r = await call('GET', p, { cookie: a });
      expect(r.status).toBe(404);
      expect(r.json).toEqual({ error: 'Level not found' });
    }
  });
});

describe('ratings', () => {
  async function setup() {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const id = await publish(a);
    return { a, b, id };
  }

  it('refuses your own level (403 own-level), unplayed levels (403 play-first) and unknown levels (404)', async () => {
    const { a, b, id } = await setup();
    let r = await rate(a, id, { stars: 5 });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: 'own-level' });
    await act(b, 'start', `U${id}`); // started is not enough
    await act(a, 'complete', `U${id}`, 3); // someone else completing does not help
    r = await rate(b, id, { stars: 5 });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: 'play-first' });
    expect((await rate(b, 404, { stars: 5 })).status).toBe(404);
    expect((await rate(b, 'x' as never, { stars: 5 })).status).toBe(404);
    expect(await h.db.all('SELECT 1 FROM ratings')).toHaveLength(0);
  });

  it('upserts: a second rating replaces the first and keeps created_at', async () => {
    const { b, id } = await setup();
    await completeAs(b, id);
    const first = await rate(b, id, { stars: 2, review: 'meh' });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ level: expect.objectContaining({ id, ratingAvg: 2, ratingCount: 1, myStars: 2, mine: false }) });
    h.clock.t += 1000;
    const second = await rate(b, id, { stars: 5 });
    expect(second.json.level).toMatchObject({ ratingAvg: 5, ratingCount: 1, myStars: 5 });
    const [row] = await h.db.all<Record<string, unknown>>('SELECT * FROM ratings');
    expect(row).toMatchObject({ stars: 5, review: null, created_at: T0, updated_at: T0 + 1000 });
  });

  it('stores trimmed reviews; blank review is NULL; accepts exactly 500 characters and unicode', async () => {
    const { b, id } = await setup();
    await completeAs(b, id);
    await rate(b, id, { stars: 3, review: '  fun 🌊  ' });
    expect(await h.db.all('SELECT review FROM ratings')).toEqual([{ review: 'fun 🌊' }]);
    await rate(b, id, { stars: 3, review: '   ' });
    expect(await h.db.all('SELECT review FROM ratings')).toEqual([{ review: null }]);
    await rate(b, id, { stars: 3, review: null });
    expect((await rate(b, id, { stars: 3, review: 'x'.repeat(500) })).status).toBe(200);
  });

  it.each<[string, unknown]>([
    ['missing stars', {}],
    ['stars 0', { stars: 0 }],
    ['stars 6', { stars: 6 }],
    ['fractional stars', { stars: 2.5 }],
    ['string stars', { stars: '5' }],
    ['review too long', { stars: 5, review: 'x'.repeat(501) }],
    ['review not a string', { stars: 5, review: 5 }],
    ['review with a newline', { stars: 5, review: 'a\nb' }],
    ['review with a control character', { stars: 5, review: 'a\u0000b' }],
    ['review with a lone surrogate', { stars: 5, review: 'a\ud800' }],
  ])('400: %s', async (_n, body) => {
    const { b, id } = await setup();
    await completeAs(b, id);
    const r = await rate(b, id, body);
    expect(r.status).toBe(400);
    expect(typeof r.json.error).toBe('string');
    expect(await h.db.all('SELECT 1 FROM ratings')).toHaveLength(0);
  });

  it('400 when the body is not JSON-object shaped', async () => {
    const { b, id } = await setup();
    expect((await call('PUT', `/api/levels/${id}/rating`, { cookie: b, body: 'x' })).status).toBe(400);
  });

  it('DELETE removes only your own rating, is idempotent (204) and 404s for malformed ids', async () => {
    const { a, b, id } = await setup();
    const c = await h.login('carol');
    await completeAs(b, id); await completeAs(c, id);
    await rate(b, id, { stars: 1 }); await rate(c, id, { stars: 5 });
    expect((await call('DELETE', `/api/levels/${id}/rating`, { cookie: b })).status).toBe(204);
    expect((await call('DELETE', `/api/levels/${id}/rating`, { cookie: b })).status).toBe(204);
    expect((await call('DELETE', `/api/levels/${id}/rating`, { cookie: a })).status).toBe(204);
    expect((await call('DELETE', '/api/levels/77/rating', { cookie: b })).status).toBe(204);
    expect((await call('DELETE', '/api/levels/q/rating', { cookie: b })).status).toBe(404);
    expect(await h.db.all('SELECT user_id, stars FROM ratings')).toEqual([{ user_id: 3, stars: 5 }]);
    expect((await call('GET', `/api/levels/${id}`, { cookie: b })).json.level).toMatchObject({ myStars: null, ratingAvg: 5, ratingCount: 1 });
  });

  it('a hidden level cannot be rated by others (404)', async () => {
    const { b, id } = await setup();
    await completeAs(b, id);
    await h.db.run("UPDATE levels SET status = 'hidden'");
    expect((await rate(b, id, { stars: 4 })).status).toBe(404);
  });
});

describe('reports', () => {
  it('never hides a level automatically; the same user cannot stack open reports', async () => {
    h = await start();
    const a = await h.login('alice');
    const [b, c, d, e] = [await h.login('bob'), await h.login('carol'), await h.login('dave'), await h.login('erin')];
    const id = await publish(a);
    for (const x of [b, c, d, e]) await completeAs(x, id);
    const rep = (cookie: string, reason: unknown = 'rude') => call('POST', `/api/levels/${id}/report`, { cookie, body: { reason } });
    const r = await rep(b);
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    await rep(b); await rep(b, 'again'); // earlier report still open: ignored
    expect(await h.db.all('SELECT reason, level_title, cleared_at FROM level_reports')).toEqual([{ reason: 'rude', level_title: 'Glow lamp', cleared_at: null }]);
    for (const x of [c, d, e]) expect((await rep(x)).status).toBe(204);
    expect(await h.db.all('SELECT status FROM levels WHERE id = ?', [id])).toEqual([{ status: 'live' }]);
    expect(await h.db.all('SELECT 1 FROM level_reports')).toHaveLength(4);
  });

  it('allows a new report once the earlier one has been cleared', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const id = await publish(a);
    await completeAs(b, id);
    const rep = (reason: string) => call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason } });
    await rep('first');
    await h.db.run("UPDATE level_reports SET cleared_at = 5, cleared_action = 'ignore', cleared_by = 0");
    expect((await rep('second')).status).toBe(204);
    expect(await h.db.all('SELECT reason, cleared_at FROM level_reports ORDER BY id')).toEqual([
      { reason: 'first', cleared_at: 5 },
      { reason: 'second', cleared_at: null },
    ]);
  });

  it('403 play-history without a completed level; hidden levels are 404 for others', async () => {
    h = await start();
    const a = await h.login('alice');
    const [b, c] = [await h.login('bob'), await h.login('carol')];
    const id = await publish(a);
    const other = await publish(a, { title: 'other' });
    const rep = (cookie: string, lvl = id) => call('POST', `/api/levels/${lvl}/report`, { cookie, body: { reason: 'x' } });
    await act(b, 'start', `U${id}`); // a start is not enough
    const no = await rep(b);
    expect(no.status).toBe(403);
    expect(no.json).toEqual({ error: 'play-history' });
    await act(b, 'complete', 'L1', 3); // any level counts
    expect((await rep(b)).status).toBe(204);
    await completeAs(c, other);
    await h.db.run("UPDATE levels SET status = 'hidden' WHERE id = ?", [id]);
    expect((await rep(c)).status).toBe(404);
    expect(await h.db.all('SELECT 1 FROM level_reports')).toHaveLength(1);
  });

  it('refuses reporting your own level; validates the reason; 404s for unknown levels', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const id = await publish(a);
    await completeAs(a, await publish(b, { title: 'bobs' }));
    await completeAs(b, id);
    const own = await call('POST', `/api/levels/${id}/report`, { cookie: a, body: { reason: 'x' } });
    expect(own.status).toBe(403);
    expect(own.json).toEqual({ error: 'own-level' });
    for (const reason of [undefined, 5, 'x'.repeat(201), 'a\u0000b', 'a\ud800']) {
      expect((await call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason } })).status).toBe(400);
    }
    expect((await call('POST', `/api/levels/${id}/report`, { cookie: b, body: {} })).status).toBe(400);
    expect((await call('POST', `/api/levels/${id}/report`, { cookie: b })).status).toBe(415);
    expect((await call('POST', '/api/levels/88/report', { cookie: b, body: { reason: 'x' } })).status).toBe(404);
    expect((await call('POST', '/api/levels/z/report', { cookie: b, body: { reason: 'x' } })).status).toBe(404);
    expect((await call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason: 'x'.repeat(200) } })).status).toBe(204);
    expect((await call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason: '' } })).status).toBe(204);
    expect(await h.db.all('SELECT 1 FROM level_reports')).toHaveLength(1);
  });
});

describe('activity', () => {
  it('stores start and complete events (append-only, no dedupe) for the signed-in user', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    h.clock.t += 7;
    const r = await act(a, 'start', 'L3');
    expect(r.status).toBe(204);
    expect(r.text).toBe('');
    await act(a, 'start', 'L3');
    await act(a, 'complete', 'L3', 2);
    await act(b, 'start', 'sandbox', 3); // stars ignored on start
    await act(b, 'start', 'editor', 0);
    await act(b, 'start', 'C1234567890');
    await act(b, 'start', 'U99999'); // unknown community level: accepted silently
    expect(await h.db.all('SELECT user_id, event, level_key, stars, created_at FROM activity ORDER BY id')).toEqual([
      { user_id: 1, event: 'start', level_key: 'L3', stars: null, created_at: T0 + 7 },
      { user_id: 1, event: 'start', level_key: 'L3', stars: null, created_at: T0 + 7 },
      { user_id: 1, event: 'complete', level_key: 'L3', stars: 2, created_at: T0 + 7 },
      { user_id: 2, event: 'start', level_key: 'sandbox', stars: null, created_at: T0 + 7 },
      { user_id: 2, event: 'start', level_key: 'editor', stars: null, created_at: T0 + 7 },
      { user_id: 2, event: 'start', level_key: 'C1234567890', stars: null, created_at: T0 + 7 },
      { user_id: 2, event: 'start', level_key: 'U99999', stars: null, created_at: T0 + 7 },
    ]);
  });

  it('accepts every documented key shape and rejects everything else', async () => {
    h = await start();
    const a = await h.login();
    for (const l of ['L1', 'L12', 'L123', 'U1', 'U123456789012', 'C0', 'C123456789012', 'sandbox', 'editor']) {
      expect((await act(a, 'start', l)).status, l).toBe(204);
    }
    for (const l of ['L1234', 'L', 'U', 'U1234567890123', 'C', 'Cx', 'l1', 'Sandbox', 'sandbox ', 'editor2', '', 'L1\n', '../x', 'U1;DROP']) {
      const r = await act(a, 'start', l);
      expect(r.status, JSON.stringify(l)).toBe(400);
      expect(typeof r.json.error).toBe('string');
    }
    expect((await call('POST', '/api/activity', { cookie: a, body: { event: 'start', level: 5 } })).status).toBe(400);
    expect((await call('POST', '/api/activity', { cookie: a, body: { event: 'start' } })).status).toBe(400);
    for (const event of ['stop', '', 5, undefined]) expect((await call('POST', '/api/activity', { cookie: a, body: { event, level: 'L1' } })).status).toBe(400);
    expect((await call('POST', '/api/activity', { cookie: a, body: 'x' })).status).toBe(400);
    expect(await h.db.all('SELECT 1 FROM activity')).toHaveLength(9);
  });

  it('complete needs integer stars 1-3', async () => {
    h = await start();
    const a = await h.login();
    for (const stars of [undefined, 0, 4, -1, 1.5, '3', null]) {
      const r = await call('POST', '/api/activity', { cookie: a, body: { event: 'complete', level: 'L1', stars } });
      expect(r.status, String(stars)).toBe(400);
      expect(r.json.error).toMatch(/stars/);
    }
    for (const s of [1, 2, 3]) expect((await act(a, 'complete', 'L1', s)).status).toBe(204);
    expect(await h.db.all('SELECT stars FROM activity ORDER BY id')).toEqual([{ stars: 1 }, { stars: 2 }, { stars: 3 }]);
  });

  it('is limited to 300 per minute per user', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    for (let i = 0; i < 300; i++) await h.call('POST', '/api/activity', { cookie: a, body: { event: 'start', level: 'L1' } });
    const r = await act(a, 'start', 'L1');
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await act(b, 'start', 'L1')).status).toBe(204);
    h.clock.t += 60_001;
    expect((await act(a, 'start', 'L1')).status).toBe(204);
    expect(await h.db.all('SELECT 1 FROM activity')).toHaveLength(302);
  });
});

describe('account deletion', () => {
  it('removes the user\'s levels (with ratings/reports), their ratings/reports elsewhere and all their activity', async () => {
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const c = await h.login('carol');
    const la = await publish(a, { title: 'alice level' });
    const lb = await publish(b, { title: 'bob level' });
    await completeAs(b, la); await completeAs(c, la); await completeAs(a, lb); await completeAs(c, lb);
    await rate(b, la, { stars: 4 }); await rate(c, la, { stars: 2 }); await rate(a, lb, { stars: 5 }); await rate(c, lb, { stars: 1 });
    await call('POST', `/api/levels/${la}/report`, { cookie: b, body: { reason: 'r1' } });
    await call('POST', `/api/levels/${lb}/report`, { cookie: a, body: { reason: 'r2' } });
    await call('POST', `/api/levels/${lb}/report`, { cookie: c, body: { reason: 'r3' } });

    expect((await call('DELETE', '/api/me', { cookie: a })).status).toBe(204);
    expect(await h.db.all('SELECT id, title FROM levels')).toEqual([{ id: lb, title: 'bob level' }]);
    expect(await h.db.all('SELECT level_id, user_id FROM ratings ORDER BY user_id')).toEqual([{ level_id: lb, user_id: 3 }]);
    expect(await h.db.all('SELECT level_id, user_id FROM level_reports')).toEqual([{ level_id: lb, user_id: 3 }]);
    expect((await h.db.all<{ user_id: number }>('SELECT DISTINCT user_id FROM activity ORDER BY user_id')).map((r) => r.user_id)).toEqual([2, 3]);
    expect((await call('GET', `/api/levels/${la}`, { cookie: b })).status).toBe(404);
    expect((await call('GET', `/api/levels/${lb}`, { cookie: b })).json.level).toMatchObject({ ratingCount: 1, ratingAvg: 1 });

    expect((await call('DELETE', '/api/me', { cookie: b })).status).toBe(204);
    expect(await h.db.all('SELECT 1 FROM levels')).toHaveLength(0);
    expect(await h.db.all('SELECT 1 FROM ratings')).toHaveLength(0);
    expect(await h.db.all('SELECT user_id FROM activity GROUP BY user_id')).toEqual([{ user_id: 3 }]);
  });
});

describe('privacy', () => {
  it('derives display names as first word + last initial, never an email', () => {
    expect(displayName('Ada Lovelace')).toBe('Ada L.');
    expect(displayName('  Mary   Ann  smith ')).toBe('Mary S.');
    expect(displayName('Ada')).toBe('Ada');
    expect(displayName('élodie ötzi')).toBe('élodie Ö.');
    expect(displayName('😀 🌊x')).toBe('😀 🌊.');
    expect(displayName('x'.repeat(40) + ' Yo')).toBe(`${'x'.repeat(20)} Y.`);
    expect(displayName('ada@school.org')).toBe('Player');
    expect(displayName('Ada ada@school.org')).toBe('Ada');
    expect(displayName('')).toBe('Player');
    expect(displayName('   ')).toBe('Player');
    expect(displayName(null)).toBe('Player');
    expect(displayName(undefined)).toBe('Player');
  });

  it('no response of any community route contains an email address or the raw full name', async () => {
    seen = [];
    h = await start();
    const a = await h.login('alice');
    const b = await h.login('bob');
    const c = await h.login('carol');
    const e = await h.login('erin'); // a Google "name" that is an email address
    const id = await publish(e, { title: 'by erin' });
    await completeAs(a, id); await completeAs(b, id); await completeAs(c, id);
    await rate(a, id, { stars: 5, review: 'good' }); await rate(c, id, { stars: 3, review: 'ok' });
    await call('POST', `/api/levels/${id}/report`, { cookie: b, body: { reason: 'x' } });
    const list = await call('GET', '/api/levels', { cookie: a });
    const one = await call('GET', `/api/levels/${id}`, { cookie: b });
    expect(list.json.levels[0].author).toBe('Player');
    expect(one.json.reviews.map((r: any) => r.author).sort()).toEqual(['Alice A.', 'Mary C.']);
    const all = seen.join('\n');
    for (const m of EMAILS) expect(all).not.toContain(m);
    expect(all).not.toMatch(/@/);
    expect(all).not.toContain('Carol-Smith');
    expect(all).not.toContain('Mary Ann');
    expect(all).not.toContain('sub-');
    expect(all).not.toContain('googleusercontent');
    expect(all).not.toMatch(/"(email|picture|name|sub|user_id|author_id)"/);
  });
});
