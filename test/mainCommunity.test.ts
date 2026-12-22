import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { boot, q, qa, click, shown, modalText, modalBtn, lvlCard, advance, savedBoard, L, sizeBoard } from './mainHelpers';
import { fakeServer } from './fakeServer';
import { recordChecks, loadCustom, CustomSpec } from '../src/custom';
import { part, wire } from './helpers';

const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('lamp', 14, 2, { id: 'lamp', watch: true })];
const wires = [wire('pump.0', 'lamp.0'), wire('lamp.1', 'pump.1')];
const mine = (o: Partial<CustomSpec> = {}): CustomSpec => ({ id: 3000, title: 'Mine', story: '', duration: 4, pulse: false, parts, wires, checks: recordChecks({ parts, wires, duration: 4, pulse: false }).checks, ...o });
const sum = (o = {}) => ({ id: 9, title: 'Glow', story: 'Light it', author: 'Bo K.', createdAt: 1, plays: 3, completions: 1, ratingAvg: null, ratingCount: 0, myStars: null, mine: false, parts: 2, goals: 1, ...o });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
let activity: { event: string; level: string; stars?: number }[] = [];
let srv: ReturnType<typeof fakeServer>;

function server(signedIn: boolean, extra: Record<string, () => Response> = {}) {
  activity = [];
  srv = fakeServer({ signedIn, handler: (route, init) => {
    if (route === 'POST /api/activity') { activity.push(JSON.parse(init.body as string)); return new Response(null, { status: 204 }); }
    const k = Object.keys(extra).find(r => route === r || (r.endsWith('*') && route.startsWith(r.slice(0, -1))));
    return k ? extra[k]() : undefined;
  } });
  vi.stubGlobal('fetch', srv.fetch);
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }); sizeBoard(); Element.prototype.setPointerCapture = () => {}; HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AA=='; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const ready = async (ls: Record<string, string> = {}) => { await boot({ ls }); await flush(); };

describe('community in the game', () => {
  it('signed out: no community button and no publish buttons, nothing is logged', async () => {
    server(false); await ready({ 'hydro.custom': JSON.stringify([mine()]) });
    click(q('#m-play')); expect(document.getElementById('l-community')).toBeNull(); expect(document.querySelector('[data-a=pub]')).toBeNull();
    click(lvlCard(1)); await flush(); expect(activity).toEqual([]);
  });
  it('signed in: opens the community screen, plays a level, and logs start and completion', async () => {
    server(true, { 'GET /api/levels?*': () => json(200, { levels: [sum()] }), 'GET /api/levels/9': () => json(200, { level: sum(), spec: mine(), reviews: [] }) });
    await ready({ 'hydro.progress': JSON.stringify({ seen: [1] }), 'hydro.board.1': savedBoard(L(1)) });
    click(q('#m-play')); click(q('#l-community')); await flush();
    expect(shown()).toBe('community'); expect(q('#screen-community').textContent).toContain('Glow');
    click(q('[data-a=play]')); await flush();
    expect(shown()).toBe('game'); expect(activity.at(-1)).toEqual({ event: 'start', level: 'U9' });
    click(q('#nav-levels')); click(lvlCard(1)); await flush(); expect(activity.at(-1)).toEqual({ event: 'start', level: 'L1' });
    click(q('#btn-run')); advance(4000); await flush();
    expect(activity.at(-1)).toEqual({ event: 'complete', level: 'L1', stars: 3 });
    expect(modalBtn('Rate it')).toBeUndefined();            // only community levels offer rating
  });
  it('finishing a community level offers rating and a way back to the community screen', async () => {
    const solved = JSON.stringify({ parts: [], wires: [{ id: 'a', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } }, { id: 'b', a: { part: 'lamp', term: 1 }, b: { part: 'pump', term: 1 } }], uid: 100 });
    server(true, { 'GET /api/levels?*': () => json(200, { levels: [sum()] }), 'GET /api/levels/9': () => json(200, { level: sum(), spec: { ...mine(), wires: [] }, reviews: [] }) });
    await ready({ 'hydro.board.2000009': solved });
    click(q('#m-play')); click(q('#l-community')); await flush(); click(q('[data-a=play]')); await flush();
    click(modalBtn('build')); click(q('#btn-run')); advance(5000); await flush();
    expect(modalText()).toContain('Level complete');
    expect(activity.some(a => a.level === 'U9' && a.event === 'complete')).toBe(true);
    // the server replays the board before it counts, so the finished board goes with it
    expect((activity.find(a => a.level === 'U9' && a.event === 'complete') as { solution?: { wires: unknown[] } }).solution?.wires.length).toBe(2);
    expect(modalBtn('More community levels')).toBeTruthy();
    click(modalBtn('Rate it')); await flush(); expect(modalText()).toContain('Rate this level');
  });
  it('after a community level, "More community levels" goes back to the community screen', async () => {
    const solved = JSON.stringify({ parts: [], wires: [{ id: 'a', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } }, { id: 'b', a: { part: 'lamp', term: 1 }, b: { part: 'pump', term: 1 } }], uid: 100 });
    server(true, { 'GET /api/levels?*': () => json(200, { levels: [sum()] }), 'GET /api/levels/9': () => json(200, { level: sum(), spec: { ...mine(), wires: [] }, reviews: [] }) });
    await ready({ 'hydro.board.2000009': solved });
    click(q('#m-play')); click(q('#l-community')); await flush(); click(q('[data-a=play]')); await flush();
    click(modalBtn('build')); click(q('#btn-run')); advance(5000); await flush();
    click(modalBtn('More community levels')); await flush(); expect(shown()).toBe('community');
  });
  it('signing out while on the community screen returns to the level map', async () => {
    server(true, { 'GET /api/levels?*': () => json(200, { levels: [] }) }); await ready();
    click(q('#m-play')); click(q('#l-community')); await flush(); expect(shown()).toBe('community');
    srv.st.signedIn = false; window.dispatchEvent(new Event('online')); await flush();
    expect(shown()).toBe('levels'); expect(document.getElementById('l-community')).toBeNull();
  });
  it('publishes, updates and unpublishes from My challenges, recording the id locally', async () => {
    server(true, { 'POST /api/levels': () => json(201, { level: sum({ id: 77 }) }), 'PUT /api/levels/77': () => json(200, { level: sum({ id: 77 }) }), 'DELETE /api/levels/77': () => new Response(null, { status: 204 }) });
    await ready({ 'hydro.custom': JSON.stringify([mine(), mine({ id: 3001, title: 'Broken', checks: [], issues: ['No pump'] })]) });
    click(q('#m-play'));
    expect(qa('.lvl.custom')[1].querySelector('[data-a=pub]')).toBeNull();       // problems: cannot publish
    click(q('.lvl.custom [data-a=pub]')); expect(modalText()).toContain('Publish “Mine”?'); click(modalBtn('Publish')); await flush();
    expect(loadCustom().find(c => c.id === 3000)!.publishedId).toBe(77); expect(modalText()).toContain('Published!');
    click(modalBtn('Great')); expect(q('.lvl.custom [data-a=unpub]')).toBeTruthy();
    click(q('.lvl.custom [data-a=pub]')); expect(modalText()).toContain('Update “Mine”?'); click(modalBtn('Update')); await flush(); expect(modalText()).toContain('Updated!');
    click(modalBtn('Great')); click(q('.lvl.custom [data-a=unpub]')); await flush();
    expect(loadCustom().find(c => c.id === 3000)!.publishedId).toBeUndefined();
  });
});
