import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const have = spawnSync('python3', ['--version']).status === 0;

describe('page generators (tools/pages)', () => {
  it.skipIf(!have)('reproduce the committed HTML exactly', () => {
    const out = mkdtempSync(join(tmpdir(), 'pages-')) + '/';
    execFileSync('python3', [resolve(__dirname, '../tools/pages/pages2.py')], { env: { ...process.env, PAGES_OUT: out }, stdio: 'pipe' });
    for (const f of ['index.html', 'guide/index.html', 'about/index.html', 'science/index.html']) {
      expect(readFileSync(out + f, 'utf8'), `${f} differs from its generator: run "npm run pages"`).toBe(readFileSync(resolve(__dirname, '..', f), 'utf8'));
    }
  });
});
