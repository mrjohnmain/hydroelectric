// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { devApi } from '../build-tools/devapi';

type Mw = (req: unknown, res: unknown, next: () => void) => void;

async function boot(env: NodeJS.ProcessEnv) {
  const logs: string[] = [];
  const plugin = devApi({ SQLITE_PATH: join(mkdtempSync(join(tmpdir(), 'hydro-devapi-')), 'd.sqlite'), ...env }, m => logs.push(m));
  const mws: Mw[] = []; let closed: (() => void) | undefined;
  const fake = { middlewares: { use: (f: Mw) => mws.push(f) }, httpServer: { once: (_: string, f: () => void) => { closed = f; } } };
  await (plugin.configureServer as (s: unknown) => Promise<void>)(fake);
  const http: Server = createServer((req, res) => { const next = () => { res.statusCode = 299; res.end('next'); }; mws[0](req, res, () => mws[1](req, res, next)); });
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { logs, base, stop: async () => { closed!(); await new Promise<void>(r => { http.close(() => r()); http.closeAllConnections(); }); }, plugin };
}

describe('dev API inside vite', () => {
  it('serves /api from the real app, opens admin without sign-in, and passes everything else on', async () => {
    const d = await boot({});
    try {
      expect(d.plugin.apply).toBe('serve');
      expect(d.logs[0]).toMatch(/open without sign-in/);
      expect((await (await fetch(`${d.base}/api/config`)).json())).toMatchObject({ adminDev: true });
      expect((await fetch(`${d.base}/api/admin/stats`)).status).toBe(200);
      expect((await fetch(`${d.base}/play/`)).status).toBe(299);
      const r = await fetch(`${d.base}/admin?x=1`, { redirect: 'manual' });
      expect(r.status).toBe(302); expect(r.headers.get('location')).toBe('/admin/?x=1');
      expect((await fetch(`${d.base}/about`, { redirect: 'manual' })).headers.get('location')).toBe('/about/');
    } finally { await d.stop(); }
  });
  it('ignores NODE_ENV and HOST from the shell, and still needs sign-in when ADMIN_EMAILS is set', async () => {
    const d = await boot({ NODE_ENV: 'production', HOST: '0.0.0.0', ADMIN_EMAILS: 'boss@example.com', GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com' });
    try {
      expect(d.logs[0]).toMatch(/needs sign-in/);
      expect((await fetch(`${d.base}/api/admin/stats`)).status).toBe(401);
      expect((await (await fetch(`${d.base}/api/config`)).json()).auth).toBe(true);
    } finally { await d.stop(); }
  });
});
