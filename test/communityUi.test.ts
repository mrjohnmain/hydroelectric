import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { Account } from '../src/account';
import { Community, Summary, COMMUNITY_BASE } from '../src/community';
import { mountCommunityUi, ModalAction } from '../src/communityUi';
import { CustomSpec, recordChecks } from '../src/custom';
import { part, wire } from './helpers';
import { fakeServer } from './fakeServer';

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const sum = (o: Partial<Summary> = {}): Summary => ({ id: 1, title: 'Glow <b>', story: 'Light it', author: 'Bo K.', createdAt: Date.UTC(2026, 0, 5), plays: 12, completions: 7, ratingAvg: 4.5, ratingCount: 4, myStars: null, mine: false, parts: 3, goals: 2, ...o });
const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('lamp', 14, 2, { id: 'lamp', watch: true })];
const wires = [wire('pump.0', 'lamp.0'), wire('lamp.1', 'pump.1')];
const spec = (o: Partial<CustomSpec> = {}): CustomSpec => ({ id: 3000, title: 'Mine', story: '', duration: 4, pulse: false, parts, wires, checks: recordChecks({ parts, wires, duration: 4, pulse: false }).checks, ...o });

let routes: Record<string, (init: RequestInit) => Response> = {};
let shown: { html: string; actions: ModalAction[] } | null = null;
const played: unknown[] = [];

async function setup() {
  document.body.innerHTML = '<section id="screen" class="screen show"></section><div id="modal"></div>';
  shown = null; played.length = 0;
  const srv = fakeServer({ signedIn: true, handler: (route, init) => { const k = Object.keys(routes).find(r => route === r || (r.endsWith('*') && route.startsWith(r.slice(0, -1)))); return k ? routes[k](init) : undefined; } });
  const account = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} }); await account.init();
  const community = new Community(account);
  const modal = (html: string, actions: ModalAction[]) => {
    shown = { html, actions };
    const root = document.getElementById('modal')!; root.innerHTML = `<div class="m">${html}</div>`;
  };
  const ui = mountCommunityUi({ community, screen: document.getElementById('screen')!, play: l => played.push(l), modal, closeModal: () => { document.getElementById('modal')!.innerHTML = ''; } });
  return { ui, community };
}
const act = (label: string) => shown!.actions.find(a => a.label.includes(label))!;
const text = () => document.body.textContent!;
beforeEach(() => { routes = {}; });
afterEach(() => vi.restoreAllMocks());

describe('community screen', () => {
  it('lists levels with author, rating, plays and escapes titles; sort changes reload', async () => {
    const urls: string[] = [];
    routes['GET /api/levels?*'] = () => { return json(200, { levels: [sum(), sum({ id: 2, title: 'Mine', mine: true, ratingAvg: null, ratingCount: 0 })] }); };
    const { ui } = await setup(); const spy = vi.spyOn(globalThis, 'fetch'); void spy; void urls;
    await ui.show(); await flush();
    expect(text()).toContain('Community levels'); expect(document.querySelector('.cm h3')!.innerHTML).toBe('Glow &lt;b&gt;');
    expect(text()).toContain('by Bo K.'); expect(text()).toContain('by Bo K. (you)'.replace('Bo K.', 'Bo K.')) ; 
    expect(text()).toContain('4.5 (4)'); expect(text()).toContain('No ratings yet'); expect(text()).toContain('12 played'); expect(text()).toContain('7 finished');
    const order: string[] = []; routes['GET /api/levels?*'] = () => { order.push('x'); return json(200, { levels: [] }); };
    const sel = document.getElementById('cm-sort') as HTMLSelectElement; expect([...sel.options].map(o => o.value)).toEqual(['popular', 'rating', 'new']);
    sel.value = 'new'; sel.dispatchEvent(new Event('change')); await flush();
    expect(order).toHaveLength(1); expect(text()).toContain('No community levels yet'); expect((document.getElementById('cm-sort') as HTMLSelectElement).value).toBe('new');
  });
  it('shows an error when the list cannot be loaded', async () => {
    routes['GET /api/levels?*'] = () => json(500, {});
    const { ui } = await setup(); await ui.show(); await flush();
    expect(document.querySelector('[role=alert]')!.textContent).toMatch(/went wrong/);
  });
  it('plays a level: builds it with a community id and the server title', async () => {
    routes['GET /api/levels?*'] = () => json(200, { levels: [sum({ id: 9 })] });
    routes['GET /api/levels/9'] = () => json(200, { level: sum({ id: 9, title: 'Server title', story: 'Server story' }), spec: spec(), reviews: [] });
    const { ui } = await setup(); await ui.show(); await flush();
    (document.querySelector('[data-a=play]') as HTMLElement).click(); await flush();
    const l = played[0] as { id: number; communityId: number; title: string; story: string };
    expect(l.communityId).toBe(9); expect(l.id).toBe(COMMUNITY_BASE + 9); expect(l.title).toBe('Server title'); expect(l.story).toBe('Server story');
  });
  it('reports a level that cannot be opened', async () => {
    routes['GET /api/levels/9'] = () => json(404, {});
    const { ui } = await setup(); await ui.playById(9); expect(shown!.html).toContain('Could not open'); await ui.details(9); expect(shown!.html).toContain('Could not open');
  });
});

describe('rating and reviews', () => {
  const reviews = [{ stars: 5, review: 'Loved <i>it</i>', author: 'Cy D.', at: Date.UTC(2026, 1, 1), mine: false }, { stars: 2, review: '', author: 'Di E.', at: 1, mine: false }];
  const open = async (level: Summary, revs = reviews) => {
    routes['GET /api/levels?*'] = () => json(200, { levels: [level] });
    routes['GET /api/levels/1'] = () => json(200, { level, spec: spec(), reviews: revs });
    const s = await setup(); await s.ui.details(1); return s;
  };
  it('shows the level, escaped reviews, and a form with a pre-chosen rating', async () => {
    await open(sum({ myStars: 3 }));
    expect(shown!.html).toContain('Loved &lt;i&gt;it&lt;/i&gt;'); expect(shown!.html).not.toContain('Di E.');   // reviews without text are not listed
    expect(shown!.html).toContain('by Bo K.'); expect((document.querySelector('input[value="3"]') as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector('legend')!.textContent).toBe('Rate this level');
  });
  it('saves a rating, and demands stars first', async () => {
    let body: { stars: number; review: string } | null = null;
    await open(sum());
    routes['PUT /api/levels/1/rating'] = init => { body = JSON.parse(init.body as string); return json(200, { level: sum() }); };
    act('Save rating').fn!(); expect(document.getElementById('cm-msg')!.textContent).toContain('Choose 1 to 5'); expect(document.getElementById('cm-msg')!.getAttribute('role')).toBe('alert');
    (document.querySelector('input[value="4"]') as HTMLInputElement).checked = true;
    (document.getElementById('cm-review') as HTMLTextAreaElement).value = '  Great fun  ';
    act('Save rating').fn!(); await flush();
    expect(body).toEqual({ stars: 4, review: 'Great fun' }); expect(document.getElementById('cm-msg')!.textContent).toContain('rating was saved'); expect(document.getElementById('cm-msg')!.getAttribute('role')).toBe('status');
  });
  it('shows the server’s reason when rating is refused (must finish the level first)', async () => {
    await open(sum());
    routes['PUT /api/levels/1/rating'] = () => json(403, { error: 'play-first' });
    (document.querySelector('input[value="5"]') as HTMLInputElement).checked = true; act('Save rating').fn!(); await flush();
    expect(document.getElementById('cm-msg')!.textContent).toBe('Complete the level before rating it.');
  });
  it('lets you change or remove your own rating, and refreshes the list behind it', async () => {
    const s = await open(sum({ myStars: 5 }), [{ stars: 5, review: 'mine', author: 'Me', at: 1, mine: true }]);
    expect(document.querySelector('legend')!.textContent).toBe('Your rating'); expect((document.getElementById('cm-review') as HTMLTextAreaElement).value).toBe('mine');
    routes['DELETE /api/levels/1/rating'] = () => new Response(null, { status: 204 });
    act('Remove my rating').fn!(); await flush(); expect(document.getElementById('cm-msg')!.textContent).toContain('removed');
    expect(document.querySelector('.cm')).not.toBeNull();   // the list behind was reloaded
    routes['DELETE /api/levels/1/rating'] = () => json(500, {}); act('Remove my rating').fn!(); await flush(); expect(document.getElementById('cm-msg')!.textContent).toMatch(/went wrong/);
    void s;
  });
  it('you cannot rate or report your own level', async () => {
    await open(sum({ mine: true }));
    expect(shown!.html).toContain('can’t rate it'); expect(shown!.actions.map(a => a.label)).toEqual(['Close']);
  });
  it('reports a level, asking why first', async () => {
    await open(sum());
    const p = vi.spyOn(window, 'prompt').mockReturnValueOnce(null).mockReturnValue('x'.repeat(300));
    let body: { reason: string } | null = null; routes['POST /api/levels/1/report'] = init => { body = JSON.parse(init.body as string); return new Response(null, { status: 204 }); };
    act('Report').fn!(); await flush(); expect(body).toBeNull();
    act('Report').fn!(); await flush(); expect(body!.reason).toHaveLength(200); expect(document.getElementById('cm-msg')!.textContent).toContain('Thanks');
    routes['POST /api/levels/1/report'] = () => json(500, {}); act('Report').fn!(); await flush(); expect(document.getElementById('cm-msg')!.getAttribute('role')).toBe('alert');
    expect(p).toHaveBeenCalled();
  });
  it('note() copes with the dialog having closed', async () => {
    await open(sum()); (document.querySelector('input[value="2"]') as HTMLInputElement).checked = true;
    routes['PUT /api/levels/1/rating'] = () => json(200, { level: sum() });
    const fn = act('Save rating').fn!; document.getElementById('modal')!.innerHTML = ''; 
    expect(() => fn()).not.toThrow();
  });
});

describe('publishing', () => {
  it('asks first, publishes, and remembers the id', async () => {
    const { ui } = await setup(); const ids: (number | undefined)[] = [];
    routes['POST /api/levels'] = () => json(201, { level: sum({ id: 42 }) });
    ui.confirmPublish(spec(), id => ids.push(id));
    expect(shown!.html).toContain('Publish “Mine”?'); expect(shown!.html).toContain('never your email');
    act('Publish').fn!(); await flush();
    expect(ids).toEqual([42]); expect(shown!.html).toContain('Published!');
  });
  it('updates an already published level; a vanished level must be republished', async () => {
    const { ui } = await setup(); const ids: (number | undefined)[] = [];
    routes['PUT /api/levels/42'] = () => json(200, { level: sum({ id: 42 }) });
    ui.confirmPublish(spec({ publishedId: 42 }), id => ids.push(id)); expect(shown!.html).toContain('Update “Mine”?'); expect(shown!.html).toContain('with your changes');
    act('Update').fn!(); await flush(); expect(ids).toEqual([42]); expect(shown!.html).toContain('Updated!');
    routes['PUT /api/levels/42'] = () => json(404, {});
    ui.confirmPublish(spec({ publishedId: 42 }), id => ids.push(id)); act('Update').fn!(); await flush();
    expect(ids).toEqual([42, undefined]); expect(shown!.html).toContain('no longer published');
  });
  it('lists the problems the server found, and never sends levels that already have issues', async () => {
    const { ui } = await setup(); let n = 0;
    routes['POST /api/levels'] = () => { n++; return json(422, { error: 'issues', issues: ['No pump <b>'] }); };
    ui.confirmPublish(spec(), () => {}); act('Publish').fn!(); await flush();
    expect(shown!.html).toContain('Not published'); expect(shown!.html).toContain('No pump &lt;b&gt;'); expect(n).toBe(1);
    ui.confirmPublish(spec({ issues: ['broken'] }), () => {}); act('Publish').fn!(); await flush(); expect(n).toBe(1);
    routes['POST /api/levels'] = () => json(409, { error: 'limit' }); ui.confirmPublish(spec(), () => {}); act('Publish').fn!(); await flush(); expect(shown!.html).toContain('limit');
  });
  it('unpublishes, treating "already gone" as success', async () => {
    const { ui } = await setup(); const ids: (number | undefined)[] = [];
    routes['DELETE /api/levels/42'] = () => new Response(null, { status: 204 });
    await ui.unpublish(spec({ publishedId: 42 }), id => ids.push(id));
    routes['DELETE /api/levels/42'] = () => json(404, {}); await ui.unpublish(spec({ publishedId: 42 }), id => ids.push(id));
    expect(ids).toEqual([undefined, undefined]);
    routes['DELETE /api/levels/42'] = () => json(500, {}); await ui.unpublish(spec({ publishedId: 42 }), id => ids.push(id));
    expect(ids).toHaveLength(2); expect(shown!.html).toContain('Could not unpublish');
  });
});
