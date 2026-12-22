import { describe, it, expect } from 'vitest';
import levelsConfig from '../config/levels.json';
import partsConfig from '../config/parts.json';
import lessons from '../config/lessons.json';
import { LEVELS, SANDBOX, EDITOR, buildTest, buildLevel, OBJECTIVE_KINDS, ObjectiveSpec, LevelConfig } from '../src/levels';
import { PARTS, PART_ORDER } from '../src/parts';
import { PART_DOCS, LESSONS } from '../src/docs';

const cfgLevels = levelsConfig.levels as unknown as LevelConfig[];
const place = (l: LevelConfig) => [...(l.fixed ?? []), ...(l.solution?.parts ?? []), ...(l.decoys ?? []).flatMap(d => d.parts)];

describe('config/levels.json', () => {
  it('every entry becomes a level, numbered 1..N in order', () => {
    expect(LEVELS).toHaveLength(cfgLevels.length);
    expect(LEVELS.map(l => l.id)).toEqual(cfgLevels.map((_, i) => i + 1));
    expect(SANDBOX.sandbox).toBe(true); expect(EDITOR.id).toBe(-1);
  });
  it('only uses known parts, sizes and goal kinds, and every wire names a real connector', () => {
    for (const l of cfgLevels) {
      for (const p of place(l)) { expect(PARTS[p.type], `${l.title}: ${p.type}`).toBeTruthy(); expect(p.variant ?? 0, `${l.title}: ${p.type} size`).toBeLessThan(PARTS[p.type].variants.length); }
      for (const i of l.inventory ?? []) expect(i.variant).toBeLessThan(PARTS[i.type].variants.length);
      for (const t of l.newParts ?? []) expect(PARTS[t]).toBeTruthy();
      for (const o of l.objectives) { expect(OBJECTIVE_KINDS as readonly string[]).toContain(o.kind); expect(o.text, l.title).toBeTruthy(); }
      const ids = new Set([...(l.fixed ?? []).map(p => p.id), ...(l.solution?.parts ?? []).map(p => p.id)]);
      for (const [a, b] of [...(l.solution?.wires ?? []), ...(l.decoys ?? []).flatMap(d => d.wires)]) for (const end of [a, b]) {
        const [id, term] = end.split('.'); const part = [...place(l)].find(p => p.id === id);
        expect(part, `${l.title}: ${end}`).toBeTruthy(); expect(+term).toBeLessThan(PARTS[part!.type].terms.length); void ids;
      }
    }
  });
  it('titles and stories are filled in', () => { for (const l of LEVELS) { expect(l.title.length).toBeGreaterThan(1); expect(l.story.length).toBeGreaterThan(20); expect(l.learn.length).toBeGreaterThan(20); } });
  it('rejects an unknown goal kind with a helpful message', () => {
    expect(() => buildTest({ kind: 'nope' } as ObjectiveSpec)).toThrow(/unknown goal kind "nope".*within/);
  });
  it('fills in defaults for sparse levels and goals without text', () => {
    const l = buildLevel({ id: 99, title: 'T', emoji: '🧪', story: 's', learn: 'l', objectives: [{ kind: 'oneWay', id: 'x', t0: 0, t1: 1 }] } as unknown as LevelConfig);
    expect(l.fixed).toEqual([]); expect(l.inventory).toEqual([]); expect(l.newParts).toEqual([]); expect(l.scenario).toEqual({ duration: 0, phases: [] }); expect(l.solution).toEqual({ parts: [], wires: [] });
    expect(l.objectives[0].text).toBe('');
  });
});

describe('config/parts.json and lessons.json', () => {
  it('lists every part once, with names, wording and a symbol', () => {
    expect(PART_ORDER).toEqual(partsConfig.order); expect(new Set(PART_ORDER).size).toBe(PART_ORDER.length);
    expect(Object.keys(partsConfig.parts).sort()).toEqual([...PART_ORDER].sort());
    for (const t of PART_ORDER) {
      const p = PARTS[t]; expect(p.type).toBe(t);
      for (const f of ['name', 'elec', 'tray', 'color'] as const) expect(p[f], `${t}.${f}`).toBeTruthy();
      expect(p.terms.length).toBeGreaterThanOrEqual(2); expect(p.variants.length).toBeGreaterThan(0);
      for (const f of ['water', 'elec', 'rule', 'sizes', 'real', 'fun', 'symbol'] as const) expect(PART_DOCS[t][f], `${t} docs.${f}`).toBeTruthy();
    }
  });
  it('a missing definition is reported clearly', async () => {
    const { vi } = await import('vitest');
    vi.resetModules(); vi.doMock('../config/parts.json', () => ({ default: { order: ['ghost'], parts: {} } }));
    await expect(import('../src/parts')).rejects.toThrow(/"ghost" is listed in "order" but has no definition/);
    vi.doUnmock('../config/parts.json'); vi.resetModules();
  });
  it('lessons come from the file', () => { expect(LESSONS).toHaveLength(lessons.length); for (const l of LESSONS) { expect(l.emoji && l.title && l.text).toBeTruthy(); } });
});

describe('numbers derived from the config', () => {
  it('the HTML pages never hard-code the level count; the build fills it in from config/levels.json', async () => {
    const { readFileSync } = await import('node:fs'); const { resolve } = await import('node:path');
    const { fillConfig, levelCount } = await import('../build-tools/config');
    expect(levelCount()).toBe(LEVELS.length);
    for (const f of ['index.html', 'play/index.html', 'about/index.html', 'science/index.html']) {
      const h = readFileSync(resolve(__dirname, '..', f), 'utf8');
      expect(h, f).not.toMatch(/\b21 (levels|circuit)/); expect(fillConfig(h), f).not.toContain('%LEVEL_COUNT%');
    }
    expect(fillConfig('%LEVEL_COUNT% and %LEVEL_COUNT%')).toBe(`${LEVELS.length} and ${LEVELS.length}`);
    const about = readFileSync(resolve(__dirname, '../about/index.html'), 'utf8');
    expect(fillConfig(about)).toContain(`The ${LEVELS.length} levels`);
  });
  it('the configuration plugin transforms HTML before Vite does', async () => {
    const { configValues } = await import('../build-tools/config');
    const t = (configValues() as unknown as { transformIndexHtml: { order: string; handler: (h: string) => string } }).transformIndexHtml;
    expect(t.order).toBe('pre'); expect(t.handler('%LEVEL_COUNT%')).toBe(String(LEVELS.length));
  });
});
