// @vitest-environment node
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// main.ts runs in a child process, so coverage cannot see it (it is excluded from coverage); this is a real smoke test.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  it(`boots, serves, and exits 0 on ${signal}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hydro-main-'));
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
      env: { ...process.env, NODE_V8_COVERAGE: undefined, PORT: '0', SQLITE_PATH: join(dir, 'h.sqlite'), STATIC_DIR: join(dir, 'none'), GOOGLE_CLIENT_ID: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let out = '';
      const port = await new Promise<number>((resolve, reject) => {
        child.stdout.on('data', (d) => {
          out += d;
          const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
          if (m) resolve(Number(m[1]));
        });
        child.once('exit', (c) => reject(new Error(`exited early (${c}) ${out}`)));
      });
      expect(await (await fetch(`http://127.0.0.1:${port}/api/config`)).json()).toEqual({ auth: false, adminDev: true });
      const exit = new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
      child.kill(signal);
      expect(await exit).toBe(0);
    } finally {
      child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
}

it('prints a readable message and exits 1 when the configuration is invalid', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], { env: { ...process.env, NODE_V8_COVERAGE: undefined, PORT: 'nope' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise<number | null>((resolve) => child.once('exit', (c) => resolve(c)));
  expect(code).toBe(1);
  expect(err).toMatch(/could not start: PORT must be an integer/);
  expect(err).not.toMatch(/\n\s+at /);
}, 30_000);
