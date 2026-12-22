// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/custom', async (orig) => {
  const actual = await orig<typeof import('../../src/custom')>();
  return { ...actual, selfTest: vi.fn(actual.selfTest), recordChecks: vi.fn(actual.recordChecks) };
});

import * as custom from '../../src/custom';
import { validateSpec, verifySpec } from '../../server/levels.js';
import { goodSpec, startApp, type Harness } from './helpers.js';

afterEach(() => vi.mocked(custom.selfTest).mockClear());
const clean = () => validateSpec(goodSpec());

describe('verifySpec', () => {
  it('passes a real level on the first tolerance and returns server-recomputed checks', () => {
    const v = verifySpec(clean());
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.spec.checks).toHaveLength(3);
      expect(v.spec).not.toHaveProperty('issues');
    }
    expect(custom.selfTest).toHaveBeenCalledTimes(1);
  });

  it('retries with tolerances 1, 2 and 3.5 like the editor, then gives up with a readable reason', () => {
    vi.mocked(custom.selfTest).mockReturnValue(false);
    const v = verifySpec(clean());
    vi.mocked(custom.selfTest).mockReset();
    expect(v).toEqual({ ok: false, issues: [expect.stringMatching(/too lively/)] });
    expect(vi.mocked(custom.recordChecks).mock.calls.slice(-3).map((c) => c[1])).toEqual([1, 2, 3.5]);
  });

  it('succeeds on a later tolerance', () => {
    vi.mocked(custom.selfTest).mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(verifySpec(clean()).ok).toBe(true);
    vi.mocked(custom.selfTest).mockReset();
  });

  it('turns a simulator exception into an issue instead of a 500', () => {
    vi.mocked(custom.recordChecks).mockImplementationOnce(() => { throw new Error('boom'); });
    expect(verifySpec(clean())).toEqual({ ok: false, issues: ['The circuit could not be simulated'] });
  });
});

describe('POST /api/levels with an unsolvable level', () => {
  let h: Harness;
  afterEach(async () => { await h.close(); });
  it('answers 422 {error:"issues", issues:[...]} and stores nothing', async () => {
    h = await startApp();
    const cookie = await h.login();
    vi.mocked(custom.selfTest).mockReturnValue(false);
    const r = await h.call('POST', '/api/levels', { cookie, body: { spec: goodSpec() } });
    vi.mocked(custom.selfTest).mockReset();
    expect(r.status).toBe(422);
    expect(r.json).toEqual({ error: 'issues', issues: [expect.stringMatching(/too lively/)] });
    expect(await h.db.all('SELECT 1 FROM levels')).toHaveLength(0);
  });
});
