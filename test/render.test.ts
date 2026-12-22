import { describe, it, expect } from 'vitest';
import { newView, pressureColor, routeOf, effectiveFlip, flowSpeed, drawBackground, drawWire, wireSegmentAt, wireDistance, drawPart, pill, drawTerminals, renderIcon, NAVY, View } from '../src/render';
import { PARTS, PART_ORDER } from '../src/parts';
import { Circuit } from '../src/circuit';
import { fakeContext } from './setup';
import { part, board, wire } from './helpers';

const ctx = fakeContext();

describe('colour and flow helpers', () => {
  it('maps pressure to the ground-blue / purple / pink / below-ground-green scale', () => {
    expect(pressureColor(0, 6)).toBe('rgb(56,189,248)');
    expect(pressureColor(6, 6)).toBe('rgb(255,94,126)');
    expect(pressureColor(3, 6)).toBe('rgb(167,139,250)');
    expect(pressureColor(-6, 6)).toBe('rgb(52,211,153)');
    expect(pressureColor(60, 6)).toBe(pressureColor(6, 6));
    expect(pressureColor(1.5, 6)).not.toBe(pressureColor(4.5, 6));
  });
  it('droplet speed grows with current, is signed and clamped', () => {
    expect(flowSpeed(0)).toBe(0); expect(flowSpeed(1e-6)).toBe(0);
    expect(flowSpeed(0.01)).toBeGreaterThan(14); expect(flowSpeed(-0.01)).toBeLessThan(-14);
    expect(flowSpeed(100)).toBe(260);
    expect(NAVY).toMatch(/^#/);
  });
});

describe('pipe routing', () => {
  const two = () => [part('pump', 2, 2, { id: 'a' }), part('lamp', 10, 7, { id: 'b' })];
  it('uses stored points when present, the flip flag when set, else avoids parts', () => {
    const b = board(two());
    const w = wire('a.0', 'b.0');
    const auto = routeOf(b, w);
    expect(auto.length).toBe(3);
    expect(routeOf(b, { ...w, pts: [] }).length).toBeGreaterThanOrEqual(2);
    expect(routeOf(b, { ...w, pts: [{ x: 2, y: 9 }] })[1]).toEqual({ x: 2, y: 9 });
    expect(routeOf(b, { ...w, flip: true })[1].x).toBe(2);
    expect(routeOf(b, { ...w, flip: false })[1].y).toBe(2);
    expect(effectiveFlip(b, { ...w, flip: true })).toBe(true);
    expect(effectiveFlip(b, { ...w, flip: false })).toBe(false);
    expect(effectiveFlip(board([part('pump', 2, 2, { id: 'a' }), part('lamp', 8, 2, { id: 'b' })]), wire('a.1', 'b.0'))).toBe(false);
  });
  it('chooses the bend that crosses fewer parts', () => {
    const b = board([part('pump', 2, 2, { id: 'a' }), part('lamp', 10, 7, { id: 'b' }), part('resistor', 2, 6, { id: 'blk' })]);
    const r = routeOf(b, wire('a.0', 'b.0'));
    expect(r[1].y).toBe(2);   // vertical-first would cut through the resistor
  });
  it('measures distance and segment under a point', () => {
    const b = board([part('pump', 2, 2, { id: 'a' }), part('lamp', 8, 2, { id: 'b' })]);
    const w = wire('a.1', 'b.0');
    expect(wireDistance(b, w, 200, 80)).toBeLessThan(1);
    expect(wireDistance(b, w, 200, 120)).toBeCloseTo(40, 0);
    const s = wireSegmentAt(b, w, 200, 80);
    expect(s.horiz).toBe(true); expect(s.dist).toBeLessThan(1); expect(s.k).toBe(0);
    const w2 = wire('a.0', 'b.1');
    expect(wireSegmentAt(b, w2, 5 * 40, 4 * 40 + 10).k).toBeGreaterThanOrEqual(0);
    // zero-length route (both ends at one spot)
    const z = board([part('resistor', 2, 2, { id: 'a' }), part('resistor', 5, 2, { id: 'b' })]);
    const zw = wire('a.1', 'b.0');
    expect(wireDistance(z, zw, 200, 80)).toBe(0);
    expect(wireSegmentAt(z, zw, 200, 80).dist).toBe(0);
  });
});

describe('drawing', () => {
  const live = () => {
    const parts = [part('pump', 2, 2, { id: 'a' }), part('lamp', 10, 2, { id: 'b' })];
    const b = board(parts, [['a.0', 'b.0'], ['b.1', 'a.1']]);
    const c = new Circuit(b); c.advance(0.3);
    const view: View = newView(); view.circuit = c;
    return { b, c, view };
  };
  it('draws the background, pipes in every state, terminals and pills', () => {
    const { b, view } = live();
    drawBackground(ctx);
    for (const st of ['normal', 'hover', 'selected'] as const) for (const w of b.wires) drawWire(ctx, b, w, view, st, 0.1);
    drawWire(ctx, b, b.wires[0], newView(), 'normal', 0.1);                      // no circuit yet
    const same = board([part('resistor', 2, 2, { id: 'a' }), part('resistor', 2, 2, { id: 'b' })]);
    drawWire(ctx, same, wire('a.0', 'b.0'), newView(), 'normal', 0);              // zero-length pipe
    { const zw = { ...wire('a.0', 'b.0'), pts: [] }, zc = new Circuit(same), zv = newView(); zv.circuit = zc; zc.wireI.set(zw.id, 0.05); drawWire(ctx, same, zw, zv, 'normal', 0); }  // ...with water in it
    drawWire(ctx, b, { ...b.wires[0], pts: [{ x: 2, y: 5 }, { x: 10, y: 5 }] }, view, 'normal', 0.5);
    drawTerminals(ctx, b);
    drawTerminals(ctx, b, { part: 'a', term: 0 }, new Set(['a:1', 'b:0']), 1000);
    drawTerminals(ctx, board([part('resistor', 2, 2, { id: 'a' }), part('resistor', 5, 2, { id: 'b' })]), null, new Set(['a:0', 'a:1']), 5);
    pill(ctx, 'hello', 10, 10); pill(ctx, 'x', 1, 1, '#f00', '#fff');
    expect(view.phase.size).toBeGreaterThan(0);
  });
  it('drops flowing water along the pipe in both directions', () => {
    const { b, c, view } = live();
    const id = b.wires[0].id;
    c.wireI.set(id, 0.05); drawWire(ctx, b, b.wires[0], view, 'normal', 1);
    c.wireI.set(id, -0.05); drawWire(ctx, b, b.wires[0], view, 'normal', 3);
    c.wireI.set(id, -0.05); view.phase.set(id, -500); drawWire(ctx, b, b.wires[0], view, 'normal', 0);
    expect(view.phase.get(id)).toBeDefined();
  });

  const states: Record<string, (c: Circuit, p: ReturnType<typeof part>) => void> = {
    idle: () => {},
    flowing: (c, p) => { const r = c.rt.get(p.id)!; r.i = 0.03; r.v = 3; r.b = 1; r.vg = 3; r.v2 = 2; r.i2 = 0.01; r.spin = 1; },
    strong: (c, p) => { const r = c.rt.get(p.id)!; r.i = -0.4; r.v = -9; r.b = 1.5; r.vg = 0.7; r.heat = 0.2; r.arc = true; },
    blown: (c, p) => { const r = c.rt.get(p.id)!; r.blown = true; r.i = 0; r.b = 0; },
    tiny: (c, p) => { const r = c.rt.get(p.id)!; r.i = 1e-9; r.v = 1e-4; r.b = 0.05; },
  };
  for (const type of PART_ORDER) {
    it(`draws ${type} in every variant, rotation and state`, () => {
      for (let variant = 0; variant < PARTS[type].variants.length; variant++) for (let rot = 0; rot < 4; rot++) for (const [name, set] of Object.entries(states)) {
        const p = part(type, 6, 4, { id: 'p', variant, rot, on: variant % 2 === 0, dial: 0.3 });
        const c = new Circuit(board([p]));
        set(c, p);
        const view = newView(); view.circuit = c; view.time = rot + variant;
        drawPart(ctx, p, view, 0.016, { selected: name === 'idle', hover: name === 'flowing' });
        drawPart(ctx, p, view, 0.016, { alpha: 0.5, ghostOk: name === 'idle' });
        drawPart(ctx, p, view, 0.016, { hideReadouts: true });
        drawPart(ctx, p, newView(), 0.016);
        drawPart(ctx, { ...p, on: !p.on }, view, 0.5);
      }
      expect(true).toBe(true);
    });
  }
  it('labels reflect part state', () => {
    const calls: string[] = [];
    const spy = new Proxy(fakeContext(), { get(t, k: string) { if (k === 'fillText') return (s: string) => calls.push(s); return (t as never)[k]; }, set(t, k: string, v: unknown) { (t as unknown as Record<string, unknown>)[k] = v; return true; } });
    const mk = (type: string, rtSet: (r: ReturnType<Circuit['rt']['get']>) => void, o = {}) => {
      const p = part(type, 6, 4, { id: 'p', ...o }); const c = new Circuit(board([p])); rtSet(c.rt.get('p')!); const v = newView(); v.circuit = c; drawPart(spy, p, v, 0);
    };
    mk('voltmeter', r => { r!.v = -3; });
    mk('ammeter', r => { r!.i = 0.012; });
    mk('switch', () => {}, { on: true }); mk('switch', () => {}, { on: false }); mk('button', () => {}, { on: true }); mk('button', () => {}, { on: false });
    mk('rheostat', () => {}, { dial: 1 });
    mk('lamp', r => { r!.blown = true; });
    expect(calls.join('|')).toMatch(/−3\.00 V/);
    expect(calls.join('|')).toMatch(/12 mA/);
    expect(calls.join('|')).toMatch(/OPEN TAP/);
    expect(calls.join('|')).toMatch(/SHUT/);
    expect(calls.join('|')).toMatch(/PRESSED/);
    expect(calls.join('|')).toMatch(/press me/);
    expect(calls.join('|')).toMatch(/500 Ω/);
    expect(calls.join('|')).toMatch(/BURNT OUT/);
  });
  it('labels polar parts (in/out, +/−, B/C/E, G/D/S) but not symmetric ones', () => {
    const calls: string[] = [];
    const spy = new Proxy(fakeContext(), { get(t, k: string) { if (k === 'fillText') return (s: string) => calls.push(s); return (t as never)[k]; }, set(t, k: string, v: unknown) { (t as unknown as Record<string, unknown>)[k] = v; return true; } });
    const label = (type: string, rot = 0) => { calls.length = 0; drawPart(spy, part(type, 6, 4, { id: 'p', rot }), newView(), 0); return calls.join(''); };
    expect(label('diode')).toMatch(/in.*out|out.*in/);
    expect(label('led', 1)).toMatch(/in/);
    expect(label('bjt')).toMatch(/B/); expect(label('bjt')).toMatch(/C/); expect(label('bjt')).toMatch(/E/);
    expect(label('nmos')).toMatch(/G/);
    expect(label('voltmeter')).toMatch(/\+/);
    expect(label('pump')).toMatch(/\+/);
    expect(label('resistor')).not.toMatch(/in|out/);
  });
  it('renders tray icons', () => {
    for (const t of PART_ORDER) { const cv = renderIcon(t, 0); expect(cv.style.width).toBe('96px'); }
    expect(renderIcon('lamp', 0, 50, 30).style.height).toBe('30px');
  });
});
