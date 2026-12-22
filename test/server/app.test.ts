// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { CSP } from '../../server/app.js';
import type { Db } from '../../server/db.js';
import { alice, bob, entry, makeStaticDir, startApp, T0, type Harness } from './helpers.js';

let h: Harness;
afterEach(async () => { await h?.close(); h = undefined as never; });

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const KEY = 'hydro.progress';

describe('GET /api/config', () => {
  it('reports auth on with the client id', async () => {
    h = await startApp();
    const r = await h.call('GET', '/api/config');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ auth: true, googleClientId: 'client-123.apps.googleusercontent.com' });
  });
  it('reports auth off, without an id, when GOOGLE_CLIENT_ID is unset', async () => {
    h = await startApp({ env: { GOOGLE_CLIENT_ID: '' } });
    expect((await h.call('GET', '/api/config')).json).toEqual({ auth: false });
  });
  it('reports auth off when no verifier is wired in', async () => {
    h = await startApp({ deps: { verifyGoogle: undefined } });
    expect((await h.call('GET', '/api/config')).json).toEqual({ auth: false });
  });
});

describe('sign in', () => {
  it('creates a user and a session, sets a hardened cookie and returns the user', async () => {
    h = await startApp();
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ user: { id: 1, name: 'Alice A', email: 'alice@school.org', picture: 'https://lh3.googleusercontent.com/a/alice', isAdmin: false } });
    expect(h.verify.calls).toEqual(['alice']);
    expect(r.cookies).toHaveLength(1);
    const c = r.cookies[0]!;
    expect(c).toMatch(/^hydro_session=[A-Za-z0-9_-]{43};/);
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Lax');
    expect(c).toContain('Path=/');
    expect(c).toContain(`Max-Age=${30 * 86400}`);
    expect(c).not.toContain('Secure'); // test config is not production
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('stores only the SHA-256 of the token', async () => {
    h = await startApp();
    const cookie = await h.login();
    const token = cookie.split('=')[1]!;
    const rows = await h.db.all<{ token_hash: string; user_id: number; created_at: number; expires_at: number }>('SELECT * FROM sessions');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(sha(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]!.expires_at - rows[0]!.created_at).toBe(30 * 86400_000);
  });

  it('marks the cookie Secure in production and honours SESSION_DAYS', async () => {
    h = await startApp({ env: { NODE_ENV: 'production', SESSION_DAYS: '1' } });
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(r.cookies[0]).toContain('Secure');
    expect(r.cookies[0]).toContain('Max-Age=86400');
  });

  it('allows Secure to be forced on or off explicitly', async () => {
    h = await startApp({ env: { COOKIE_SECURE: 'true' } });
    expect((await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } })).cookies[0]).toContain('Secure');
    await h.close();
    h = await startApp({ env: { NODE_ENV: 'production', COOKIE_SECURE: 'false' } });
    expect((await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } })).cookies[0]).not.toContain('Secure');
  });

  it('updates the same user on a later sign-in (upsert by sub)', async () => {
    h = await startApp({ identities: { v1: alice, v2: { ...alice, name: 'Alice Renamed', email: 'alice2@school.org', picture: undefined } } });
    const a = await h.call('POST', '/api/auth/google', { body: { credential: 'v1' } });
    h.clock.t += 5000;
    const b = await h.call('POST', '/api/auth/google', { body: { credential: 'v2' } });
    expect(b.json.user).toEqual({ id: a.json.user.id, name: 'Alice Renamed', email: 'alice2@school.org', picture: null, isAdmin: false });
    const [u] = await h.db.all<{ created_at: number; last_login: number }>('SELECT created_at, last_login FROM users');
    expect(u).toEqual({ created_at: T0, last_login: T0 + 5000 });
    expect(await h.db.all('SELECT 1 FROM users')).toHaveLength(1);
    expect(await h.db.all('SELECT 1 FROM sessions')).toHaveLength(2);
  });

  it('falls back to the email name, and drops over-long picture URLs', async () => {
    h = await startApp({ identities: { anon: { sub: 's1', email: 'kid@school.org', email_verified: true, name: '', picture: 'https://x/' + 'a'.repeat(2100) } } });
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'anon' } });
    expect(r.json.user).toMatchObject({ name: 'kid', picture: null });
  });

  it('purges expired sessions when someone signs in', async () => {
    h = await startApp();
    await h.login();
    h.clock.t += 31 * 86400_000;
    await h.login('bob');
    const rows = await h.db.all<{ user_id: number }>('SELECT user_id FROM sessions');
    expect(rows).toEqual([{ user_id: 2 }]);
  });

  it.each([
    ['missing', {}],
    ['null', { credential: null }],
    ['number', { credential: 5 }],
    ['object', { credential: {} }],
    ['empty', { credential: '' }],
    ['oversized', { credential: 'x'.repeat(8193) }],
    ['array body', [1]],
  ])('400 for a %s credential', async (_n, body) => {
    h = await startApp();
    const r = await h.call('POST', '/api/auth/google', { body });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/credential/);
    expect(h.verify.calls).toEqual([]);
  });

  it('400 when there is no body at all', async () => {
    h = await startApp();
    const r = await h.call('POST', '/api/auth/google', { headers: { 'Content-Type': 'application/json' } });
    expect(r.status).toBe(400);
  });

  it('401 (without leaking the reason) when Google rejects the token', async () => {
    h = await startApp();
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'forged' } });
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: 'Google sign-in could not be verified' });
    expect(r.text).not.toContain('recipient');
    expect(r.cookies).toEqual([]);
  });

  it('401 for unverified email and for missing sub/email', async () => {
    h = await startApp({
      identities: {
        unverified: { ...alice, email_verified: false },
        nosub: { ...alice, sub: '' },
        noemail: { ...alice, email: '' },
      },
    });
    for (const c of ['unverified', 'nosub', 'noemail']) {
      const r = await h.call('POST', '/api/auth/google', { body: { credential: c } });
      expect(r.status, c).toBe(401);
      expect(r.json.error).toMatch(/verified email/);
    }
    expect(await h.db.all('SELECT 1 FROM users')).toHaveLength(0);
  });

  it('503 when sign-in is not configured', async () => {
    h = await startApp({ env: { GOOGLE_CLIENT_ID: '' } });
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(r.status).toBe(503);
    expect(r.json.error).toMatch(/not configured/);
    expect(h.verify.calls).toEqual([]);
  });

  describe('ALLOWED_EMAIL_DOMAINS', () => {
    it('lets listed domains in (case-insensitively) and refuses others with 403', async () => {
      h = await startApp({
        env: { ALLOWED_EMAIL_DOMAINS: ' School.org , @college.edu ' },
        identities: { alice, bob, upper: { ...alice, sub: 'u', email: 'Mixed@SCHOOL.ORG' }, sub: { ...alice, sub: 's', email: 'x@mail.school.org' }, college: { ...alice, sub: 'c', email: 'z@college.edu' } },
      });
      expect((await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } })).status).toBe(200);
      expect((await h.call('POST', '/api/auth/google', { body: { credential: 'upper' } })).status).toBe(200);
      expect((await h.call('POST', '/api/auth/google', { body: { credential: 'college' } })).status).toBe(200);
      for (const c of ['bob', 'sub']) {
        const r = await h.call('POST', '/api/auth/google', { body: { credential: c } });
        expect(r.status, c).toBe(403);
        expect(r.cookies).toEqual([]);
      }
      expect(await h.db.all('SELECT 1 FROM users')).toHaveLength(3);
    });
  });
});

describe('GET /api/me', () => {
  it('401 without a session', async () => {
    h = await startApp();
    const r = await h.call('GET', '/api/me');
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: 'Not signed in' });
    expect(r.cookies).toEqual([]);
  });

  it('returns the signed-in user', async () => {
    h = await startApp();
    const cookie = await h.login('bob');
    const r = await h.call('GET', '/api/me', { cookie });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ user: { id: 1, name: 'Bob B', email: 'bob@other.com', picture: null, isAdmin: false } });
  });

  it('finds the cookie among several and ignores malformed cookie fragments', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('GET', '/api/me', { cookie: `foo=bar; junk; =x; ${cookie}; z=1` });
    expect(r.status).toBe(200);
  });

  it('expires sessions after SESSION_DAYS, deleting the row and clearing the cookie', async () => {
    h = await startApp({ env: { SESSION_DAYS: '2' } });
    const cookie = await h.login();
    h.clock.t += 2 * 86400_000 - 1;
    expect((await h.call('GET', '/api/me', { cookie })).status).toBe(200);
    h.clock.t += 1;
    const r = await h.call('GET', '/api/me', { cookie });
    expect(r.status).toBe(401);
    expect(r.cookies[0]).toMatch(/^hydro_session=;/);
    expect(r.cookies[0]).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(await h.db.all('SELECT 1 FROM sessions')).toHaveLength(0);
  });

  it('rejects unknown and wrongly shaped tokens and clears the stale cookie', async () => {
    h = await startApp();
    for (const bad of ['a'.repeat(43), 'short', 'a'.repeat(44), '!'.repeat(43)]) {
      const r = await h.call('GET', '/api/me', { cookie: `hydro_session=${bad}` });
      expect(r.status, bad).toBe(401);
      expect(r.cookies[0]).toMatch(/^hydro_session=;/);
    }
  });

  it('supports HEAD', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('HEAD', '/api/me', { cookie });
    expect(r.status).toBe(200);
    expect(r.text).toBe('');
  });
});

describe('logout and account deletion', () => {
  it('logout deletes the session row and clears the cookie', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('POST', '/api/auth/logout', { cookie });
    expect(r.status).toBe(204);
    expect(r.cookies[0]).toMatch(/^hydro_session=;/);
    expect(await h.db.all('SELECT 1 FROM sessions')).toHaveLength(0);
    expect((await h.call('GET', '/api/me', { cookie })).status).toBe(401);
  });

  it('logout is idempotent and fine without a session', async () => {
    h = await startApp();
    const cookie = await h.login();
    expect((await h.call('POST', '/api/auth/logout', { cookie })).status).toBe(204);
    expect((await h.call('POST', '/api/auth/logout', { cookie })).status).toBe(204);
    expect((await h.call('POST', '/api/auth/logout')).status).toBe(204);
    expect((await h.call('POST', '/api/auth/logout', { cookie: 'hydro_session=garbage' })).status).toBe(204);
  });

  it('logout only ends the current session, not other devices', async () => {
    h = await startApp();
    const c1 = await h.login();
    const c2 = await h.login();
    await h.call('POST', '/api/auth/logout', { cookie: c1 });
    expect((await h.call('GET', '/api/me', { cookie: c2 })).status).toBe(200);
  });

  it('DELETE /api/me removes the user, their saves and all sessions, but nobody else', async () => {
    h = await startApp();
    const a1 = await h.login('alice');
    const a2 = await h.login('alice');
    const b = await h.login('bob');
    await h.call('PUT', '/api/saves', { cookie: a1, body: { saves: { [KEY]: entry('a', 5) } } });
    await h.call('PUT', '/api/saves', { cookie: b, body: { saves: { [KEY]: entry('b', 5) } } });
    const r = await h.call('DELETE', '/api/me', { cookie: a1 });
    expect(r.status).toBe(204);
    expect(r.cookies[0]).toMatch(/^hydro_session=;/);
    expect((await h.call('GET', '/api/me', { cookie: a2 })).status).toBe(401);
    expect(await h.db.all('SELECT sub FROM users')).toEqual([{ sub: 'sub-bob' }]);
    const bobId = (await h.call('GET', '/api/me', { cookie: b })).json.user.id;
    expect(await h.db.all('SELECT user_id FROM sessions')).toEqual([{ user_id: bobId }]);
    expect(await h.db.all('SELECT user_id, save_value FROM saves')).toEqual([{ user_id: bobId, save_value: 'b' }]);
    expect((await h.call('GET', '/api/saves', { cookie: b })).json.saves[KEY].value).toBe('b');
  });

  it('DELETE /api/me is 401 when signed out', async () => {
    h = await startApp();
    expect((await h.call('DELETE', '/api/me')).status).toBe(401);
  });
});

describe('saves', () => {
  it('401 when signed out', async () => {
    h = await startApp();
    expect((await h.call('GET', '/api/saves')).status).toBe(401);
    expect((await h.call('PUT', '/api/saves', { body: { saves: {} } })).status).toBe(401);
  });

  it('starts empty, stores, and returns the complete current set', async () => {
    h = await startApp();
    const cookie = await h.login();
    expect((await h.call('GET', '/api/saves', { cookie })).json).toEqual({ saves: {} });
    const r1 = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.a': entry('A', 10), 'hydro.b': entry('B', 20) } } });
    expect(r1.status).toBe(200);
    expect(r1.json).toEqual({ saves: { 'hydro.a': entry('A', 10), 'hydro.b': entry('B', 20) } });
    const r2 = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.c': entry('C', 30) } } });
    expect(Object.keys(r2.json.saves).sort()).toEqual(['hydro.a', 'hydro.b', 'hydro.c']);
    expect((await h.call('GET', '/api/saves', { cookie })).json).toEqual(r2.json);
  });

  it('an empty PUT just returns the current saves', async () => {
    h = await startApp();
    const cookie = await h.login();
    await h.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry('v', 1) } } });
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: {} } })).json).toEqual({ saves: { [KEY]: entry('v', 1) } });
  });

  it('last write wins: only a strictly newer updatedAt replaces the stored value', async () => {
    h = await startApp();
    const cookie = await h.login();
    const put = (v: string, t: number) => h.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry(v, t) } } });
    expect((await put('v100', 100)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put('older', 99)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put('same', 100)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put('newer', 101)).json.saves[KEY]).toEqual(entry('newer', 101));
    expect((await h.call('GET', '/api/saves', { cookie })).json.saves[KEY]).toEqual(entry('newer', 101));
  });

  it('mixes accepted and ignored keys in one request and reports the truth', async () => {
    h = await startApp();
    const cookie = await h.login();
    await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.a': entry('a1', 50), 'hydro.b': entry('b1', 50) } } });
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.a': entry('a0', 10), 'hydro.b': entry('b2', 60), 'hydro.c': entry('c', 1) } } });
    expect(r.json.saves).toEqual({ 'hydro.a': entry('a1', 50), 'hydro.b': entry('b2', 60), 'hydro.c': entry('c', 1) });
  });

  it('tombstones: null values are stored, win by timestamp, and can be overwritten by newer data', async () => {
    h = await startApp();
    const cookie = await h.login();
    const put = (v: string | null, t: number) => h.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry(v, t) } } });
    await put('data', 10);
    expect((await put(null, 20)).json.saves[KEY]).toEqual({ value: null, updatedAt: 20 });
    expect((await put('stale', 15)).json.saves[KEY]).toEqual({ value: null, updatedAt: 20 });
    expect((await h.call('GET', '/api/saves', { cookie })).json.saves[KEY]).toEqual({ value: null, updatedAt: 20 });
    expect((await put('reborn', 30)).json.saves[KEY]).toEqual(entry('reborn', 30));
    // a tombstone for a brand new key is kept too
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.gone': entry(null, 5) } } })).json.saves['hydro.gone']).toEqual({ value: null, updatedAt: 5 });
  });

  it('keeps saves separate per user', async () => {
    h = await startApp();
    const a = await h.login('alice');
    const b = await h.login('bob');
    await h.call('PUT', '/api/saves', { cookie: a, body: { saves: { [KEY]: entry('alice-data', 5) } } });
    expect((await h.call('GET', '/api/saves', { cookie: b })).json).toEqual({ saves: {} });
    await h.call('PUT', '/api/saves', { cookie: b, body: { saves: { [KEY]: entry('bob-data', 1) } } });
    expect((await h.call('GET', '/api/saves', { cookie: a })).json.saves[KEY].value).toBe('alice-data');
  });

  it('round-trips unicode, emoji, quotes and the maximum value size', async () => {
    h = await startApp();
    const cookie = await h.login();
    const odd = 'Zażółć 🌊⚡ "quoted" \\ back\nline \u0000 nul';
    const big = 'x'.repeat(200_000);
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.odd': entry(odd, 1), 'hydro.big': entry(big, 1) } } });
    expect(r.status).toBe(200);
    expect(r.json.saves['hydro.odd'].value).toBe(odd);
    expect(r.json.saves['hydro.big'].value).toBe(big);
  });

  it('accepts keys at the edge of the pattern', async () => {
    h = await startApp();
    const cookie = await h.login();
    const keys = ['hydro.a', 'hydro.' + 'k'.repeat(64), 'hydro.A-b_c.9'];
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: Object.fromEntries(keys.map((k) => [k, entry('v', 1)])) } });
    expect(r.status).toBe(200);
    expect(Object.keys(r.json.saves).sort()).toEqual([...keys].sort());
  });

  it('accepts updatedAt 0 and up to one day ahead of the server clock', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.zero': entry('z', 0), 'hydro.edge': entry('e', T0 + 86_400_000) } } });
    expect(r.status).toBe(200);
  });

  describe('validation (400, nothing applied)', () => {
    const cases: Array<[string, unknown, RegExp]> = [
      ['body is an array', [], /JSON object/],
      ['saves missing', {}, /"saves" must be an object/],
      ['saves is null', { saves: null }, /"saves" must be an object/],
      ['saves is an array', { saves: [] }, /"saves" must be an object/],
      ['saves is a string', { saves: 'x' }, /"saves" must be an object/],
      ['key without prefix', { saves: { progress: entry('v', 1) } }, /Invalid key "progress"/],
      ['wrong prefix', { saves: { 'hydroX.a': entry('v', 1) } }, /Invalid key/],
      ['empty suffix', { saves: { 'hydro.': entry('v', 1) } }, /Invalid key/],
      ['key too long', { saves: { ['hydro.' + 'k'.repeat(65)]: entry('v', 1) } }, /Invalid key "hydro\.k+\.\.\."/],
      ['key with slash', { saves: { 'hydro.a/b': entry('v', 1) } }, /Invalid key/],
      ['key with space', { saves: { 'hydro.a b': entry('v', 1) } }, /Invalid key/],
      ['key with newline at the end', { saves: { 'hydro.a\n': entry('v', 1) } }, /Invalid key/],
      ['key with unicode', { saves: { 'hydro.é': entry('v', 1) } }, /Invalid key/],
      ['entry is null', { saves: { 'hydro.a': null } }, /must be an object/],
      ['entry is a string', { saves: { 'hydro.a': 'x' } }, /must be an object/],
      ['entry is an array', { saves: { 'hydro.a': [] } }, /must be an object/],
      ['value missing', { saves: { 'hydro.a': { updatedAt: 1 } } }, /string or null/],
      ['value is a number', { saves: { 'hydro.a': entry(5 as never, 1) } }, /string or null/],
      ['value too long', { saves: { 'hydro.a': entry('x'.repeat(200_001), 1) } }, /too long/],
      ['value has a lone surrogate', { saves: { 'hydro.a': entry('\ud800', 1) } }, /valid Unicode/],
      ['updatedAt missing', { saves: { 'hydro.a': { value: 'v' } } }, /updatedAt/],
      ['updatedAt string', { saves: { 'hydro.a': { value: 'v', updatedAt: '5' } } }, /updatedAt/],
      ['updatedAt fractional', { saves: { 'hydro.a': entry('v', 1.5) } }, /updatedAt/],
      ['updatedAt negative', { saves: { 'hydro.a': entry('v', -1) } }, /updatedAt/],
      ['updatedAt in the far future', { saves: { 'hydro.a': entry('v', T0 + 86_400_001) } }, /in the future/],
      ['updatedAt huge', { saves: { 'hydro.a': entry('v', 1e300) } }, /in the future/],
    ];
    it.each(cases)('%s', async (_name, body, msg) => {
      h = await startApp();
      const cookie = await h.login();
      const bad = await h.call('PUT', '/api/saves', { cookie, body });
      expect(bad.status).toBe(400);
      expect(bad.json.error).toMatch(msg);
      expect(await h.db.all('SELECT 1 FROM saves')).toHaveLength(0);
    });

    it('a single bad entry rejects the whole request, even after good ones', async () => {
      h = await startApp();
      const cookie = await h.login();
      const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.ok': entry('v', 1), 'bad key': entry('v', 1) } } });
      expect(r.status).toBe(400);
      expect(await h.db.all('SELECT 1 FROM saves')).toHaveLength(0);
    });

    it('non-finite numbers cannot even be expressed in JSON (rejected as bad JSON)', async () => {
      h = await startApp();
      const cookie = await h.login();
      const r = await h.call('PUT', '/api/saves', { cookie, rawBody: '{"saves":{"hydro.a":{"value":"v","updatedAt":NaN}}}' });
      expect(r.status).toBe(400);
      expect(r.json.error).toMatch(/valid JSON/);
    });

    it('allows 100 keys per request but not 101', async () => {
      h = await startApp();
      const cookie = await h.login();
      const mk = (n: number, p = 'k') => ({ saves: Object.fromEntries(Array.from({ length: n }, (_, i) => [`hydro.${p}${i}`, entry('v', 1)])) });
      expect((await h.call('PUT', '/api/saves', { cookie, body: mk(100) })).status).toBe(200);
      const r = await h.call('PUT', '/api/saves', { cookie, body: mk(101, 'z') });
      expect(r.status).toBe(400);
      expect(r.json.error).toMatch(/max 100/);
    });

    it('caps a user at 300 keys, still allowing updates to existing keys', async () => {
      h = await startApp();
      const cookie = await h.login();
      const mk = (from: number, n: number, t = 1) => ({ saves: Object.fromEntries(Array.from({ length: n }, (_, i) => [`hydro.k${from + i}`, entry('v', t)])) });
      for (const from of [0, 100, 200]) expect((await h.call('PUT', '/api/saves', { cookie, body: mk(from, 100) })).status).toBe(200);
      const over = await h.call('PUT', '/api/saves', { cookie, body: mk(300, 1) });
      expect(over.status).toBe(400);
      expect(over.json.error).toMatch(/max 300/);
      // a mixed request that would exceed the cap applies nothing
      const mixed = await h.call('PUT', '/api/saves', { cookie, body: { saves: { ...mk(0, 1, 99).saves, ...mk(300, 1).saves } } });
      expect(mixed.status).toBe(400);
      expect(await h.db.all('SELECT 1 FROM saves WHERE updated_at = 99')).toHaveLength(0);
      // existing keys can still be updated at the cap
      const upd = await h.call('PUT', '/api/saves', { cookie, body: mk(0, 100, 7) });
      expect(upd.status).toBe(200);
      expect(Object.keys(upd.json.saves)).toHaveLength(300);
      // another user has their own budget
      const b = await h.login('bob');
      expect((await h.call('PUT', '/api/saves', { cookie: b, body: mk(0, 1) })).status).toBe(200);
    });
  });

  it('rolls the whole request back if the database fails part-way', async () => {
    let upserts = 0;
    h = await startApp({
      wrapDb: (db): Db => ({
        ...db,
        transaction: (fn) => db.transaction((tx) => fn({
          all: (s, p) => tx.all(s, p),
          run: (s, p) => (s.startsWith('INSERT INTO saves') && ++upserts === 2 ? Promise.reject(new Error('boom: INSERT INTO saves secret-sql')) : tx.run(s, p)),
        })),
      }),
    });
    const cookie = await h.login();
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.a': entry('a', 1), 'hydro.b': entry('b', 1) } } });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: 'Internal server error' });
    expect(r.text).not.toMatch(/boom|INSERT|secret/);
    expect(await h.db.all('SELECT 1 FROM saves')).toHaveLength(0);
    expect(h.logs.join('\n')).not.toMatch(/boom|INSERT|secret/);
    expect(h.logs).toHaveLength(1);
  });

  describe('concurrency', () => {
    it('parallel PUTs to one key converge on the highest updatedAt regardless of arrival order', async () => {
      h = await startApp();
      const cookie = await h.login();
      const stamps = [5, 42, 17, 99, 3, 98, 60, 99 - 50, 1, 77];
      const rs = await Promise.all(stamps.map((t) => h.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry(`v${t}`, t) } } })));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect((await h.call('GET', '/api/saves', { cookie })).json.saves[KEY]).toEqual(entry('v99', 99));
    });

    it('parallel PUTs cannot push a user over the key cap', async () => {
      h = await startApp();
      const cookie = await h.login();
      const mk = (p: string) => ({ saves: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`hydro.${p}${i}`, entry('v', 1)])) });
      const rs = await Promise.all('abcde'.split('').map((p) => h.call('PUT', '/api/saves', { cookie, body: mk(p) })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(3);
      expect(rs.filter((r) => r.status === 400)).toHaveLength(2);
      expect(await h.db.all('SELECT 1 FROM saves')).toHaveLength(300);
    });

    it('parallel PUTs from different users do not interfere', async () => {
      h = await startApp();
      const a = await h.login('alice');
      const b = await h.login('bob');
      await Promise.all([
        ...Array.from({ length: 5 }, (_, i) => h.call('PUT', '/api/saves', { cookie: a, body: { saves: { [`hydro.a${i}`]: entry('a', i + 1) } } })),
        ...Array.from({ length: 5 }, (_, i) => h.call('PUT', '/api/saves', { cookie: b, body: { saves: { [`hydro.b${i}`]: entry('b', i + 1) } } })),
      ]);
      expect(Object.keys((await h.call('GET', '/api/saves', { cookie: a })).json.saves).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4'].map((k) => `hydro.${k}`));
      expect(Object.keys((await h.call('GET', '/api/saves', { cookie: b })).json.saves)).toHaveLength(5);
    });
  });
});

describe('CSRF and request shape', () => {
  it.each([
    ['POST', '/api/auth/google', { credential: 'alice' }],
    ['POST', '/api/auth/logout', undefined],
    ['DELETE', '/api/me', undefined],
    ['PUT', '/api/saves', { saves: {} }],
  ] as const)('%s %s needs X-Requested-With: hydro', async (method, path, body) => {
    h = await startApp();
    const cookie = await h.login();
    const missing = await h.call(method, path, { cookie, body, headers: { 'X-Requested-With': undefined } });
    expect(missing.status).toBe(403);
    expect(missing.json.error).toMatch(/X-Requested-With/);
    const wrong = await h.call(method, path, { cookie, body, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    expect(wrong.status).toBe(403);
    // and the session survived the forged attempts
    expect((await h.call('GET', '/api/me', { cookie })).status).toBe(200);
  });

  it('refuses a mutating request from another origin, even with the header', async () => {
    h = await startApp();
    const cookie = await h.login();
    for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:1', h.url.replace('http', 'https')]) {
      const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry('x', 1) } }, headers: { Origin: origin } });
      expect(r.status, origin).toBe(403);
      expect(r.json.error).toMatch(/Cross-origin/);
    }
    const del = await h.call('DELETE', '/api/me', { cookie, headers: { Origin: 'https://evil.example' } });
    expect(del.status).toBe(403);
    expect(await h.db.all('SELECT 1 FROM users')).toHaveLength(1);
  });

  it('accepts the request\'s own origin and no Origin at all', async () => {
    h = await startApp();
    const cookie = await h.login();
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: {} }, headers: { Origin: h.url } })).status).toBe(200);
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: {} } })).status).toBe(200);
  });

  it('accepts origins listed in ALLOWED_ORIGINS (normalised) and nothing near them', async () => {
    h = await startApp({ env: { ALLOWED_ORIGINS: 'https://hydro.example.com/, https://other.example:8443' } });
    const cookie = await h.login();
    const put = (origin: string) => h.call('PUT', '/api/saves', { cookie, body: { saves: {} }, headers: { Origin: origin } });
    expect((await put('https://hydro.example.com')).status).toBe(200);
    expect((await put('https://other.example:8443')).status).toBe(200);
    expect((await put('https://hydro.example.com.evil.net')).status).toBe(403);
    expect((await put('http://hydro.example.com')).status).toBe(403);
  });

  it('with TRUST_PROXY the public origin comes from X-Forwarded-Proto/Host', async () => {
    h = await startApp({ env: { TRUST_PROXY: '1' } });
    const cookie = await h.login();
    const hdr = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'hydro.example.com' };
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: {} }, headers: { ...hdr, Origin: 'https://hydro.example.com' } })).status).toBe(200);
    expect((await h.call('PUT', '/api/saves', { cookie, body: { saves: {} }, headers: { ...hdr, Origin: 'http://hydro.example.com' } })).status).toBe(403);
  });

  it('without TRUST_PROXY forwarded headers are ignored', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('PUT', '/api/saves', { cookie, body: { saves: {} }, headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'hydro.example.com', Origin: 'https://hydro.example.com' } });
    expect(r.status).toBe(403);
  });

  it('415 unless the body is declared application/json', async () => {
    h = await startApp();
    const cookie = await h.login();
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const r = await h.call('PUT', '/api/saves', { cookie, rawBody: '{"saves":{}}', headers: { 'Content-Type': ct } });
      expect(r.status, ct).toBe(415);
    }
    expect((await h.call('POST', '/api/auth/google', { rawBody: '{"credential":"alice"}', headers: { 'Content-Type': 'text/plain' } })).status).toBe(415);
    expect((await h.call('PUT', '/api/saves', { cookie, rawBody: '{"saves":{}}', headers: { 'Content-Type': 'application/json; charset=utf-8' } })).status).toBe(200);
  });

  it('400 for malformed JSON, without echoing the input', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('PUT', '/api/saves', { cookie, rawBody: '{"saves": SECRETSTUFF' });
    expect(r.status).toBe(400);
    expect(r.json).toEqual({ error: 'Request body is not valid JSON' });
    expect(r.text).not.toContain('SECRETSTUFF');
  });

  it('400 for a top-level JSON string (strict parsing)', async () => {
    h = await startApp();
    const cookie = await h.login();
    expect((await h.call('PUT', '/api/saves', { cookie, rawBody: '"hello"' })).status).toBe(400);
  });

  it('400 for an unsupported content-encoding', async () => {
    h = await startApp();
    const cookie = await h.login();
    const r = await h.call('PUT', '/api/saves', { cookie, rawBody: '{}', headers: { 'Content-Encoding': 'x-bogus' } });
    expect(r.status).toBe(415);
    expect(r.json).toEqual({ error: 'Bad request' });
  });

  it('413 when the saves body exceeds 2 MB, but 2 MB-ish valid bodies are fine', async () => {
    h = await startApp();
    const cookie = await h.login();
    const huge = await h.call('PUT', '/api/saves', { cookie, rawBody: JSON.stringify({ saves: {}, pad: 'x'.repeat(2 * 1024 * 1024 + 10) }) });
    expect(huge.status).toBe(413);
    expect(huge.json).toEqual({ error: 'Request body too large' });
    const ok = await h.call('PUT', '/api/saves', { cookie, body: { saves: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`hydro.big${i}`, entry('é'.repeat(100_000), 1)])) } });
    expect(ok.status).toBe(200);
  });

  it('413 for an oversized sign-in body', async () => {
    h = await startApp();
    const r = await h.call('POST', '/api/auth/google', { rawBody: JSON.stringify({ credential: 'x'.repeat(40_000) }) });
    expect(r.status).toBe(413);
  });

  it('unknown /api paths are JSON 404s for every method', async () => {
    h = await startApp();
    for (const [m, p] of [['GET', '/api/nope'], ['GET', '/api'], ['GET', '/api/'], ['POST', '/api/saves/extra'], ['DELETE', '/api/auth/google'], ['GET', '/api/auth/google']] as const) {
      const r = await h.call(m, p);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.json).toEqual({ error: 'Not found' });
    }
  });

  it('never approves a CORS preflight', async () => {
    h = await startApp();
    const r = await h.call('OPTIONS', '/api/saves');
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.status).toBe(404); // no preflight is ever approved, so cross-site pages cannot send the custom header
  });
});

describe('rate limiting', () => {
  it('limits the auth endpoints to 20/min per IP, with Retry-After, and resets with the clock', async () => {
    h = await startApp();
    for (let i = 0; i < 20; i++) expect((await h.call('POST', '/api/auth/google', { body: {} })).status).toBe(400);
    h.clock.t += 15_000;
    const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('45');
    expect(r.json.error).toMatch(/Too many/);
    expect(h.verify.calls).toEqual([]);
    expect((await h.call('POST', '/api/auth/logout')).status).toBe(429); // shared bucket
    expect((await h.call('GET', '/api/config')).status).toBe(200); // other endpoints unaffected
    h.clock.t += 45_000;
    expect((await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } })).status).toBe(200);
  });

  it('counts per client IP using X-Forwarded-For when TRUST_PROXY is set', async () => {
    h = await startApp({ env: { TRUST_PROXY: 'true' } });
    for (let i = 0; i < 21; i++) await h.call('POST', '/api/auth/google', { body: {}, headers: { 'X-Forwarded-For': '10.0.0.1' } });
    expect((await h.call('POST', '/api/auth/google', { body: {}, headers: { 'X-Forwarded-For': '10.0.0.1' } })).status).toBe(429);
    expect((await h.call('POST', '/api/auth/google', { body: {}, headers: { 'X-Forwarded-For': '10.0.0.2' } })).status).toBe(400);
  });

  it('limits saves to 120/min per user, independently per user', async () => {
    h = await startApp();
    const a = await h.login('alice');
    const b = await h.login('bob');
    for (let i = 0; i < 120; i++) expect((await h.call('GET', '/api/saves', { cookie: a })).status).toBe(200);
    const r = await h.call('PUT', '/api/saves', { cookie: a, body: { saves: {} } });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('60');
    expect((await h.call('GET', '/api/saves', { cookie: b })).status).toBe(200);
    expect((await h.call('GET', '/api/me', { cookie: a })).status).toBe(200);
    h.clock.t += 60_000;
    expect((await h.call('GET', '/api/saves', { cookie: a })).status).toBe(200);
  });

  it('does not rate limit (or leak data to) signed-out saves requests beyond 401', async () => {
    h = await startApp();
    for (let i = 0; i < 130; i++) expect((await h.call('GET', '/api/saves')).status).toBe(401);
  });
});

describe('unexpected errors', () => {
  it('returns a generic 500 and logs only the error class', async () => {
    h = await startApp({
      wrapDb: (db) => ({ ...db, all: async () => { throw Object.assign(new Error('SELECT * FROM users WHERE email = alice@school.org'), { code: 'ER_BAD' }); } }),
    });
    const r = await h.call('GET', '/api/me', { cookie: 'hydro_session=' + 'a'.repeat(43) });
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: 'Internal server error' });
    expect(r.text).not.toMatch(/SELECT|alice|stack/i);
    expect(h.logs).toEqual(['Unhandled error: Error ER_BAD']);
  });

  it('logs a bare class name when the error has no code, using console.error by default', async () => {
    const seen: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => { seen.push(a); };
    try {
      h = await startApp({
        deps: { log: undefined },
        wrapDb: (db) => ({ ...db, run: async () => { throw new Error('x'); } }),
      });
      const r = await h.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
      expect(r.status).toBe(500);
    } finally {
      console.error = orig;
    }
    expect(seen).toEqual([['Unhandled error: Error']]);
  });

  it('handles errors that are not Error objects', async () => {
    h = await startApp({ wrapDb: (db) => ({ ...db, all: () => Promise.reject({}) }) });
    const r = await h.call('GET', '/api/me', { cookie: 'hydro_session=' + 'a'.repeat(43) });
    expect(r.status).toBe(500);
    expect(h.logs).toEqual(['Unhandled error: Error']);
  });
});

describe('security headers', () => {
  it('are set on API, static, 404 and error responses; x-powered-by is off', async () => {
    const dir = makeStaticDir();
    h = await startApp({ env: { STATIC_DIR: dir } });
    for (const p of ['/api/config', '/api/me', '/api/nope', '/', '/play/', '/assets/index-abc123.js', '/missing']) {
      const r = await h.call('GET', p);
      expect(r.headers.get('x-content-type-options'), p).toBe('nosniff');
      expect(r.headers.get('referrer-policy'), p).toBe('strict-origin-when-cross-origin');
      expect(r.headers.get('content-security-policy'), p).toBe(CSP);
      expect(r.headers.get('x-powered-by'), p).toBeNull();
    }
  });

  it('CSP allows exactly what Google Identity Services needs', () => {
    const d = Object.fromEntries(CSP.split('; ').map((s) => [s.split(' ')[0], s.split(' ').slice(1)]));
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['script-src']).toEqual(["'self'", 'https://accounts.google.com/gsi/client']);
    expect(d['frame-src']).toEqual(['https://accounts.google.com/gsi/']);
    expect(d['connect-src']).toEqual(["'self'", 'https://accounts.google.com/gsi/']);
    expect(d['style-src']).toEqual(["'self'", "'unsafe-inline'", 'https://accounts.google.com/gsi/style']);
    expect(d['img-src']).toEqual(["'self'", 'data:', 'https://*.googleusercontent.com']);
    expect(d['font-src']).toEqual(["'self'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'self'"]);
    expect(d['frame-ancestors']).toEqual(["'self'"]);
    expect(CSP).not.toMatch(/unsafe-eval|\*(?!\.googleusercontent)/);
  });

  it('never puts the session token, credential or email in logs', async () => {
    h = await startApp({ wrapDb: (db) => ({ ...db, all: async () => { throw new Error('db down'); } }) });
    await h.call('GET', '/api/me', { cookie: 'hydro_session=' + 'T'.repeat(43) });
    expect(h.logs.join()).not.toMatch(/TTTT|alice/);
  });
});

describe('static hosting', () => {
  it('serves files with the right cache headers', async () => {
    const dir = makeStaticDir();
    h = await startApp({ env: { STATIC_DIR: dir } });
    const home = await h.call('GET', '/');
    expect(home.status).toBe(200);
    expect(home.text).toContain('<title>home</title>');
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(home.headers.get('content-type')).toMatch(/text\/html/);

    const asset = await h.call('GET', '/assets/index-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    for (const p of ['/sw.js', '/manifest.webmanifest', '/play/index.html']) {
      expect((await h.call('GET', p)).headers.get('cache-control'), p).toBe('no-cache');
    }
    const icon = await h.call('GET', '/icon.svg');
    expect(icon.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('serves directory indexes and redirects /play to /play/', async () => {
    const dir = makeStaticDir();
    h = await startApp({ env: { STATIC_DIR: dir } });
    const idx = await h.call('GET', '/play/');
    expect(idx.status).toBe(200);
    expect(idx.text).toContain('<title>play</title>');
    const redir = await h.call('GET', '/play');
    expect(redir.status).toBe(301);
    expect(redir.headers.get('location')).toBe('/play/');
  });

  it('serves 404.html with status 404 for unknown non-API paths, and never dotfiles', async () => {
    const dir = makeStaticDir();
    h = await startApp({ env: { STATIC_DIR: dir } });
    for (const p of ['/nope', '/play/missing', '/.secret', '/assets/', '/../package.json', '/%2e%2e/package.json']) {
      const r = await h.call('GET', p);
      expect(r.status, p).toBe(404);
      expect(r.text, p).toContain('<title>lost</title>');
      expect(r.headers.get('cache-control')).toBe('no-cache');
    }
    const post = await h.call('POST', '/nope');
    expect(post.status).toBe(404);
  });

  it('falls back to plain text 404 when the static dir has no 404.html', async () => {
    const dir = makeStaticDir(false);
    h = await startApp({ env: { STATIC_DIR: dir } });
    const r = await h.call('GET', '/nope');
    expect(r.status).toBe(404);
    expect(r.text).toBe('Not found');
    expect(r.headers.get('content-type')).toMatch(/text\/plain/);
  });

  it('just serves the API when STATIC_DIR does not exist', async () => {
    h = await startApp();
    const r = await h.call('GET', '/');
    expect(r.status).toBe(404);
    expect(r.text).toBe('Not found');
    expect((await h.call('GET', '/api/config')).status).toBe(200);
  });

  it('API routes win over static files of the same name', async () => {
    const dir = makeStaticDir();
    h = await startApp({ env: { STATIC_DIR: dir } });
    expect((await h.call('GET', '/api/config')).json.auth).toBe(true);
  });
});
