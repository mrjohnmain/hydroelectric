import { describe, it, expect, vi, afterEach } from 'vitest';
import { Account } from '../src/account';
import { Community, levelKey } from '../src/community';
import { CustomSpec } from '../src/custom';
import { fakeServer } from './fakeServer';

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const spec = { id: 1, title: 'T', story: '', duration: 4, pulse: false, parts: [], wires: [], checks: [] } as CustomSpec;
afterEach(() => vi.restoreAllMocks());

async function mk(handler: (route: string, init: RequestInit) => Response | undefined, signedIn = true) {
  const srv = fakeServer({ signedIn, handler });
  const account = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} });
  await account.init();
  return { srv, account, c: new Community(account) };
}

describe('level keys for the activity log', () => {
  it('names built-in, community, local, sandbox and editor levels', () => {
    expect(levelKey({ id: 4 }, false)).toBe('L4'); expect(levelKey({ id: 2_000_009, custom: true, communityId: 9 }, false)).toBe('U9');
    expect(levelKey({ id: 1500, custom: true }, false)).toBe('C1500'); expect(levelKey({ id: 0, sandbox: true }, false)).toBe('sandbox');
    expect(levelKey({ id: -1 }, true)).toBe('editor');
  });
});

describe('Community client', () => {
  it('sends the right requests and returns data', async () => {
    const seen: string[] = [];
    const { c } = await mk((route, init) => {
      if (route.includes('/api/levels') || route.includes('/api/activity')) seen.push(route + ' ' + (init.body ?? ''));
      if (route.startsWith('GET /api/levels?')) return json(200, { levels: [] });
      if (route === 'GET /api/levels/5') return json(200, { level: {}, spec, reviews: [] });
      if (route === 'POST /api/levels') return json(201, { level: { id: 5 } });
      if (route === 'PUT /api/levels/5') return json(200, { level: { id: 5 } });
      if (route === 'PUT /api/levels/5/rating') return json(200, { level: { id: 5 } });
      if (route.startsWith('DELETE /api/levels/5') || route === 'POST /api/levels/5/report' || route === 'POST /api/activity') return new Response(null, { status: 204 });
    });
    expect(c.signedIn).toBe(true);
    expect(await c.list('rating')).toEqual({ ok: true, data: { levels: [] } });
    expect((await c.get(5)).ok).toBe(true); expect((await c.publish(spec)).ok).toBe(true); expect((await c.update(5, spec)).ok).toBe(true);
    expect((await c.rate(5, 4, 'nice')).ok).toBe(true); expect((await c.unrate(5)).ok).toBe(true); expect((await c.report(5, 'bad')).ok).toBe(true); expect((await c.unpublish(5)).ok).toBe(true);
    c.log('start', 'L1'); c.log('complete', 'L1', 3); c.log('complete', 'U5', 2, { parts: [{ id: 'a' }], wires: [] }); await Promise.resolve();
    expect(seen).toContain('GET /api/levels?sort=rating&limit=50 '); expect(seen.some(s => s.startsWith('PUT /api/levels/5/rating') && s.includes('"stars":4'))).toBe(true);
    expect(seen).toContain('POST /api/activity {"event":"complete","level":"U5","stars":2,"solution":{"parts":[{"id":"a"}],"wires":[]}}');
    expect(seen).toContain('POST /api/activity {"event":"start","level":"L1"}'); expect(seen).toContain('POST /api/activity {"event":"complete","level":"L1","stars":3}');
  });
  it('turns failures into friendly messages', async () => {
    let status = 403, body: unknown = { error: 'play-first' };
    const { c } = await mk(route => (route.startsWith('GET /api/levels') ? json(status, body) : undefined));
    expect(await c.list('new')).toMatchObject({ ok: false, status: 403, error: 'Complete the level before rating it.' });
    body = { error: 'own-level' }; expect((await c.list('new') as { error: string }).error).toMatch(/own level/);
    status = 409; body = { error: 'limit' }; expect((await c.list('new') as { error: string }).error).toMatch(/limit/);
    status = 422; body = { error: 'issues', issues: ['a', 'b'] }; expect(await c.list('new')).toMatchObject({ error: 'This level has problems that need fixing.', issues: ['a', 'b'] });
    status = 429; body = {}; expect((await c.list('new') as { error: string }).error).toMatch(/Slow down/);
    status = 500; body = null; expect((await c.list('new') as { error: string }).error).toMatch(/Something went wrong/);
  });
  it('handles being offline and being signed out', async () => {
    const { c, srv, account } = await mk(() => undefined);
    srv.st.offline = true; expect(await c.list('new')).toMatchObject({ ok: false, status: 0 });
    srv.st.offline = false; srv.st.signedIn = false; srv.st.fail.clear();
    const r = await c.list('new'); expect(r).toMatchObject({ ok: false, status: 404 });   // fake has no such route
    const m = await mk(route => (route.startsWith('GET /api/levels') ? json(401, {}) : undefined));
    expect(await m.c.list('new')).toMatchObject({ status: 401, error: 'Sign in to use community levels.' });
    expect(m.account.state.user).toBeNull();     // a 401 means the session ended
    void account;
  });
  it('never logs when signed out', async () => {
    const calls: string[] = [];
    const { c } = await mk(route => { calls.push(route); return undefined; }, false);
    c.log('start', 'L1'); expect(calls.some(x => x.includes('activity'))).toBe(false); expect(c.signedIn).toBe(false);
  });
});
