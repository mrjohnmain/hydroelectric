import { describe, it, expect } from 'vitest';
import { watchKey, buildScenario, recordChecks, specToLevel, selfTest, loadCustom, saveCustom, encodeSpec, decodeSpec, CustomSpec } from '../src/custom';
import { part, wire } from './helpers';

/** pump -> tap -> lamp, lamp is the goal and locked, tap handed to the player */
const spec = (over: Partial<CustomSpec> = {}): CustomSpec => {
  const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('switch', 8, 2, { id: 'tap', give: true }), part('lamp', 14, 2, { id: 'lamp', watch: true })];
  const wires = [wire('pump.0', 'tap.0'), wire('tap.1', 'lamp.0'), wire('lamp.1', 'pump.1')];
  return { id: 1234, title: 'Mine', story: 'Do it', duration: 4, pulse: true, parts, wires, checks: [], ...over };
};

describe('custom challenges', () => {
  it('chooses what to watch per part type', () => {
    expect(watchKey('pump')).toBeNull(); expect(watchKey('acpump')).toBeNull(); expect(watchKey('switch')).toBeNull(); expect(watchKey('button')).toBeNull();
    expect(watchKey('lamp')).toBe('b'); expect(watchKey('led')).toBe('b');
    expect(watchKey('voltmeter')).toBe('v'); expect(watchKey('capacitor')).toBe('v');
    expect(watchKey('resistor')).toBe('i');
  });
  it('builds pulsed and steady scenarios', () => {
    const p = [part('switch', 1, 1, { id: 'a' }), part('button', 1, 1, { id: 'b' })];
    expect(buildScenario(p, 10, true).phases.map(x => x.at)).toEqual([0, 2.5, 6.5]);
    expect(buildScenario(p, 10, false).phases).toEqual([{ at: 0, sw: { '*': true, a: true, b: true } }]);
  });
  it('refuses to record without a goal, or with a goal handed to the player', () => {
    expect(recordChecks({ ...spec(), parts: spec().parts.map(p => ({ ...p, watch: false })) }).error).toMatch(/goal/);
    expect(recordChecks({ ...spec(), parts: spec().parts.map(p => (p.id === 'lamp' ? { ...p, give: true } : p)) }).error).toMatch(/locked/);
  });
  it('records checks from the author’s circuit, turns them into a level, and the solution passes its own goals', () => {
    const s = spec(); const rec = recordChecks(s);
    expect(rec.error).toBeUndefined(); expect(rec.checks.length).toBe(3); expect(rec.blown).toEqual([]);
    s.checks = rec.checks;
    const lv = specToLevel(s);
    expect(lv.custom).toBe(true); expect(lv.fixed.map(p => p.id).sort()).toEqual(['lamp', 'pump']);
    expect(lv.inventory).toEqual([{ type: 'switch', variant: 0, n: 1 }]);
    expect(lv.objectives.length).toBe(3);
    expect(selfTest(lv)).toBe(true);
    expect(lv.solution.parts[0].give).toBeUndefined();
  });
  it('records different goal kinds and non-pulsed runs', () => {
    const parts = [part('pump', 2, 2, { id: 'pump', variant: 1 }), part('resistor', 8, 2, { id: 'r', variant: 3, watch: true }), part('capacitor', 14, 2, { id: 'c', watch: true }),
      part('resistor', 8, 6, { id: 'r2', variant: 3, watch: true }), part('led', 14, 6, { id: 'dead', watch: true })];
    const wires = [wire('pump.0', 'r.0'), wire('r.1', 'c.0'), wire('c.1', 'pump.1')];
    const rec = recordChecks({ parts, wires, duration: 6, pulse: false }, 2);
    expect(rec.checks.some(c => c.key === 'i')).toBe(true);
    expect(rec.checks.some(c => c.key === 'v')).toBe(true);
    expect(rec.checks.some(c => /is dark/.test(c.text))).toBe(true);
    expect(rec.checks.some(c => /Resistor.* 1|Constriction 1/.test(c.text) || /Constriction/.test(c.text))).toBe(true);
    const lv = specToLevel({ id: 1, title: '', story: '', duration: 6, pulse: false, parts, wires, checks: rec.checks });
    expect(lv.title).toBe('My challenge'); expect(lv.story).toMatch(/Someone made/); expect(lv.newParts.length).toBeGreaterThan(0);
    const many = specToLevel({ id: 1, title: 'x', story: 'y', duration: 6, pulse: false, parts: [...parts, part('inductor', 1, 1), part('zener', 1, 1)], wires, checks: [] });
    expect(many.newParts).toEqual([]);
  });
  it('reports parts that burn out in the author’s circuit', () => {
    const parts = [part('pump', 2, 2, { id: 'pump', variant: 3 }), part('lamp', 8, 2, { id: 'lamp', watch: true })];
    const rec = recordChecks({ parts, wires: [wire('pump.0', 'lamp.0'), wire('lamp.1', 'pump.1')], duration: 3, pulse: false });
    expect(rec.blown).toEqual(['lamp']);
  });
  it('selfTest fails for an unsolvable level', () => {
    const s = spec(); s.checks = recordChecks(s).checks;
    const lv = specToLevel(s); lv.solution.parts = [];
    expect(selfTest(lv)).toBe(false);
  });
  it('stores specs in localStorage and survives corrupt data', () => {
    expect(loadCustom()).toEqual([]);
    saveCustom([spec()]); expect(loadCustom()[0].title).toBe('Mine');
    localStorage.setItem('hydro.custom', '{oops'); expect(loadCustom()).toEqual([]);
    const orig = Storage.prototype.setItem;
    localStorage.setItem = () => { throw new Error('full'); };
    expect(() => saveCustom([spec()])).not.toThrow();
    localStorage.setItem = orig;
  });
  it('round-trips share codes (unicode too) and rejects bad ones', () => {
    const s = spec({ title: 'Ünïcødé ⚡' }); s.checks = recordChecks(s).checks;
    const back = decodeSpec(` ${encodeSpec(s)} `)!;
    expect(back.title).toBe('Ünïcødé ⚡'); expect(back.id).toBeGreaterThanOrEqual(1000); expect(back.parts.length).toBe(3);
    expect(decodeSpec('not base64!!')).toBeNull();
    expect(decodeSpec(btoa('{"parts":1}'))).toBeNull();
    expect(decodeSpec(encodeSpec({ ...s, parts: [{ ...s.parts[0], type: 'warp' }] }))).toBeNull();
  });
});
