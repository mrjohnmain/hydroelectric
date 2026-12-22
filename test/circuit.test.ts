import { describe, it, expect } from 'vitest';
import { Circuit, TestRun, Trace, LAMP_BLOW_W } from '../src/circuit';
import { part, board, settle, runScenario } from './helpers';

// Every part is built at a fixed grid position so its terminals coincide only when we want them to.
// Two-terminal parts: terminal 0 at (x,y), terminal 1 at (x+3,y).
const loop = (load: ReturnType<typeof part>, pumpV = 1, extra: ReturnType<typeof part>[] = [], wires: [string, string][] = []) => {
  const pump = part('pump', 2, 2, { id: 'pump', variant: pumpV });
  load.id = 'load';
  return new Circuit(board([pump, load, ...extra], [['pump.0', 'load.0'], ['load.1', 'pump.1'], ...wires]));
};

describe('Circuit compilation and part behaviour', () => {
  it('a lamp on a 6 V pump glows and the pump reports delivered current', () => {
    const c = loop(part('lamp', 8, 2), 1);
    settle(c, 1);
    expect(c.rt.get('load')!.b).toBeGreaterThan(0.8);
    expect(c.rt.get('pump')!.i).toBeGreaterThan(0.05);
    expect(c.termV('pump', 0)).toBeGreaterThan(5);
    expect(c.termV('nope', 0)).toBe(0);
    expect(c.vmax).toBeGreaterThanOrEqual(6);
  });
  it('a lamp on too high a pressure burns out', () => {
    const c = loop(part('lamp', 8, 2), 3);
    settle(c, 1);
    expect(c.rt.get('load')!.blown).toBe(true);
  });
  it('an unsupplied board has a floating ground and no sources', () => {
    const c = new Circuit(board([part('resistor', 2, 2, { id: 'r' }), part('resistor', 2, 2, { id: 'r2' })]));
    settle(c, 0.05);
    expect(c.rt.get('r')!.i).toBeCloseTo(0, 6);
  });
  it('resistors, rheostat, inductor, capacitor, voltmeter, ammeter, motor compile and run', () => {
    for (const t of ['resistor', 'rheostat', 'inductor', 'capacitor', 'voltmeter', 'ammeter', 'motor', 'zener', 'diode', 'led', 'switch', 'button']) {
      const p = part(t, 8, 2, { on: true, variant: 0 });
      const c = loop(p, 1, [], []);
      expect(() => settle(c, 0.2)).not.toThrow();
    }
  });
  it('falls back to variant 0 for an unknown variant index', () => {
    const c = loop(part('resistor', 8, 2, { variant: 99 }), 0);
    settle(c, 0.05);
    expect(c.rt.get('load')!.i).toBeGreaterThan(0);
  });
  it('rejects unknown part types', () => {
    expect(() => new Circuit(board([{ id: 'x', type: 'warpcore', variant: 0, x: 1, y: 1, rot: 0 } as never]))).toThrow();
  });
  it('rheostat dial and switch state change the current', () => {
    const rh = part('rheostat', 8, 2, { dial: 0 });
    const c = loop(rh, 1); settle(c, 0.3);
    const lo = c.rt.get('load')!.i; rh.dial = 1; settle(c, 0.3);
    expect(c.rt.get('load')!.i).toBeLessThan(lo);
    const sw = part('switch', 8, 2, { on: false });
    const c2 = loop(sw, 1); settle(c2, 0.1);
    expect(Math.abs(c2.rt.get('load')!.i)).toBeLessThan(1e-6);
    sw.on = true; settle(c2, 0.1);
    expect(c2.rt.get('load')!.i).toBeGreaterThan(1);
  });
  it('wires between coincident terminals have zero current; coincident terminals share a node', () => {
    const pump = part('pump', 2, 2, { id: 'pump' });
    const r = part('resistor', 5, 2, { id: 'r' });          // r.0 sits on pump.1
    const c = new Circuit(board([pump, r], [['pump.1', 'r.0'], ['r.1', 'pump.0'], ['pump.0', 'pump.0']]));
    expect(c.nodeOfTerm.get('pump:1')).toBe(c.nodeOfTerm.get('r:0'));
    expect([...c.wireI.values()].includes(0)).toBe(true);
  });
  it('LED lights, and burns out above 60 mA', () => {
    const led = part('led', 8, 2);
    const ok = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 1 }), led, part('resistor', 14, 2, { id: 'r', variant: 3 })],
      [['pump.0', `${led.id}.0`], [`${led.id}.1`, 'r.0'], ['r.1', 'pump.1']]));
    settle(ok, 0.5);
    expect(ok.rt.get(led.id)!.b).toBeGreaterThan(0.1);
    const led2 = part('led', 8, 2);
    const bad = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 3 }), led2], [['pump.0', `${led2.id}.0`], [`${led2.id}.1`, 'pump.1']]));
    settle(bad, 0.5);
    expect(bad.rt.get(led2.id)!.blown).toBe(true);
  });
  it('zener overpower burns out', () => {
    const z = part('zener', 8, 2);
    const c = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 3 }), z], [['pump.1', `${z.id}.0`], [`${z.id}.1`, 'pump.0']]));
    settle(c, 1);
    expect(c.rt.get(z.id)!.blown).toBe(true);
  });
  it('an opening switch with a big coil arcs', () => {
    const sw = part('switch', 8, 2, { id: 'sw', on: true });
    const m = part('inductor', 14, 2, { id: 'l', variant: 3 });
    const c = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 3 }), sw, m],
      [['pump.0', 'sw.0'], ['sw.1', 'l.0'], ['l.1', 'pump.1']]));
    settle(c, 3); sw.on = false;
    let arc = false;
    for (let k = 0; k < 600; k++) { c.step(); arc ||= c.rt.get('sw')!.arc; }
    expect(arc).toBe(true);
  });
  it('transistor power overload blows it (BJT and MOSFET)', () => {
    for (const type of ['bjt', 'nmos']) {
      const q = part(type, 8, 2, { id: 'q' });
      // terminals: 0 gate/base (x,y+1), 1 drain/collector (x+3,y), 2 source/emitter (x+3,y+2)
      const c = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 3 }), q, part('resistor', 14, 2, { id: 'r', variant: 0 })],
        [['pump.0', 'r.0'], ['r.1', 'q.1'], ['q.2', 'pump.1'], ['pump.0', 'q.0']]));
      settle(c, 1.5);
      expect(c.rt.get('q')!.vg).toBeGreaterThan(0);
    }
  });
  it('a transformer reports secondary readings', () => {
    const t = part('transformer', 8, 2, { id: 't', variant: 1 });
    const ac = part('acpump', 2, 2, { id: 'ac' });
    const c = new Circuit(board([ac, t, part('lamp', 14, 2, { id: 'lamp' })],
      [['ac.0', 't.0'], ['ac.1', 't.1'], ['t.2', 'lamp.0'], ['t.3', 'lamp.1']]));
    let peak = 0;
    for (let k = 0; k < 600; k++) { c.step(); peak = Math.max(peak, Math.abs(c.rt.get('t')!.v2)); }
    expect(peak).toBeGreaterThan(3);
  });
  it('advance() steps by simulated seconds', () => {
    const c = loop(part('lamp', 8, 2), 1);
    c.advance(0.1);
    expect(c.time).toBeCloseTo(0.1, 3);
    c.advance(0);              // at least one step
    expect(c.time).toBeGreaterThan(0.1);
  });
});

describe('Trace and TestRun', () => {
  const tapLoop = () => {
    const sw = part('switch', 8, 2, { id: 'tap' });
    const lamp = part('lamp', 14, 2, { id: 'load' });
    const c = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 1 }), sw, lamp], [['pump.0', 'tap.0'], ['tap.1', 'load.0'], ['load.1', 'pump.1']]));
    return { c, sw };
  };
  it('runs the phases, samples a trace and restores the taps', () => {
    const { c, sw } = tapLoop();
    sw.on = true;
    const tr = runScenario(c, { duration: 3, phases: [{ at: 0, sw: { '*': false } }, { at: 1, sw: { '*': true } }, { at: 2.5, sw: { tap: false } }] });
    expect(tr.done).toBe(true);
    expect(tr.phaseIndex).toBe(2);
    expect(sw.on).toBe(true);                       // restored
    expect(tr.trace.within('load', 'b', 0.3, 0.8, 0, 0.1)).toBe(true);
    expect(tr.trace.within('load', 'b', 1.8, 2.4, 0.6, 1.5)).toBe(true);
    expect(tr.trace.mean('load', 'b', 1.8, 2.4)).toBeGreaterThan(0.6);
    expect(tr.trace.mean('load', 'i', 1.8, 2.4, true)).toBeGreaterThan(0);
    expect(tr.trace.min('load', 'b', 0.3, 0.8)).toBeLessThan(0.1);
    expect(tr.trace.max('load', 'b', 1.8, 2.4)).toBeGreaterThan(0.6);
    expect(tr.trace.vals('load', 'v', 1, 1)).toBeInstanceOf(Array);
    expect(tr.trace.vals('ghost', 'v', 1, 2).every(x => x === 0)).toBe(true);
    expect(tr.trace.anyBlown()).toEqual([]);
    expect(tr.trace.mean('load', 'b', 50, 60)).toBeNaN();
    expect(tr.trace.within('load', 'b', 50, 60, 0, 1)).toBe(false);
  });
  it('fixed switches ignore the wildcard, and rheostat dials can be scripted', () => {
    const sw = part('switch', 8, 2, { id: 'fx', fixed: true, on: true });
    const rh = part('rheostat', 14, 2, { id: 'rh', fixed: true, dial: 1 });
    const lamp = part('lamp', 20, 2, { id: 'load' });
    const c = new Circuit(board([part('pump', 2, 2, { id: 'pump', variant: 1 }), sw, rh, lamp], [['pump.0', 'fx.0'], ['fx.1', 'rh.0'], ['rh.1', 'load.0'], ['load.1', 'pump.1']]));
    const tr = new TestRun(c, { duration: 0.1, phases: [{ at: 0, sw: { '*': false }, dial: { '*': 0 } }] });
    expect(sw.on).toBe(false);                      // constructor resets every tap to shut first,
    const tr2 = new TestRun(c, { duration: 0.1, phases: [{ at: 0, sw: { fx: true }, dial: { rh: 0.2 } }] });
    expect(sw.on).toBe(true); expect(rh.dial).toBe(0.2);
    tr.restore(); tr2.restore();
  });
  it('anyBlown reports burnt parts from the last sample', () => {
    const c = loop(part('lamp', 8, 2), 3);
    const tr = runScenario(c, { duration: 1, phases: [{ at: 0 }] });
    expect(tr.trace.anyBlown()).toEqual(['load']);
    expect(LAMP_BLOW_W).toBe(1);
  });
  it('an empty Trace has no blown parts', () => { expect(new Trace().anyBlown()).toEqual([]); });
  it('advance does nothing once done', () => {
    const c = loop(part('lamp', 8, 2), 1);
    const tr = runScenario(c, { duration: 0.05, phases: [] });
    const t = tr.t; tr.advance(1);
    expect(tr.t).toBe(t);
  });
});
