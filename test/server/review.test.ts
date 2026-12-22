// @vitest-environment node
import { request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isLocalRequest } from '../../server/admin.js';
import { loadConfig } from '../../server/config.js';
import { openSqlite } from '../../server/db.js';
import { RateLimiter } from '../../server/ratelimit.js';
import { migrate } from '../../server/schema.js';
import { startServer, type Running } from '../../server/start.js';
import { goodSpec, startApp, testConfig, type Harness } from './helpers.js';

let h: Harness | undefined;
const running: Running[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const r of running.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fakeReq = (remote: string, headers: Record<string, string>) => ({ socket: { remoteAddress: remote }, headers }) as never;

describe('dev admin bypass hardening', () => {
  it('requires a loopback Host header (DNS rebinding) and no proxy headers', () => {
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'localhost:3000' }))).toBe(true);
    expect(isLocalRequest(fakeReq('::1', { host: '[::1]:3000' }))).toBe(true);
    expect(isLocalRequest(fakeReq('::ffff:127.0.0.1', { host: '127.0.0.1' }))).toBe(true);
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'LOCALHOST:80' }))).toBe(true);
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'evil.example:3000' }))).toBe(false);
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'localhost.evil.example' }))).toBe(false);
    expect(isLocalRequest(fakeReq('127.0.0.1', {}))).toBe(false);
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'localhost', 'x-real-ip': '1.2.3.4' }))).toBe(false);
    expect(isLocalRequest(fakeReq('127.0.0.1', { host: 'localhost', forwarded: 'for=1.2.3.4' }))).toBe(false);
    expect(isLocalRequest(fakeReq('10.0.0.5', { host: 'localhost' }))).toBe(false);
  });

  it('a rebound page (loopback socket, foreign Host) gets no admin access over real HTTP', async () => {
    h = await startApp({ env: { ADMIN_DEV: '1' } });
    const get = (host: string, path: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(h!.url + path, { headers: { Host: host } }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        });
        req.on('error', reject).end();
      });
    expect((await get('localhost:3000', '/api/admin/stats')).status).toBe(200);
    expect((await get('evil.example:3000', '/api/admin/stats')).status).toBe(401);
    expect(JSON.parse((await get('evil.example', '/api/config')).body).adminDev).toBeUndefined();
  });

  it('is off behind a trust proxy or whenever ADMIN_EMAILS has any text', () => {
    expect(testConfig({ ADMIN_DEV: '1', TRUST_PROXY: '1' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '1', TRUST_PROXY: 'loopback' }).adminDev).toBe(false);
    expect(testConfig({ ADMIN_DEV: '1', TRUST_PROXY: 'false' }).adminDev).toBe(true);
    expect(testConfig({ ADMIN_DEV: '1', ADMIN_EMAILS: 'not-an-email' }).adminDev).toBe(false);
  });
});

describe('ALLOWED_ORIGINS', () => {
  it('refuses opaque and non-http origins', () => {
    for (const bad of ['null', 'data:text/html,hi', 'file:///tmp/x', 'ftp://example.com']) {
      expect(() => loadConfig({ ALLOWED_ORIGINS: bad })).toThrow(/ALLOWED_ORIGINS/);
    }
    expect(loadConfig({ ALLOWED_ORIGINS: 'https://a.example, http://b.example:8080/path' }).allowedOrigins).toEqual(['https://a.example', 'http://b.example:8080']);
  });
});

describe('RateLimiter sweeping', () => {
  it('scans the map at most once a second', () => {
    let t = 0;
    const rl = new RateLimiter(1, 100, () => t);
    for (let i = 0; i < 5001; i++) rl.hit(`k${i}`);
    t = 200; // all expired
    rl.hit('a'); // sweeps
    expect(rl.size).toBe(1);
    for (let i = 0; i < 5001; i++) rl.hit(`m${i}`);
    t = 400; // expired again, but swept only 200 ms ago
    rl.hit('b');
    expect(rl.size).toBe(5003);
    t = 1300;
    rl.hit('c');
    expect(rl.size).toBe(1);
  });
});

describe('sign-in truncation', () => {
  it('never splits a surrogate pair when clipping long names', async () => {
    const name = `${'x'.repeat(254)}\u{1F600}tail`;
    h = await startApp({ identities: { long: { sub: 's-long', email: 'long@school.org', email_verified: true, name } } });
    await h.login('long');
    const [u] = await h.db.all<{ name: string }>('SELECT name FROM users');
    expect(u!.name).toBe('x'.repeat(254));
    expect((u!.name as string & { isWellFormed(): boolean }).isWellFormed()).toBe(true);
  });
  it('clips at the limit when the boundary is not a surrogate', async () => {
    h = await startApp({ identities: { long: { sub: 's-long', email: 'long@school.org', email_verified: true, name: 'y'.repeat(300) } } });
    await h.login('long');
    expect((await h.db.all<{ name: string }>('SELECT name FROM users'))[0]!.name).toHaveLength(255);
  });
});

describe('bidi override characters', () => {
  it('are refused in titles, stories, reviews and reasons, while ZWJ emoji still pass', async () => {
    h = await startApp();
    const c = await h.login('alice');
    const bad = await h.call('POST', '/api/levels', { cookie: c, body: { spec: goodSpec({ title: 'abc‮def' }) } });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/control characters/);
    expect((await h.call('POST', '/api/levels', { cookie: c, body: { spec: goodSpec({ story: 'x⁦y' }) } })).status).toBe(400);
    const ok = await h.call('POST', '/api/levels', { cookie: c, body: { spec: goodSpec({ title: 'Family \u{1F468}‍\u{1F469}' }) } });
    expect(ok.status).toBe(201);
  });
});

describe('migrate under a startup race', () => {
  it('does not fail when another instance already recorded the version', async () => {
    const db = openSqlite(':memory:');
    await migrate(db);
    const racing = { ...db, all: (sql: string, p?: never) => (sql.includes('MAX(version)') ? Promise.resolve([{ v: null }]) : db.all(sql, p)) } as typeof db;
    await expect(migrate(racing)).resolves.toBeGreaterThan(0);
    await db.close();
  });
});

describe('graceful shutdown', () => {
  const boot = async (graceMs: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'hydro-shutdown-'));
    dirs.push(dir);
    const s = await startServer({ PORT: '0', SQLITE_PATH: join(dir, 'h.sqlite'), STATIC_DIR: join(dir, 'none') }, () => {}, graceMs);
    running.push(s);
    return s;
  };

  it('close() is idempotent and drops idle keep-alive connections without waiting for the grace period', async () => {
    const s = await boot(60_000);
    const sock = connect(s.port, '127.0.0.1');
    await new Promise<void>((r) => sock.once('connect', () => r()));
    sock.write('GET /api/config HTTP/1.1\r\nHost: localhost\r\n\r\n');
    await new Promise((r) => sock.once('data', r));
    const closed = new Promise<void>((r) => sock.once('close', () => r()));
    const t0 = Date.now();
    const [a, b] = [s.close(), s.close()];
    expect(a).toBe(b);
    await a;
    await closed;
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('forces connections that are still busy after the grace period', async () => {
    const s = await boot(100);
    const sock = connect(s.port, '127.0.0.1');
    sock.on('error', () => {});
    await new Promise<void>((r) => sock.once('connect', () => r()));
    // Promises a 100-byte body and sends 5: the request is in flight until the server gives up on it.
    sock.write('POST /api/auth/google HTTP/1.1\r\nHost: localhost\r\nX-Requested-With: hydro\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"cre');
    await new Promise((r) => setTimeout(r, 50));
    const closed = new Promise<void>((r) => sock.once('close', () => r()));
    await s.close();
    await closed;
  });
});
