import { describe, it, expect } from 'vitest';
import { PARTS, PART_ORDER, fmtSI, rotPt, termWorld, sizeFrac, partBounds, partFits, normPath, wirePath, COLS, ROWS } from '../src/parts';
import { part } from './helpers';

describe('parts geometry and formatting', () => {
  it('formats SI units', () => {
    expect(fmtSI(0, 'A')).toBe('0 A');
    expect(fmtSI(1500, 'Ω')).toBe('1.5 kΩ');
    expect(fmtSI(2.5e6, 'Ω')).toBe('2.5 MΩ');
    expect(fmtSI(0.02, 'A')).toBe('20 mA');
    expect(fmtSI(4.7e-5, 'F')).toBe('47 µF');
    expect(fmtSI(3e-9, 'A')).toBe('3 nA');
    expect(fmtSI(-0.5, 'A', 2)).toBe('-500 mA');
    expect(fmtSI(12, 'V')).toBe('12 V');
    expect(fmtSI(1e-13, 'A')).toMatch(/e-/);
  });
  it('rotates points in quarter turns', () => {
    expect(rotPt(1, 2, 0)).toEqual([1, 2]);
    expect(rotPt(1, 2, 1)).toEqual([-2, 1]);
    expect(rotPt(1, 2, 2)).toEqual([-1, -2]);
    expect(rotPt(1, 2, 3)).toEqual([2, -1]);
    expect(rotPt(1, 2, -1)).toEqual([2, -1]);
    expect(rotPt(1, 2, 4)).toEqual([1, 2]);
  });
  it('every part in PART_ORDER is defined, with terminals inside its bounds', () => {
    expect(PART_ORDER.length).toBe(Object.keys(PARTS).length);
    for (const t of PART_ORDER) {
      const d = PARTS[t];
      expect(d.variants.length).toBeGreaterThan(0);
      for (const tm of d.terms) { expect(tm.x).toBeGreaterThanOrEqual(d.bounds.x0); expect(tm.x).toBeLessThanOrEqual(d.bounds.x1); }
    }
  });
  it('places terminals, bounds and fit checks', () => {
    const p = part('resistor', 4, 4, { rot: 1 });
    expect(termWorld(p, 1)).toEqual({ x: 4, y: 7 });
    const b = partBounds(p);
    expect(b.x0).toBeLessThan(b.x1); expect(b.y0).toBeLessThan(b.y1);
    expect(partFits(p)).toBe(true);
    expect(partFits(part('resistor', COLS - 1, 4))).toBe(false);
    expect(partFits(part('resistor', 0, 4))).toBe(false);
    expect(partFits(part('resistor', 3, ROWS))).toBe(false);
    expect(partFits(part('resistor', 3, 0))).toBe(false);
  });
  it('sizeFrac spans the variants', () => {
    expect(sizeFrac(part('lamp', 1, 1))).toBe(0.5);
    expect(sizeFrac(part('resistor', 1, 1, { variant: 0 }))).toBe(0);
    expect(sizeFrac(part('resistor', 1, 1, { variant: PARTS.resistor.variants.length - 1 }))).toBe(1);
  });
  it('normPath keeps only horizontal/vertical, drops duplicates and collinear points', () => {
    expect(normPath([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 3, y: 0 }, { x: 5, y: 0 }])).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
    const diag = normPath([{ x: 0, y: 0 }, { x: 3, y: 4 }]);
    for (let i = 1; i < diag.length; i++) expect(diag[i].x === diag[i - 1].x || diag[i].y === diag[i - 1].y).toBe(true);
    expect(normPath([{ x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }]);
  });
  it('wirePath makes an L-shaped route, with a flip option', () => {
    expect(wirePath({ x: 0, y: 0 }, { x: 4, y: 0 }, false)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 0 }]);
    expect(wirePath({ x: 0, y: 0 }, { x: 4, y: 3 }, false)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }]);
    expect(wirePath({ x: 0, y: 0 }, { x: 4, y: 3 }, true)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 3 }, { x: 4, y: 3 }]);
  });
});
