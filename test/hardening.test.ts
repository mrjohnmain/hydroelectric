// Bad-data and edge-case behaviour: untrusted saves, share codes, server replies, odd numbers, odd input.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sim, makeElem } from '../src/sim';
import { Circuit, TestRun } from '../src/circuit';
import { store } from '../src/store';
import { mergeEntry } from '../src/merge';
import { Account, cleanSaves } from '../src/account';
import { mountAccountUi } from '../src/accountUi';
import { Community } from '../src/community';
import { mountCommunityUi, ModalAction } from '../src/communityUi';
import { cleanSpec, decodeSpec, encodeSpec, loadCustom, recordChecks, CustomSpec } from '../src/custom';
import { partBounds, cleanPart, cleanParts, cleanWires, partFits } from '../src/parts';
import { buildTest, ObjectiveSpec } from '../src/levels';
import { openPartModal } from '../src/pages';
import { LEVELS, SANDBOX } from '../src/levels';
import { mkGame, installRecordingContext, pointer, tick, priv, Rig } from './gameHelpers';
import { boot, q, qa, click, shown } from './mainHelpers';
import { fakeServer } from './fakeServer';
import { part, wire, board } from './helpers';
import { mountA11y } from '../src/a11y';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = ''; });

describe('simulator numerics', () => {
  it('survives zero or negative R, C, L values and a BJT gain of zero', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 0), makeElem('C', 2, 3, 0), makeElem('L', 3, 0, -5, 1), makeElem('R', 2, 0, -1)];
    e[0].wave = () => 5;
    const s = new Sim(4, e);
    for (let k = 0; k < 50; k++) s.step(0.002);
    expect([...s.nodeV].every(Number.isFinite)).toBe(true);
    expect(e.every(x => Number.isFinite(x.i) && Number.isFinite(x.v))).toBe(true);
    const q1 = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 100), makeElem('Q', 3, 0, 0, 0, { g: 2 }), makeElem('R', 1, 3, 100)];
    q1[0].wave = () => 5;
    const s2 = new Sim(4, q1);
    for (let k = 0; k < 50; k++) s2.step(0.002);
    expect(q1.every(x => Number.isFinite(x.i) && Number.isFinite(x.i2))).toBe(true);
  });
  it('ignores a zero, negative or non-finite time step instead of poisoning its state', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('C', 1, 2, 1e-3), makeElem('R', 2, 0, 10)];
    e[0].wave = () => 5;
    const s = new Sim(3, e);
    for (const dt of [0, -1, NaN, Infinity]) s.step(dt);
    expect(s.t).toBe(0);
    s.step(0.002);
    expect(Number.isFinite(s.nodeV[2])).toBe(true);
  });
  it('two ideal sources fighting over the same nodes (a singular matrix), and a source that outputs NaN, give zeros rather than NaN', () => {
    const a = makeElem('V', 1, 0, 0), b = makeElem('V', 1, 0, 0);
    a.wave = () => 5; b.wave = () => 3;
    const s = new Sim(2, [a, b]);
    for (let k = 0; k < 5; k++) s.step(0.002);
    expect([...s.nodeV].every(Number.isFinite)).toBe(true);
    const n = makeElem('V', 1, 0, 1), r = makeElem('R', 1, 0, 10);
    n.wave = () => NaN;
    const s2 = new Sim(2, [n, r]);
    for (let k = 0; k < 5; k++) s2.step(0.002);
    expect([...s2.nodeV].every(Number.isFinite)).toBe(true); expect(Number.isFinite(r.i)).toBe(true);
    n.wave = () => 4; s2.step(0.002);
    expect(s2.nodeV[1]).toBeGreaterThan(3);   // and it recovers once the source is sane again
    const v0 = makeElem('V', 1, 0, 1); const s3 = new Sim(2, [v0, makeElem('R', 1, 0, 10)]);   // no waveform: a 0 V source
    s3.step(0.002); expect(s3.nodeV[1]).toBeCloseTo(0, 6);
  });
  it('a diode slammed from far reverse to far forward bias stays finite (junction limiting)', () => {
    const v = makeElem('V', 1, 0, 0.001), d = makeElem('D', 1, 2, 0.04, 1e-9), r = makeElem('R', 2, 0, 1);
    let e = -20; v.wave = () => e;
    const s = new Sim(3, [v, d, r]);
    for (let k = 0; k < 5; k++) s.step(0.002);
    e = 60;
    for (let k = 0; k < 20; k++) s.step(0.002);
    expect(Number.isFinite(d.i)).toBe(true);
  });
  it('a storage-full bookkeeping write is survived', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation((k: string) => { if (k === 'hydro.meta') throw new Error('full'); });
    expect(() => store.apply('hydro.q', { value: 'v', updatedAt: 3 })).not.toThrow();
  });
  it('a pipe to a connector that does not exist carries nothing and nothing crashes', () => {
    const c = new Circuit({ parts: [part('pump', 2, 2, { id: 'pump' }), part('lamp', 8, 2, { id: 'lamp' })], wires: [wire('pump.0', 'lamp.0'), wire('lamp.1', 'pump.1'), wire('ghost.0', 'lamp.0'), wire('lamp.0', 'pump.9')] });
    c.advance(0.05);
    expect(c.wireI.get(c.board.wires[2].id)).toBe(0); expect(c.wireI.get(c.board.wires[3].id)).toBe(0);
    expect(Number.isFinite(c.rt.get('lamp')!.i)).toBe(true);
  });
  it('a circuit with no parts, or no ground path, is quiet rather than singular', () => {
    expect(() => new Circuit({ parts: [], wires: [] }).advance(0.01)).not.toThrow();
    const c = new Circuit(board([part('resistor', 2, 2, { id: 'r' }), part('capacitor', 8, 2, { id: 'c' })], []));
    c.advance(0.05);
    expect(Number.isFinite(c.rt.get('r')!.v)).toBe(true);
  });
  it('advance() with an infinite or NaN time does not freeze or break anything, and long times are capped', () => {
    const c = new Circuit(board([part('pump', 2, 2, { id: 'pump' }), part('lamp', 8, 2, { id: 'lamp' })], [['pump.0', 'lamp.0'], ['lamp.1', 'pump.1']]));
    c.advance(Infinity); c.advance(NaN);
    expect(c.time).toBe(0);
    c.advance(1e6);
    expect(c.time).toBeCloseTo(5000 * 0.002, 6);
    const t = new TestRun(c, { duration: 1, phases: [] });
    t.advance(Infinity); t.advance(NaN);
    expect(t.t).toBe(0);
    t.advance(1e6);
    expect(t.done).toBe(true);
  });
});

describe('level goal config', () => {
  it('rejects a goal with a missing or wrong-typed field with a message that names it', () => {
    expect(() => buildTest({ kind: 'within', id: 'x', key: 'v', t0: 0, t1: 1, lo: 0 } as ObjectiveSpec)).toThrow(/needs a valid "hi"/);
    expect(() => buildTest({ kind: 'mean', text: 'Hold it', key: 'v', t0: 0, t1: 1, lo: 0, hi: 1 } as ObjectiveSpec)).toThrow(/"Hold it".*needs a valid "id"/);
    expect(() => buildTest({ kind: 'within', id: 'x', key: 'v', t0: '0', t1: 1, lo: 0, hi: 1 } as unknown as ObjectiveSpec)).toThrow(/"t0"/);
    expect(() => buildTest({ kind: 'all' } as ObjectiveSpec)).toThrow(/needs a valid "of"/);
    expect(() => buildTest({ kind: 'all', of: [] } as unknown as ObjectiveSpec)).toThrow(/"of"/);
    expect(() => buildTest({ kind: 'maxAbs', id: 'x', key: 'i', t0: 0, t1: 1, max: NaN } as ObjectiveSpec)).toThrow(/"max"/);
  });
  it('bothHalves treats a missing supply or part as zero instead of throwing', () => {
    const t = buildTest({ kind: 'bothHalves', id: 'nope', supply: 'nada', t0: 0, t1: 1, threshold: 1, minSamples: 0, minFlow: 0.1 });
    const tr = { win: () => [{ t: 0, p: {} }], vals: () => [] } as never;
    expect(t(tr)).toBe(false);
  });
  it('a levels file with no levels is reported clearly', async () => {
    vi.resetModules(); vi.doMock('../config/levels.json', () => ({ default: { sandbox: {}, levels: [] } }));
    await expect(import('../src/levels')).rejects.toThrow(/non-empty "levels"/);
    vi.doUnmock('../config/levels.json'); vi.resetModules();
  });
});

describe('store with broken storage', () => {
  it('reads as empty when localStorage throws, and does not throw on remove', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(store.get('hydro.x')).toBeNull();
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => store.remove('hydro.x')).not.toThrow();
  });
  it('shrugs off a bookkeeping record that is the wrong type', () => {
    for (const bad of ['5', '"x"', '[1,2]', 'null', '{broken']) {
      localStorage.clear(); localStorage.setItem('hydro.meta', bad);
      expect(() => store.set('hydro.speed', '2')).not.toThrow();
      expect(store.snapshot()['hydro.speed'].updatedAt).toBeGreaterThan(0);
    }
  });
  it('treats a non-numeric modification time as 0', () => {
    localStorage.setItem('hydro.a', '1'); localStorage.setItem('hydro.meta', JSON.stringify({ 'hydro.a': 'soon', 'hydro.gone': null }));
    expect(store.snapshot()).toEqual({ 'hydro.a': { value: '1', updatedAt: 0 }, 'hydro.gone': { value: null, updatedAt: 0 } });
  });
});

describe('merge with damaged values', () => {
  const E = (v: string | null, t: number) => ({ value: v, updatedAt: t });
  it('progress keeps only numbers and survives stars/seen of the wrong type', () => {
    const a = E(JSON.stringify({ stars: 'abc', seen: 7 }), 1), b = E(JSON.stringify({ stars: { 1: 2, 2: 'x', 3: null, 4: NaN }, seen: [3, 'q', null, 1] }), 2);
    expect(JSON.parse(mergeEntry('hydro.progress', a, b)!.value!)).toEqual({ stars: { 1: 2 }, seen: [1, 3], unlockAll: false });
    const c = E(JSON.stringify([1, 2]), 1);   // an array is not a progress record
    expect(mergeEntry('hydro.progress', c, b)).toBe(b);
  });
  it('custom challenges skip entries with no usable id', () => {
    const a = E(JSON.stringify([null, 5, { id: 'x' }, { id: 1, t: 'old' }]), 1), b = E(JSON.stringify([{ id: 1, t: 'new' }, { title: 'no id' }]), 2);
    expect(JSON.parse(mergeEntry('hydro.custom', a, b)!.value!)).toEqual([{ id: 1, t: 'new' }]);
  });
});

describe('server saves are screened before they touch localStorage', () => {
  it('cleanSaves keeps only well-formed entries for synced keys', () => {
    expect(cleanSaves(null)).toEqual({}); expect(cleanSaves([1])).toEqual({}); expect(cleanSaves('x')).toEqual({});
    expect(cleanSaves({
      'hydro.ok': { value: 'v', updatedAt: 5 }, 'hydro.gone': { value: null, updatedAt: 6 },
      'hydro.badval': { value: 3, updatedAt: 1 }, 'hydro.badtime': { value: 'v', updatedAt: 'now' }, 'hydro.nan': { value: 'v', updatedAt: NaN }, 'hydro.neg': { value: 'v', updatedAt: -1 },
      'hydro.null': null, 'hydro.str': 'x', 'other.key': { value: 'v', updatedAt: 1 }, 'hydro.meta': { value: '{}', updatedAt: 1 },
    })).toEqual({ 'hydro.ok': { value: 'v', updatedAt: 5 }, 'hydro.gone': { value: null, updatedAt: 6 } });
  });
  it('a reply with no saves at all (or junk) syncs as an empty server, without an error', async () => {
    store.set('hydro.speed', '3');
    for (const body of [{}, { saves: 'junk' }, { saves: { 'hydro.x': { value: 1, updatedAt: 1 } } }]) {
      const srv = fakeServer({ signedIn: true, handler: r => (r === 'GET /api/saves' ? new Response(JSON.stringify(body), { status: 200 }) : undefined) });
      const a = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} });
      await a.init();
      expect(a.state.error).toBeNull(); expect(srv.st.saves['hydro.speed'].value).toBe('3');
    }
  });
});

describe('untrusted boards', () => {
  it('cleanPart keeps known fields only and rejects anything malformed', () => {
    const ok = { id: 'u1', type: 'resistor', variant: 1, x: 5, y: 5, rot: 2, fixed: true, on: false, dial: 7, give: true, watch: true, evil: '<b>' };
    expect(cleanPart(ok)).toEqual({ id: 'u1', type: 'resistor', variant: 1, x: 5, y: 5, rot: 2, fixed: true, on: false, dial: 1, give: true, watch: true });
    expect(cleanPart({ id: 'u1', type: 'resistor', variant: 0, x: 5, y: 5, rot: 0, dial: NaN, on: 'yes' })).toEqual({ id: 'u1', type: 'resistor', variant: 0, x: 5, y: 5, rot: 0 });
    const base = { id: 'a', type: 'resistor', variant: 0, x: 5, y: 5, rot: 0 };
    for (const bad of [null, 5, [], { ...base, id: '<img>' }, { ...base, id: 3 }, { ...base, type: 'toString' }, { ...base, type: 'nope' }, { ...base, type: 5 }, { ...base, variant: 99 }, { ...base, variant: 0.5 }, { ...base, variant: '0' }, { ...base, rot: 4 }, { ...base, x: '5' }, { ...base, x: NaN }, { ...base, x: 100 }, { ...base, y: -3 }]) expect(cleanPart(bad), JSON.stringify(bad)).toBeNull();
  });
  it('cleanParts drops duplicates and ids already taken; non-arrays give nothing', () => {
    const p = (id: string) => ({ id, type: 'resistor', variant: 0, x: 5, y: 5, rot: 0 });
    expect(cleanParts([p('a'), p('a'), p('b'), p('c'), 1], ['c']).map(x => x.id)).toEqual(['a', 'b']);
    expect(cleanParts('x')).toEqual([]); expect(cleanParts(undefined)).toEqual([]);
  });
  it('cleanWires keeps only pipes between real connectors, with unique safe ids', () => {
    const parts = cleanParts([{ id: 'a', type: 'resistor', variant: 0, x: 5, y: 5, rot: 0 }, { id: 'b', type: 'resistor', variant: 0, x: 9, y: 5, rot: 0 }]);
    const w = (id: unknown, a: unknown, b: unknown, o = {}) => ({ id, a, b, ...o });
    const t = (part: unknown, term: unknown) => ({ part, term });
    const out = cleanWires([
      w('w1', t('a', 1), t('b', 0), { flip: true, fixed: true, pts: [{ x: 1, y: 2 }], junk: 1 }),
      w('w1', t('a', 0), t('b', 1)),            // duplicate id
      w('w2', t('a', 2), t('b', 0)),            // no such connector
      w('w3', t('zz', 0), t('b', 0)),           // no such part
      w('w4', t('a', 0), t('a', 0)),            // joins a connector to itself
      w('<x>', t('a', 0), t('b', 0)),           // unsafe id
      w('w5', 'a', t('b', 0)), w('w6', t(3, 0), t('b', 0)), null, 7,
      w('w7', t('a', 0), t('b', 1), { pts: [{ x: 'a', y: 2 }] }),
    ], parts);
    expect(out).toEqual([{ id: 'w1', a: { part: 'a', term: 1 }, b: { part: 'b', term: 0 }, flip: true, fixed: true, pts: [{ x: 1, y: 2 }] }, { id: 'w7', a: { part: 'a', term: 0 }, b: { part: 'b', term: 1 } }]);
    expect(cleanWires('nope', parts)).toEqual([]);
  });
  it('partFits is false for NaN or infinite positions (a NaN used to count as "fits")', () => {
    const p = { id: 'a', type: 'resistor', variant: 0, x: 5, y: 5, rot: 0 };
    expect(partFits(p)).toBe(true);
    for (const bad of [{ x: NaN }, { y: NaN }, { x: Infinity }, { rot: NaN }]) expect(partFits({ ...p, ...bad })).toBe(false);
  });
});

const good = (): CustomSpec => {
  const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('lamp', 14, 2, { id: 'lamp', watch: true })];
  const wires = [wire('pump.0', 'lamp.0'), wire('lamp.1', 'pump.1')];
  return { id: 1234, title: 'Mine', story: 'Do it', duration: 4, pulse: false, parts, wires, checks: recordChecks({ parts, wires, duration: 4, pulse: false }).checks };
};

describe('challenge import and storage are validated', () => {
  const code = (o: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
  it('round-trips a good challenge with an id below the community range and no foreign published id', () => {
    const s = decodeSpec(encodeSpec({ ...good(), publishedId: 9 }))!;
    expect(s.id).toBeGreaterThanOrEqual(1000); expect(s.id).toBeLessThan(2_000_000); expect(s.publishedId).toBeUndefined();
    expect(s.checks).toHaveLength(good().checks.length);
  });
  it('rejects codes with damaged parts, pipes, goals or numbers', () => {
    const g = good();
    const bad: unknown[] = [
      null, 5, [], { ...g, id: 'x' }, { ...g, parts: 'x' }, { ...g, parts: [...g.parts, { id: 'q', type: 'nope', variant: 0, x: 1, y: 1, rot: 0 }] },
      { ...g, parts: [{ ...g.parts[0], id: '<img src=x onerror=alert(1)>' }, g.parts[1]] },
      { ...g, wires: [...g.wires, { id: 'wz', a: { part: 'pump', term: 7 }, b: { part: 'lamp', term: 0 } }] },
      { ...g, checks: [{ ...g.checks[0], id: 'ghost' }] }, { ...g, checks: [{ ...g.checks[0], key: 'x' }] }, { ...g, checks: [{ ...g.checks[0], lo: 'a' }] }, { ...g, checks: [null] },
    ];
    for (const b of bad) expect(decodeSpec(code(b)), JSON.stringify(b)?.slice(0, 60)).toBeNull();
    expect(decodeSpec('%%%not base64%%%')).toBeNull();
  });
  it('clamps text, duration and strips unknown fields', () => {
    const s = cleanSpec({ ...good(), title: 'T'.repeat(99), story: 5, duration: 1e9, pulse: 'yes', extra: 1, issues: ['a', 5, 'b'.repeat(999)] })!;
    expect(s.title).toHaveLength(40); expect(s.story).toBe(''); expect(s.duration).toBe(6); expect(s.pulse).toBe(false);
    expect(s).not.toHaveProperty('extra'); expect(s.issues).toHaveLength(2); expect(s.issues![1]).toHaveLength(300);
    expect(cleanSpec({ ...good(), duration: 0 })!.duration).toBe(6); expect(cleanSpec({ ...good(), duration: 10 })!.duration).toBe(10);
    expect(cleanSpec({ ...good(), publishedId: 4 })!.publishedId).toBe(4);
    expect(cleanSpec({ ...good(), checks: [{ ...good().checks[0], abs: true }] })!.checks[0].abs).toBe(true);
  });
  it('loadCustom skips damaged entries and gives [] for a damaged list', () => {
    localStorage.setItem('hydro.custom', JSON.stringify([good(), { id: 1 }, null, 'x']));
    expect(loadCustom().map(c => c.id)).toEqual([1234]);
    localStorage.setItem('hydro.custom', '{"a":1}'); expect(loadCustom()).toEqual([]);
    localStorage.setItem('hydro.custom', '{broken'); expect(loadCustom()).toEqual([]);
  });
});

describe('Game: bad saves, hidden board, deleted mid-drag, dialogs', () => {
  let rigs: Rig[] = [];
  beforeEach(() => { installRecordingContext(); localStorage.clear(); });
  afterEach(() => { for (const r of rigs.splice(0)) { r.g.dispose(); r.wrap.remove(); } });
  const mk = (level = LEVELS[2]) => { const r = mkGame(level); rigs.push(r); return r; };
  const mid = (a: { x: number; y: number; type: string; rot: number; id: string; variant: number }) => { const b = partBounds(a); return { x: (b.x0 + b.x1) / 2 * 40, y: (b.y0 + b.y1) / 2 * 40 }; };
  const load = (r: Rig, level: typeof SANDBOX, saved: unknown) => { localStorage.setItem('hydro.board.' + level.id, JSON.stringify(saved)); r.g.loadLevel(level); };

  it('keeps the good parts of a damaged save and drops the rest, without crashing', () => {
    const r = mk(); const L3 = LEVELS[2];
    load(r, L3, {
      parts: [
        { id: 'a', type: 'resistor', variant: 0, x: 8, y: 8, rot: 0, fixed: true },     // fine; "fixed" is ignored
        { id: 'pump', type: 'resistor', variant: 0, x: 9, y: 9, rot: 0 },               // clashes with a level part
        { id: 'b', type: 'resistor', variant: 0, x: 9, y: 9, rot: 0 },                  // more than the level hands out
        { id: 'c', type: 'bjt', variant: 0, x: 9, y: 9, rot: 0 },                       // not in the inventory
        { id: 'd', type: 'resistor', variant: 99, x: 9, y: 9, rot: 0 },
        { id: 'e', type: 'resistor', variant: 2, x: NaN, y: 9, rot: 0 }, 'junk',
      ],
      wires: [{ id: 'w1', a: { part: 'a', term: 0 }, b: { part: 'lamp', term: 0 } }, { id: 'w2', a: { part: 'a', term: 0 }, b: { part: 'gone', term: 0 } }, { id: 'w3', a: { part: 'a', term: 0 }, b: { part: 'lamp', term: 0 }, fixed: true }],
      uid: 'lots', failedRuns: -4, fixedPos: { pump: { x: 'a', y: 1, rot: 0 }, lamp: { x: 11, y: 6, rot: 9 } },
    });
    expect(r.g.board.parts.map(p => p.id)).toEqual(['pump', 'lamp', 'a']);
    expect(r.g.board.parts[2].fixed).toBeUndefined();
    expect(r.g.board.wires.map(w => w.id)).toEqual(['w1']);
    expect(r.g.failedRuns).toBe(0);
    expect(priv(r.g).uid).toBeGreaterThanOrEqual(100);
    expect(r.g.circuit.rt.size).toBe(3);
  });
  it('new part and pipe ids never repeat ones already saved, even if the saved counter is wrong', () => {
    const r = mk(); const L3 = LEVELS[2];
    load(r, L3, { parts: [{ id: 'u40', type: 'resistor', variant: 0, x: 8, y: 8, rot: 0 }], wires: [], uid: 3 });
    expect(priv(r.g).uid).toBe(41);
    expect(r.g.addPart('resistor', 2, 8, 10, 0)!.id).toBe('u41');
  });
  it('a save that is not an object, and a fixed-part move that would leave the board, are ignored', () => {
    const r = mk(); const L3 = LEVELS[2];
    load(r, L3, 'x'); expect(r.g.board.parts).toHaveLength(2);
    load(r, L3, { parts: [], wires: [], fixedPos: { pump: { x: 500, y: 1, rot: 0 }, lamp: { x: 12, y: 7, rot: 1 } } });
    expect(r.g.board.parts.find(p => p.id === 'pump')).toMatchObject(L3.fixed[0]);
    expect(r.g.board.parts.find(p => p.id === 'lamp')).toMatchObject({ x: 12, y: 7, rot: 1 });
    load(r, L3, { parts: [], wires: [], fixedPos: 5 }); expect(r.g.board.parts).toHaveLength(2);
  });
  it('sandbox saves are not capped by an inventory', () => {
    const r = mk(SANDBOX);
    load(r, SANDBOX, { parts: [1, 2, 3, 4, 5].map(n => ({ id: 'u' + n, type: 'resistor', variant: 0, x: 3 + n, y: 5, rot: 0 })), wires: [] });
    expect(r.g.board.parts).toHaveLength(5);
  });
  it('loading a level drops any half-finished gesture from the previous one', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('button', 0, 10, 8, 0)!;
    const c = mid(a);
    p.down(c.x, c.y);     // holds the button and starts a drag
    expect(a.on).toBe(true);
    expect(priv(r.g).drag).not.toBeNull();
    r.g.loadLevel(LEVELS[0]);
    expect(priv(r.g).drag).toBeNull(); expect(priv(r.g).holding).toBeNull(); expect(priv(r.g).stickyId).toBeNull(); expect(r.tip.style.display).toBe('none');
    p.up(c.x, c.y);       // the stray release does nothing and does not throw
    r.g.start(); r.g.stop();      // leaving the board also resets
    expect(priv(r.g).wiring).toBeNull();
  });
  it('stop() lets go of a held button', () => {
    const r = mk(SANDBOX); const a = r.g.addPart('button', 0, 10, 8, 0)!;
    const c = mid(a); pointer(r).down(c.x, c.y); expect(a.on).toBe(true);
    r.g.stop(); expect(a.on).toBe(false);
  });
  it('deleting a part while it is being dragged does not throw', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    const a = r.g.addPart('resistor', 0, 10, 8, 0)!;
    p.down(10 * 40 + 20, 8 * 40); expect(r.g.selection?.id).toBe(a.id);
    r.g.deleteSelection();
    expect(() => p.move(300, 300)).not.toThrow();
    expect(priv(r.g).drag).toBeNull();
    p.down(10 * 40 + 20, 8 * 40);   // nothing there now
    const b = r.g.addPart('resistor', 0, 10, 8, 0)!;
    p.down(10 * 40 + 20, 8 * 40); p.move(10 * 40 + 20, 8 * 40 + 100); r.g.deleteSelection();
    expect(() => p.up(10 * 40 + 20, 8 * 40 + 100)).not.toThrow();
    expect(r.g.board.parts.some(x => x.id === b.id)).toBe(false);
  });
  it('a board with no size (hidden) turns pointer events into "nothing here" instead of NaN', () => {
    const r = mk(SANDBOX); const p = pointer(r);
    r.cfg.rectW = 0;
    expect(() => { p.down(100, 100); p.move(120, 120); p.up(120, 120); }).not.toThrow();
    expect(r.g.board.parts).toHaveLength(0);
    expect(r.g.trayDrag('resistor', 0, 100, 100)).toBe(false);
    expect(r.g.trayDrop('resistor', 0)).toBe(false);
    r.cfg.rectW = 960; r.cfg.rectH = 0;
    expect(() => p.move(5, 5)).not.toThrow();
  });
  it('a NaN position never places or moves a part', () => {
    const r = mk(SANDBOX);
    expect(r.g.addPart('resistor', 0, NaN, 5, 0)).toBeNull();
    const a = r.g.addPart('resistor', 0, 8, 5, 0)!;
    expect(r.g.movePart(a.id, NaN, 0)).toBe(false);
  });
  it('pointer capture failing (the pointer has already gone) is harmless', () => {
    const r = mk(SANDBOX);
    r.canvas.setPointerCapture = () => { throw new DOMException('gone', 'NotFoundError'); };
    expect(() => pointer(r).down(100, 100)).not.toThrow();
  });
  it('board keys do nothing while a dialog is open, and Enter on a vanished selection is ignored', () => {
    const r = mk(SANDBOX); r.g.start();
    const a = r.g.addPart('resistor', 0, 8, 5, 0)!;
    document.body.insertAdjacentHTML('beforeend', '<div aria-modal="true" id="dlg"></div>');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(r.g.board.parts.some(p => p.id === a.id)).toBe(true);
    document.getElementById('dlg')!.remove();
    r.g.selection = { kind: 'part', id: 'ghost' };
    r.canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    r.g.selection = { kind: 'part', id: a.id };
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(r.g.board.parts.some(p => p.id === a.id)).toBe(false);
  });
  it('reading the circuit before any level is loaded does not throw', () => {
    const wrap = document.createElement('div'), canvas = document.createElement('canvas'), tip = document.createElement('div');
    wrap.append(canvas, tip); document.body.append(wrap);
    const g = new Game0(canvas, tip);
    expect(g.circuit.rt.size).toBe(0); g.dispose();
  });
  it('tick still advances a restored board with a bad dial or switch value', () => {
    const r = mk(SANDBOX);
    load(r, SANDBOX, { parts: [{ id: 'r', type: 'rheostat', variant: 0, x: 8, y: 5, rot: 0, dial: 'x', on: 3 }], wires: [] });
    expect(() => tick(r.g, 2)).not.toThrow();
    expect(r.g.board.parts[0].dial).toBeUndefined();
  });
});
import { Game as Game0 } from '../src/game';

describe('hero', () => {
  it('does nothing (and does not throw) when the browser gives no 2D canvas', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { startHero } = await import('../src/hero');
    const stop = startHero(document.createElement('canvas'));
    expect(() => stop()).not.toThrow();
  });
});

describe('pages and a11y', () => {
  it('openPartModal ignores an unknown part', () => {
    openPartModal('nope');
    expect(document.querySelector('.sitemodal')).toBeNull();
  });
  it('a11y keeps working when a part id looks like markup (ids are screened, names are escaped)', () => {
    installRecordingContext();
    const { g, wrap } = mkGame(SANDBOX); void wrap;
    const root = document.createElement('details'); document.body.append(root);
    const a = mountA11y(g, root); a.refresh();
    expect(root.querySelectorAll('img').length).toBe(0);
    g.dispose();
  });
});

describe('account dialog', () => {
  it('re-rendering with an odd focused element id (dots, digits) does not throw', async () => {
    document.body.innerHTML = '<nav><button id="b" hidden></button></nav><div id="root"></div><button id="9.x y">x</button>';
    const srv = fakeServer({ signedIn: true });
    const account = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const button = document.getElementById('b')!, root = document.getElementById('root')!;
    mountAccountUi({ account, button, root, loadGoogle: () => Promise.reject(new Error('x')) });
    await account.init(); button.click();
    document.getElementById('9.x y')!.focus();
    expect(() => (account as unknown as { set(p: object): void }).set({ lastSync: 1 })).not.toThrow();
    root.querySelector<HTMLElement>('#acct-sync')!.focus();
    expect(() => (account as unknown as { set(p: object): void }).set({ lastSync: 2 })).not.toThrow();
    expect(document.activeElement?.id).toBe('acct-sync');
  });
  it('shows a sensible button label and escapes a name that is not a string', async () => {
    document.body.innerHTML = '<button id="b" hidden></button><div id="root"></div>';
    const srv = fakeServer({ signedIn: true });
    const account = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} });
    const button = document.getElementById('b')!;
    mountAccountUi({ account, button, root: document.getElementById('root')!, loadGoogle: () => Promise.reject(new Error('x')) });
    await account.init();
    (account as unknown as { set(p: object): void }).set({ user: { id: 1, name: null, email: '<i>', picture: null } });
    expect(button.textContent).toContain('Account');
    button.click(); expect(document.getElementById('root')!.innerHTML).not.toContain('<i>');
    (account as unknown as { set(p: object): void }).set({ user: { id: 1, name: '', email: null, picture: null } });
    expect(button.textContent).toContain('Account');
  });
});

describe('community screen with odd server data', () => {
  const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  async function setup(routes: Record<string, unknown>) {
    document.body.innerHTML = '<section id="screen" class="screen show"></section>';
    const srv = fakeServer({ signedIn: true, handler: route => (route in routes ? json(200, routes[route]) : undefined) });
    const account = new Account({ fetch: srv.fetch, reload: () => {}, setTimer: () => 0, clearTimer: () => {} }); await account.init();
    const shown: { html: string; actions: ModalAction[] }[] = [], played: unknown[] = [];
    const ui = mountCommunityUi({ community: new Community(account), screen: document.getElementById('screen')!, play: l => played.push(l), modal: (html, actions) => shown.push({ html, actions }), closeModal: () => {} });
    return { ui, shown, played };
  }
  const summary = (o = {}) => ({ id: 1, title: 'T', story: 'S', author: 'A', createdAt: 0, plays: 1, completions: 1, ratingAvg: null, ratingCount: 0, myStars: null, mine: false, parts: 1, goals: 1, ...o });
  it('a list reply without a levels array is an error message, not an exception', async () => {
    const s = await setup({ 'GET /api/levels?sort=popular&limit=50': {} });
    await s.ui.show(); await flush();
    expect(document.querySelector('#cm-list')!.textContent).toMatch(/unexpected/);
  });
  it('out-of-range stars and numbers, and markup in numeric fields, are neutralised', async () => {
    const s = await setup({ 'GET /api/levels?sort=popular&limit=50': { levels: [summary({ id: '7"><b>', ratingAvg: 99, ratingCount: '<i>', plays: '<u>x', completions: NaN })] } });
    await s.ui.show(); await flush();
    const html = document.querySelector('#cm-list')!.innerHTML;
    expect(html).not.toContain('<b>'); expect(html).not.toContain('<i>'); expect(html).not.toContain('<u>');
    expect(html).toContain('★★★★★'); expect(html).toContain('data-id="0"');
    const missing = await setup({ 'GET /api/levels?sort=popular&limit=50': { levels: [summary({ ratingAvg: undefined })] } });
    await missing.ui.show(); await flush();
    expect(document.querySelector('#cm-list')!.textContent).toContain('No ratings yet');
  });
  it('a negative average does not throw (repeat(-n))', async () => {
    const s = await setup({ 'GET /api/levels?sort=popular&limit=50': { levels: [summary({ ratingAvg: -3, ratingCount: 1 })] } });
    await s.ui.show(); await flush();
    expect(document.querySelector('#cm-list')!.textContent).toContain('☆☆☆☆☆');
  });
  it('a level whose spec is damaged cannot be played, and one with a good spec can', async () => {
    const bad = await setup({ 'GET /api/levels/5': { level: summary({ id: 5 }), spec: { parts: [{ type: 'bogus' }] }, reviews: [] } });
    await bad.ui.playById(5); await flush();
    expect(bad.played).toHaveLength(0); expect(bad.shown[0].html).toMatch(/damaged/);
    const ok = await setup({ 'GET /api/levels/5': { level: summary({ id: 5, title: 'X'.repeat(90), story: null }), spec: good(), reviews: 'junk' } });
    await ok.ui.playById(5); await flush();
    expect(ok.played).toHaveLength(1);
    expect((ok.played[0] as { title: string }).title).toHaveLength(40);
    await ok.ui.details(5); await flush();
    expect(ok.shown.at(-1)!.html).toContain('No written reviews yet');
  });
});

describe('main: damaged saved state', () => {
  it('a damaged progress record still gives a working level map', async () => {
    for (const bad of ['{"stars":null,"seen":5}', '[1]', '7', '{"stars":{"a":2,"1":"x","2":9},"seen":[1,"z"],"unlockAll":"yes"}', '{nope']) {
      await boot({ ls: { 'hydro.progress': bad } });
      click(q('#nav-levels'));
      expect(shown()).toBe('levels'); expect(qa('.lvl[data-id]').length).toBe(LEVELS.length + 1);
    }
    await boot({ ls: { 'hydro.progress': '{"stars":{"1":9,"2":2},"seen":[1]}' } });
    click(q('#nav-levels'));
    expect(q('#screen-levels h1 small').textContent).toContain('★ 5/');
  });
  it('a damaged editor draft is ignored field by field', async () => {
    await boot({ ls: { 'hydro.board.-1': '{}', 'hydro.draft': JSON.stringify({ title: 5, story: 'ok story', duration: 7, pulse: 'x', editingId: -2, note: '<img src=x onerror=alert(1)>' }) } });
    click(q('#nav-create')); document.querySelectorAll('#modal-root button').forEach(b => (b as HTMLElement).click());
    expect((q('#ed-title') as HTMLInputElement).value).toBe('');
    expect((q('#ed-story') as HTMLInputElement).value).toBe('ok story');
    expect((q('#ed-dur') as HTMLSelectElement).value).toBe('6');
    expect(q('#side').innerHTML).not.toContain('onerror');
    for (const d of ['junk', 'null', '"x"']) { await boot({ ls: { 'hydro.draft': d } }); click(q('#nav-create')); expect(shown()).toBe('game'); }
    await boot({ ls: { 'hydro.board.-1': '{}', 'hydro.draft': JSON.stringify({ title: 'T'.repeat(80), story: 'S', duration: 10, pulse: true, editingId: 0 }) } });
    click(q('#nav-create'));
    expect((q('#ed-title') as HTMLInputElement).value).toHaveLength(40); expect((q('#ed-dur') as HTMLSelectElement).value).toBe('10'); expect((q('#ed-pulse') as HTMLInputElement).checked).toBe(true);
  });
  it('damaged challenge storage shows an empty "My challenges" list instead of breaking the map', async () => {
    await boot({ ls: { 'hydro.custom': JSON.stringify([{ id: 5, title: '<img src=x onerror=alert(1)>', parts: [], wires: [], checks: [], issues: [] }, { id: '"><x>' }]) } });
    click(q('#nav-levels'));
    expect(qa('.lvl[data-cid]')).toHaveLength(1);
    expect(q('#screen-levels').innerHTML).not.toContain('<img src=x');
  });
  it('saving a challenge picks an id that is unused and below the community range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(5_000_000);
    await boot({ ls: { 'hydro.custom': JSON.stringify([{ ...good(), id: 1000 + (5_000_000 % 1_999_000) }]) } });
    click(q('#nav-create'));
    document.querySelectorAll('#modal-root button').forEach(b => (b as HTMLElement).click());
    click(q('#ed-save'));
    const ids = JSON.parse(localStorage.getItem('hydro.custom')!).map((c: { id: number }) => c.id);
    expect(new Set(ids).size).toBe(2); expect(Math.max(...ids)).toBeLessThan(2_000_000);
  });
});
