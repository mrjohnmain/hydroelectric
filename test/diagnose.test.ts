import { describe, it, expect } from 'vitest';
import { diagnose } from '../src/diagnose';
import { part, board } from './helpers';

describe('diagnose', () => {
  it('finds connectors with no pipe', () => {
    const d = diagnose(board([part('pump', 2, 2, { id: 'pump' }), part('lamp', 8, 2, { id: 'lamp' }), part('resistor', 14, 2, { id: 'r' })], [['pump.0', 'lamp.0']]));
    expect(d.open.has('pump:1')).toBe(true); expect(d.open.has('lamp:1')).toBe(true); expect(d.open.has('pump:0')).toBe(false);
    expect(d.messages.some(m => /Lamp has a connector with no pipe/.test(m))).toBe(true);
    expect(d.messages.some(m => /Constriction has no pipes at all/.test(m))).toBe(true);
    const three = diagnose(board([part('bjt', 2, 2, { id: 'q' })], [])).messages[0];
    expect(three).toMatch(/no pipes at all/);
    expect(diagnose(board([part('transformer', 2, 2, { id: 't' })], [['t.0', 't.1']])).messages[0]).toMatch(/2 connectors with no pipe/);
  });
  it('counts connectors that share a grid point as joined', () => {
    const d = diagnose(board([part('pump', 2, 2, { id: 'pump' }), part('resistor', 5, 2, { id: 'r' })], [['r.1', 'pump.0']]));
    expect(d.open.size).toBe(0);
  });
  it('flags a pump joined straight to itself', () => {
    const d = diagnose(board([part('pump', 2, 2, { id: 'pump' })], [['pump.0', 'pump.1']]));
    expect(d.messages.some(m => /joined straight together/.test(m))).toBe(true);
  });
  it('flags diodes and LEDs fitted backwards (but not ones fitted correctly)', () => {
    const mk = (type: string, back: boolean) => diagnose(board([part('pump', 2, 2, { id: 'pump' }), part(type, 8, 2, { id: 'd' }), part('resistor', 14, 2, { id: 'r', variant: 3 })],
      back ? [['pump.0', 'd.1'], ['d.0', 'r.0'], ['r.1', 'pump.1']] : [['pump.0', 'd.0'], ['d.1', 'r.0'], ['r.1', 'pump.1']]));
    for (const t of ['diode', 'led']) {
      expect(mk(t, true).messages.some(m => /backwards/.test(m))).toBe(true);
      expect(mk(t, false).messages).toEqual([]);
    }
  });
  it('is best-effort: a broken board does not throw', () => {
    expect(() => diagnose({ parts: [{ id: 'x', type: 'pump', variant: 0, x: 1, y: 1, rot: 0 }], wires: [{ id: 'w', a: { part: 'x', term: 0 }, b: { part: 'x', term: 1 } }] })).not.toThrow();
  });
});
