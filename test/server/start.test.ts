// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer, type Running } from '../../server/start.js';

const dirs: string[] = [];
const running: Running[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'hydro-start-')); dirs.push(d); return d; };

describe('startServer', () => {
  it('boots from env: creates the SQLite file, migrates, serves, and closes cleanly', async () => {
    const dir = tmp();
    const logs: string[] = [];
    const s = await startServer({ PORT: '0', SQLITE_PATH: join(dir, 'sub', 'h.sqlite'), GOOGLE_CLIENT_ID: 'cid', STATIC_DIR: join(dir, 'none') }, (m) => logs.push(m));
    running.push(s);
    expect(s.port).toBeGreaterThan(0);
    expect(logs).toEqual([`Hydro-Electric listening on http://127.0.0.1:${s.port} (sqlite, sign-in on)`]);
    const res = await fetch(`http://127.0.0.1:${s.port}/api/config`);
    expect(await res.json()).toEqual({ auth: true, googleClientId: 'cid', adminDev: true });
    await s.close();
    running.pop();
    await expect(fetch(`http://127.0.0.1:${s.port}/api/config`)).rejects.toThrow();
  });

  it('runs without sign-in when GOOGLE_CLIENT_ID is unset, using console.log by default', async () => {
    const dir = tmp();
    const orig = console.log;
    const seen: string[] = [];
    console.log = (m: string) => { seen.push(m); };
    let s: Running;
    try {
      s = await startServer({ PORT: '0', SQLITE_PATH: join(dir, 'h.sqlite'), STATIC_DIR: join(dir, 'none') });
    } finally {
      console.log = orig;
    }
    running.push(s);
    expect(seen[0]).toMatch(/sign-in off/);
    expect(await (await fetch(`http://127.0.0.1:${s.port}/api/config`)).json()).toEqual({ auth: false, adminDev: true });
    const post = await fetch(`http://127.0.0.1:${s.port}/api/auth/google`, { method: 'POST', headers: { 'X-Requested-With': 'hydro', 'Content-Type': 'application/json' }, body: '{"credential":"x"}' });
    expect(post.status).toBe(503);
  });

  it('rejects invalid configuration before touching anything', async () => {
    await expect(startServer({ PORT: 'nope' })).rejects.toThrow(/PORT/);
  });

  it('rejects (and releases the database) when the port is taken', async () => {
    const dir = tmp();
    const a = await startServer({ PORT: '0', SQLITE_PATH: join(dir, 'a.sqlite'), STATIC_DIR: join(dir, 'none') }, () => {});
    running.push(a);
    await expect(startServer({ PORT: String(a.port), SQLITE_PATH: join(dir, 'b.sqlite'), STATIC_DIR: join(dir, 'none') }, () => {})).rejects.toThrow(/EADDRINUSE/);
  });

  it('reports an unreachable MySQL server as a startup failure', async () => {
    await expect(startServer({ PORT: '0', DATABASE_URL: 'mysql://u:p@127.0.0.1:1/db' }, () => {})).rejects.toThrow();
  });
});
