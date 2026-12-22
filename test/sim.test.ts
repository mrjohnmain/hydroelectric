import { describe, it, expect } from 'vitest';
import { Sim, makeElem } from '../src/sim';

const run = (sim: Sim, secs: number, dt = 0.002) => { for (let t = 0; t < secs; t += dt) sim.step(dt); };

describe('Sim (MNA)', () => {
  it('solves a resistor divider', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 100), makeElem('R', 2, 0, 100)];
    e[0].wave = () => 10;
    const s = new Sim(3, e); run(s, 0.01);
    expect(s.nodeV[2]).toBeCloseTo(5, 3);
    expect(e[1].i).toBeCloseTo(0.05, 4);
  });
  it('charges a capacitor with time constant RC', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 1000), makeElem('C', 2, 0, 1e-3)];
    e[0].wave = () => 5;
    const s = new Sim(3, e); run(s, 1);
    expect(s.nodeV[2]).toBeCloseTo(5 * (1 - Math.exp(-1)), 1);
  });
  it('builds up current in an inductor with time constant L/R', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('L', 1, 2, 1, 0), makeElem('R', 2, 0, 10)];
    e[0].wave = () => 10;
    const s = new Sim(3, e); run(s, 0.5);
    expect(e[1].i).toBeCloseTo(1 * (1 - Math.exp(-5)), 1);
  });
  it('diode conducts forwards (~0.7 V) and blocks backwards', () => {
    const fwd = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 1000), makeElem('D', 2, 0, 0.026, 1e-14)];
    fwd[0].wave = () => 5; const s = new Sim(3, fwd); run(s, 0.05);
    expect(s.nodeV[2]).toBeGreaterThan(0.55); expect(s.nodeV[2]).toBeLessThan(0.85);
    const rev = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 1000), makeElem('D', 2, 0, 0.026, 1e-14)];
    rev[0].wave = () => -5; const s2 = new Sim(3, rev); run(s2, 0.05);
    expect(Math.abs(rev[2].i)).toBeLessThan(1e-6);
  });
  it('zener clamps in reverse', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('R', 1, 2, 100), makeElem('Z', 0, 2, 5.1, 1e-4)];
    e[0].wave = () => 12; const s = new Sim(3, e); run(s, 0.05);
    expect(s.nodeV[2]).toBeGreaterThan(4.5); expect(s.nodeV[2]).toBeLessThan(6);
  });
  it('MOSFET switches on above threshold', () => {
    const mk = (vg: number) => {
      const e = [makeElem('V', 1, 0, 0), makeElem('V', 3, 0, 0), makeElem('R', 1, 2, 100), makeElem('M', 2, 0, 0.5, 2, { g: 3 })];
      e[0].wave = () => 10; e[1].wave = () => vg; const s = new Sim(4, e); run(s, 0.05); return s.nodeV[2];
    };
    expect(mk(0)).toBeGreaterThan(9); expect(mk(5)).toBeLessThan(5);
  });
  it('NPN BJT amplifies base current', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('V', 4, 0, 0), makeElem('R', 4, 3, 10000), makeElem('R', 1, 2, 100), makeElem('Q', 2, 0, 100, 0, { g: 3 })];
    e[0].wave = () => 10; e[1].wave = () => 5; const s = new Sim(5, e); run(s, 0.05);
    expect(e[4].i).toBeGreaterThan(0.01);
  });
  it('transformer scales an AC voltage by its turns ratio', () => {
    const e = [makeElem('V', 1, 0, 0), makeElem('T', 1, 0, 100, 0, { g: 2, h: 0, ratio: 0.5, r2: 1 }), makeElem('R', 2, 0, 1000)];
    let t = 0; e[0].wave = () => 10 * Math.sin(2 * Math.PI * 5 * t);
    const s = new Sim(3, e); let peak = 0;
    for (; t < 1; t += 0.002) { s.step(0.002); peak = Math.max(peak, Math.abs(s.nodeV[2])); }
    expect(peak).toBeGreaterThan(3.5); expect(peak).toBeLessThan(6);
  });
  it('removed (off) elements carry no current', () => {
    for (const [kind, extra, p, q] of [['D', {}, 0.026, 1e-14], ['Z', {}, 5.1, 1e-4], ['M', { g: 1 }, 0.5, 2], ['Q', { g: 1 }, 100, 0]] as const) {
      const e = [makeElem('V', 1, 0, 0), makeElem(kind, 1, 0, p, q, { ...extra, off: true })];
      e[0].wave = () => 5; const s = new Sim(2, e); run(s, 0.01);
      expect(e[1].i).toBe(0);
    }
  });
});
