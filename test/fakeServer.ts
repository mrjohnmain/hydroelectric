// A tiny in-memory stand-in for the real API, used to test the client without a network.
import { Entry } from '../src/store';

export interface FakeOpts { handler?: (route: string, init: RequestInit) => Response | undefined; auth?: boolean; signedIn?: boolean; reject?: number; saves?: Record<string, Entry> }
export function fakeServer(o: FakeOpts = {}) {
  const st = { signedIn: !!o.signedIn, saves: { ...(o.saves ?? {}) } as Record<string, Entry>, calls: [] as string[], fail: new Set<string>(), offline: false, deleted: false };
  const user = { id: 7, name: 'Ada Lovelace', email: 'ada@example.com', picture: null as string | null };
  const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', route = `${method} ${url}`;
    st.calls.push(route);
    if (st.offline) throw new TypeError('network down');
    if (st.fail.has(route)) return json(500, { error: 'boom' });
    const extra = o.handler?.(route, init); if (extra) return extra;
    switch (route) {
      case 'GET /api/config': return o.auth === false ? json(200, { auth: false }) : json(200, { auth: true, googleClientId: 'client-123' });
      case 'GET /api/me': return st.signedIn ? json(200, { user }) : json(401, { error: 'no' });
      case 'POST /api/auth/google': {
        const { credential } = JSON.parse(init.body as string);
        if (credential === 'forbidden') return json(403, { error: 'domain' });
        if (credential !== 'good') return json(401, { error: 'bad' });
        st.signedIn = true; return json(200, { user });
      }
      case 'POST /api/auth/logout': st.signedIn = false; return new Response(null, { status: 204 });
      case 'DELETE /api/me': if (!st.signedIn) return json(401, {}); st.signedIn = false; st.saves = {}; st.deleted = true; return new Response(null, { status: 204 });
      case 'GET /api/saves': return st.signedIn ? json(200, { saves: st.saves }) : json(401, {});
      case 'PUT /api/saves': {
        if (!st.signedIn) return json(401, {});
        for (const [k, e] of Object.entries(JSON.parse(init.body as string).saves as Record<string, Entry>)) if (!st.saves[k] || e.updatedAt > st.saves[k].updatedAt) st.saves[k] = e;
        return json(200, { saves: st.saves });
      }
    }
    return json(404, {});
  }) as unknown as typeof fetch;
  return { st, fetch: fetchFn, user };
}
