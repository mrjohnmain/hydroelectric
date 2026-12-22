import { describe, it, expect } from 'vitest';
import { LEVELS, SANDBOX, EDITOR, boardFrom, LIT, DARK, MAXB } from '../src/levels';
import { PARTS, PART_ORDER } from '../src/parts';
import { PART_DOCS, LESSONS } from '../src/docs';
import { Circuit, TestRun } from '../src/circuit';

const play = (l: (typeof LEVELS)[number], parts = l.solution.parts, wires = l.solution.wires) => {
  const run = new TestRun(new Circuit(boardFrom(l, parts, wires)), l.scenario);
  while (!run.done) run.advance(0.1);
  return { ok: l.objectives.every(o => o.test(run.trace)) && run.trace.anyBlown().length === 0, trace: run.trace };
};

describe('levels', () => {
  it('has 21 sequentially numbered levels with text and goals', () => {
    expect(LEVELS.map(l => l.id)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
    for (const l of LEVELS) { expect(l.title && l.story && l.learn && l.emoji).toBeTruthy(); expect(l.objectives.length).toBeGreaterThan(0); }
  });
  for (const l of LEVELS) {
    it(`level ${l.id} (${l.title}): the reference solution passes, decoys and the empty board fail`, () => {
      expect(play(l).ok).toBe(true);
      for (const d of l.decoys ?? []) expect(play(l, d.parts, d.wires).ok, d.why).toBe(false);
      expect(play(l, [], []).ok).toBe(false);
    });
    it(`level ${l.id}: solution only uses inventory parts`, () => {
      for (const p of l.solution.parts) expect(l.inventory.some(i => i.type === p.type && i.variant === p.variant), p.id).toBe(true);
      for (const i of l.inventory) expect(PARTS[i.type].variants[i.variant]).toBeDefined();
    });
  }
  it('sandbox and editor levels are goal-free', () => {
    expect(SANDBOX.sandbox).toBe(true); expect(EDITOR.id).toBe(-1);
    expect(SANDBOX.objectives).toEqual([]);
  });
  it('boardFrom copies parts and numbers the wires', () => {
    const b = boardFrom(LEVELS[0], [], [['pump.0', 'lamp.0']]);
    expect(b.parts.length).toBe(LEVELS[0].fixed.length);
    expect(b.wires[0]).toEqual({ id: 'w0', a: { part: 'pump', term: 0 }, b: { part: 'lamp', term: 0 } });
    expect(b.parts[0]).not.toBe(LEVELS[0].fixed[0]);
  });
  it('brightness thresholds are ordered', () => { expect(DARK).toBeLessThan(LIT); expect(LIT).toBeLessThan(MAXB); });
  it('non-polar parts work whichever way round they are wired', () => {
    const NON = ['resistor', 'rheostat', 'capacitor', 'inductor', 'switch', 'button', 'lamp'];
    for (const l of LEVELS) {
      const ids = new Set([...l.fixed, ...l.solution.parts].filter(p => NON.includes(p.type)).map(p => p.id));
      if (!ids.size) continue;
      const w = l.solution.wires.map(([a, b]) => [a, b].map(e => { const [id, t] = e.split('.'); return ids.has(id) ? `${id}.${1 - +t}` : e; }) as [string, string]);
      expect(play(l, l.solution.parts, w).ok, `level ${l.id}`).toBe(true);
    }
  });
});

describe('documentation', () => {
  it('documents every part with every field', () => {
    for (const t of PART_ORDER) {
      const d = PART_DOCS[t];
      for (const k of ['water', 'elec', 'rule', 'sizes', 'real', 'fun', 'symbol'] as const) expect(d[k], `${t}.${k}`).toBeTruthy();
    }
  });
  it('has lessons', () => { expect(LESSONS.length).toBeGreaterThan(5); for (const l of LESSONS) expect(l.text.length).toBeGreaterThan(40); });
  it('does not teach that resistors "use up" voltage to protect parts', () => {
    const all = JSON.stringify([PART_DOCS, LESSONS, LEVELS.map(l => l.learn + l.story)]);
    expect(all).not.toMatch(/using up/);
  });
});
