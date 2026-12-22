import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppDeps } from '../../server/app.js';
import type { GoogleIdentity, VerifyGoogle } from '../../server/auth.js';
import { loadConfig, type Config, type Env } from '../../server/config.js';
import { openSqlite, type Db } from '../../server/db.js';
import { migrate } from '../../server/schema.js';
import type { CustomSpec } from '../../src/custom';
import { part, wire } from '../helpers';

export const T0 = 1_700_000_000_000;

export function testConfig(env: Env = {}): Config {
  return loadConfig({ GOOGLE_CLIENT_ID: 'client-123.apps.googleusercontent.com', STATIC_DIR: '/nonexistent-static-dir', ADMIN_DEV: '0', ...env });
}

export const alice: GoogleIdentity = { sub: 'sub-alice', email: 'alice@school.org', email_verified: true, name: 'Alice A', picture: 'https://lh3.googleusercontent.com/a/alice' };
export const bob: GoogleIdentity = { sub: 'sub-bob', email: 'bob@other.com', email_verified: true, name: 'Bob B' };

/** Credentials are looked up by name in `identities`; unknown ones are rejected like a bad Google token. */
export function fakeVerifier(identities: Record<string, GoogleIdentity>): VerifyGoogle & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (credential: string) => {
    calls.push(credential);
    const id = identities[credential];
    if (!id) throw new Error('Wrong recipient / bad signature');
    return id;
  };
  return Object.assign(fn, { calls });
}

export interface Harness {
  db: Db;
  url: string;
  config: Config;
  clock: { t: number };
  logs: string[];
  verify: ReturnType<typeof fakeVerifier>;
  close(): Promise<void>;
  /** fetch with the CSRF header and JSON content type pre-filled for mutating methods. */
  call(method: string, path: string, opts?: CallOpts): Promise<Resp>;
  login(credential?: string): Promise<string>;
}
export interface CallOpts {
  body?: unknown;
  rawBody?: string;
  cookie?: string;
  headers?: Record<string, string | undefined>;
}
export interface Resp {
  status: number;
  headers: Headers;
  json: any;
  text: string;
  cookies: string[];
}

export async function startApp(
  o: { env?: Env; db?: Db; wrapDb?: (db: Db) => Db; deps?: Partial<AppDeps>; identities?: Record<string, GoogleIdentity> } = {},
): Promise<Harness> {
  const baseDb = o.db ?? openSqlite(':memory:');
  await migrate(baseDb);
  const db = o.wrapDb ? o.wrapDb(baseDb) : baseDb;
  const config = testConfig(o.env);
  const clock = { t: T0 };
  const logs: string[] = [];
  const verify = fakeVerifier(o.identities ?? { alice, bob });
  const app = createApp({ db, config, verifyGoogle: verify, now: () => clock.t, log: (m) => logs.push(m), ...o.deps });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call: Harness['call'] = async (method, path, opts = {}) => {
    const headers: Record<string, string> = {};
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-Requested-With'] = 'hydro';
      if (opts.body !== undefined || opts.rawBody !== undefined) headers['Content-Type'] = 'application/json';
    }
    if (opts.cookie) headers.Cookie = opts.cookie;
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      if (v === undefined) delete headers[Object.keys(headers).find((h) => h.toLowerCase() === k.toLowerCase()) ?? k];
      else headers[k] = v;
    }
    const res = await fetch(url + path, {
      method,
      headers,
      body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      redirect: 'manual',
    });
    const text = await res.text();
    let json: any;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, headers: res.headers, json, text, cookies: res.headers.getSetCookie() };
  };

  return {
    db, url, config, clock, logs, verify, call,
    async login(credential = 'alice') {
      const r = await call('POST', '/api/auth/google', { body: { credential } });
      if (r.status !== 200) throw new Error(`login failed: ${r.status} ${r.text}`);
      return r.cookies[0]!.split(';')[0]!;
    },
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      await baseDb.close();
    },
  };
}

/** A built-site lookalike for static-serving tests. */
export function makeStaticDir(withNotFound = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'hydro-static-'));
  const put = (p: string, c: string) => {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  };
  put('index.html', '<!doctype html><title>home</title>');
  put('play/index.html', '<!doctype html><title>play</title>');
  put('assets/index-abc123.js', 'console.log(1)');
  put('sw.js', '// sw');
  put('manifest.webmanifest', '{}');
  put('icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  put('.secret', 'nope');
  if (withNotFound) put('404.html', '<!doctype html><title>lost</title>');
  return dir;
}

export const entry = (value: string | null, updatedAt: number) => ({ value, updatedAt });

// ---- community levels

/** pump -> tap (given to the player) -> lamp (the locked, watched goal): a level that verifies cleanly. */
export function goodSpec(over: Partial<CustomSpec> & Record<string, unknown> = {}): any {
  const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('switch', 8, 2, { id: 'tap', give: true }), part('lamp', 14, 2, { id: 'lamp', watch: true })];
  const wires = [wire('pump.0', 'tap.0'), wire('tap.1', 'lamp.0'), wire('lamp.1', 'pump.1')];
  return { id: 1234, title: 'Glow lamp', story: 'Light the lamp.', duration: 4, pulse: true, parts, wires, checks: [], ...over };
}

/** What a player builds for goodSpec(): the one tap they were given, wired between the locked pump and lamp. */
export function goodSolution(): any {
  return { parts: [part('switch', 8, 2, { id: 'tap' })], wires: goodSpec().wires };
}
