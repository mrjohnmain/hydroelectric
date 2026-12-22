import { describe, it, expect } from 'vitest';
import { designators, drawSchematic } from '../src/schematic';
import { PART_ORDER } from '../src/parts';
import { Circuit } from '../src/circuit';
import { part, board } from './helpers';

const canvas = (w = 340) => { const c = document.createElement('canvas'); Object.defineProperty(c, 'clientWidth', { value: w, configurable: true }); return c; };

describe('schematic', () => {
  it('numbers parts per type (BT1, R1, R2, …)', () => {
    const d = designators(board([part('pump', 1, 1, { id: 'a' }), part('resistor', 1, 1, { id: 'b' }), part('resistor', 1, 1, { id: 'c' }), part('nmos', 1, 1, { id: 'd' })]));
    expect([...d.values()]).toEqual(['BT1', 'R1', 'R2', 'Q1']);
  });
  it('says so when the board is empty', () => {
    const c = canvas();
    drawSchematic(c, board([]), new Circuit(board([])));
    expect(c.height).toBeGreaterThan(0);
    drawSchematic(canvas(0), board([]), new Circuit(board([])));
  });
  it('draws every symbol, rotated, with the part running or burnt out, and sizes the canvas to fit', () => {
    for (const rot of [0, 1, 2, 3]) {
      const parts = PART_ORDER.map((t, k) => part(t, 2 + (k % 6) * 4, 1 + Math.floor(k / 6) * 4, { id: 'p' + k, rot, on: k % 2 === 0, variant: 0 }));
      const wires: [string, string][] = [['p0.0', 'p2.0'], ['p2.1', 'p3.0'], ['p3.1', 'p4.0'], ['p4.1', 'p0.1'], ['p6.0', 'p6.1']];
      const b = board(parts, wires); const c = new Circuit(b); c.advance(0.2);
      const cv = canvas(300);
      drawSchematic(cv, b, c);
      for (const rt of c.rt.values()) { rt.i = 0.05; rt.b = 1; rt.v = 3; rt.blown = rot % 2 === 0; }
      drawSchematic(cv, b, c);
      expect(cv.height).toBeGreaterThanOrEqual(110);
    }
  });
  it('draws tall boards (height capped) and junction dots / open ends', () => {
    const parts = [part('pump', 2, 1, { id: 'a' }), part('resistor', 8, 1, { id: 'b' }), part('resistor', 8, 12, { id: 'c', rot: 1 }), part('lamp', 2, 8, { id: 'd' })];
    const b = board(parts, [['a.0', 'b.0'], ['a.0', 'c.0'], ['a.0', 'd.0'], ['b.1', 'c.1'], ['d.1', 'a.1']]);
    const c = new Circuit(b);
    const cv = canvas(120); drawSchematic(cv, b, c);
    expect(cv.height).toBeLessThanOrEqual(560);
  });
  it('uses a default width when the canvas has no layout yet', () => {
    const cv = document.createElement('canvas');
    const b = board([part('pump', 2, 2, { id: 'a' })]);
    drawSchematic(cv, b, new Circuit(b));
    expect(cv.width).toBeGreaterThan(0);
  });
});
