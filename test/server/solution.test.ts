// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestRun } from '../../src/circuit';
import { checkSolution, ACTIVITY_KEEP_MS, purgeActivity, startRetention } from '../../server/levels.js';
import { goodSolution, goodSpec, startApp, T0, type Harness } from './helpers.js';

let h: Harness;
afterEach(async () => { await h?.close(); h = undefined as never; });

async function setup() {
  h = await startApp();
  const a = await h.login('alice'), b = await h.login('bob');
  const pub = await h.call('POST', '/api/levels', { cookie: a, body: { spec: goodSpec() } });
  expect(pub.status, pub.text).toBe(201);
  return { a, b, id: pub.json.level.id as number };
}
const done = (cookie: string, id: number, solution?: unknown) =>
  h.call('POST', '/api/activity', { cookie, body: { event: 'complete', level: `U${id}`, stars: 3, ...(solution === undefined ? {} : { solution }) } });
const rate = (cookie: string, id: number) => h.call('PUT', `/api/levels/${id}/rating`, { cookie, body: { stars: 4, review: 'ok' } });
const completions = async (id: number) => (await h.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM activity WHERE event = 'complete' AND level_key = ?", [`U${id}`]))[0]!.n;

describe('completing a community level needs a board that passes', () => {
  it('records a real solution, which unlocks rating', async () => {
    const { b, id } = await setup();
    expect((await done(b, id, goodSolution())).status).toBe(204);
    expect(await completions(id)).toBe(1);
    expect((await rate(b, id)).status).toBe(200);
  });
  it('refuses a missing solution, an empty circuit and a broken circuit, records nothing, and rating stays locked', async () => {
    const { b, id } = await setup();
    const sol = goodSolution();
    for (const bad of [undefined, null, 'x', {}, { parts: [], wires: [] }, { parts: sol.parts, wires: sol.wires.slice(1) }, { parts: sol.parts, wires: [] }]) {
      const r = await done(b, id, bad);
      expect(r.status, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
    }
    expect(await completions(id)).toBe(0);
    expect((await rate(b, id)).json).toEqual({ error: 'play-first' });
  });
  it('refuses parts the level did not give, repeated ids, bad wires and oversized boards', async () => {
    const { b, id } = await setup();
    const sol = goodSolution();
    const extra = { ...sol.parts[0], id: 'tap2' };
    expect((await done(b, id, { parts: [...sol.parts, extra], wires: sol.wires })).json.message).toMatch(/does not give you/);
    expect((await done(b, id, { parts: [{ ...sol.parts[0], type: 'lamp', id: 'tap' }], wires: sol.wires })).status).toBeGreaterThanOrEqual(400);
    expect((await done(b, id, { parts: [sol.parts[0], sol.parts[0]], wires: sol.wires })).status).toBe(400);
    expect((await done(b, id, { parts: [{ ...sol.parts[0], id: 'pump' }], wires: sol.wires })).status).toBe(400);   // a locked part's id
    expect((await done(b, id, { parts: sol.parts, wires: [{ id: 'w', a: { part: 'ghost', term: 0 }, b: { part: 'tap', term: 0 } }] })).status).toBe(400);
    expect((await done(b, id, { parts: Array(200).fill(sol.parts[0]), wires: [] })).json.message).toMatch(/too large/);
    expect(await completions(id)).toBe(0);
  });
  it('404s for a missing or hidden level, and does not check built-in levels', async () => {
    const { a, b, id } = await setup();
    expect((await done(b, 999_999, goodSolution())).status).toBe(404);
    await h.call('DELETE', `/api/levels/${id}`, { cookie: a });
    expect((await done(b, id, goodSolution())).status).toBe(404);
    const l3 = await h.call('POST', '/api/activity', { cookie: b, body: { event: 'complete', level: 'L3', stars: 2 } });
    expect(l3.status).toBe(204);
  });
  it('rate-limits the simulator replays', async () => {
    const { b, id } = await setup();
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await done(b, id, goodSolution())).status;
    expect(last).toBe(429);
  });
});

describe('checkSolution', () => {
  it('turns a simulator failure into a refusal rather than an error', () => {
    const spy = vi.spyOn(TestRun.prototype, 'advance').mockImplementation(() => { throw new Error('boom'); });
    try { expect(checkSolution({ ...goodSpec(), checks: [] }, goodSolution())).toBe('The circuit could not be simulated'); } finally { spy.mockRestore(); }
  });
});

describe('activity is kept for a rolling three months', () => {
  it('purges older rows only', async () => {
    h = await startApp();
    const ins = (t: number, k: string) => h.db.run("INSERT INTO activity (user_id, event, level_key, stars, created_at) VALUES (1, 'start', ?, NULL, ?)", [k, t]);
    await h.login('alice');
    await ins(T0 - ACTIVITY_KEEP_MS - 1, 'L1'); await ins(T0 - ACTIVITY_KEEP_MS + 1000, 'L2');
    await purgeActivity(h.db, T0);
    expect((await h.db.all<{ level_key: string }>('SELECT level_key FROM activity')).map((r) => r.level_key)).toEqual(['L2']);
    expect(ACTIVITY_KEEP_MS).toBeGreaterThanOrEqual(90 * 86_400_000);
  });
  it('runs on start and on a timer, and logs failures instead of throwing', async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn(async () => undefined); const logs: string[] = [];
      const stop = startRetention({ run }, (m) => logs.push(m), () => T0, 1000);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2500); expect(run).toHaveBeenCalledTimes(3);
      run.mockRejectedValueOnce(new Error('db gone')); await vi.advanceTimersByTimeAsync(1000);
      expect(logs).toEqual(['activity purge failed: db gone']);
      stop(); await vi.advanceTimersByTimeAsync(5000); expect(run).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });
  it('lets someone who already rated a level edit their review after their activity expired', async () => {
    const { b, id } = await setup();
    await done(b, id, goodSolution()); expect((await rate(b, id)).status).toBe(200);
    await h.db.run('DELETE FROM activity');
    expect((await rate(b, id)).status).toBe(200);
  });
});
