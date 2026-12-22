// The puzzle levels. They are defined in config/levels.json (no code needed to add or change one) and
// turned into playable levels here. Every level has a reference solution that `npm run verify` checks, so every
// challenge is genuinely solvable with the parts in the inventory - and wrong answers genuinely fail.
import { Board, PartInst, WireInst } from './parts';
import { Scenario, Trace } from './circuit';
import config from '../config/levels.json';

export interface Objective { text: string; test: (t: Trace) => boolean }
export interface InvItem { type: string; variant: number; n: number }
export interface Level {
  id: number;
  title: string;
  emoji: string;
  story: string;       // the challenge, in plain words
  learn: string;       // shown on completion: how this maps to real electronics
  sandbox?: boolean;   // unlimited parts, no goals
  custom?: boolean;    // made in the level editor
  communityId?: number; // published by a player; this is its id on the server
  newParts: string[];  // parts to show an intro card for
  fixed: PartInst[];
  inventory: InvItem[];
  objectives: Objective[];
  scenario: Scenario;
  solution: { parts: PartInst[]; wires: [string, string][] };
  decoys?: { parts: PartInst[]; wires: [string, string][]; why: string }[]; // circuits that must FAIL
}

export const LIT = 0.6, DARK = 0.08, MAXB = 1.3;

/** One goal as written in config/levels.json: `text` is shown to the player, `kind` picks the check. */
export interface ObjectiveSpec { text?: string; kind: string; [key: string]: unknown }
type Num = number;
type Key = 'v' | 'i' | 'b' | 'vg';

/** The kinds of goal a level file can use. See config/README.md for what each one means. */
export const OBJECTIVE_KINDS = ['within', 'absWithin', 'mean', 'all', 'oneWay', 'oneWayFlow', 'maxAbs', 'bothHalves'] as const;

const REQUIRED: Record<string, string[]> = {
  within: ['id', 'key', 't0', 't1', 'lo', 'hi'], absWithin: ['id', 'key', 't0', 't1', 'lo', 'hi'], mean: ['id', 'key', 't0', 't1', 'lo', 'hi'],
  all: ['of'], oneWay: ['id', 't0', 't1'], oneWayFlow: ['id', 'key', 't0', 't1', 'minFlow'], maxAbs: ['id', 'key', 't0', 't1', 'max'],
  bothHalves: ['id', 'supply', 't0', 't1', 'threshold', 'minSamples', 'minFlow'],
};
const NUMERIC = new Set(['t0', 't1', 'lo', 'hi', 'minFlow', 'max', 'threshold', 'minSamples']);

export function buildTest(o: ObjectiveSpec): (t: Trace) => boolean {
  const need = REQUIRED[o.kind];
  if (need) for (const f of need) {
    const v = o[f];
    const ok = f === 'of' ? Array.isArray(v) && v.length > 0 : NUMERIC.has(f) ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'string' && v !== '';
    if (!ok) throw new Error(`config/levels.json: goal "${o.text ?? o.kind}" (kind "${o.kind}") needs a valid "${f}"`);
  }
  const id = o.id as string, key = o.key as Key, t0 = o.t0 as Num, t1 = o.t1 as Num, lo = o.lo as Num, hi = o.hi as Num;
  switch (o.kind) {
    case 'within': return t => t.within(id, key, t0, t1, lo, hi);                     // always inside [lo, hi] for the whole window
    case 'absWithin': return t => { const v = t.vals(id, key, t0, t1); return v.length > 0 && v.every(x => Math.abs(x) >= lo && Math.abs(x) <= hi); };
    case 'mean': return t => { const m = t.mean(id, key as 'v' | 'i' | 'b', t0, t1); return m >= lo && m <= hi; };
    case 'all': { const tests = (o.of as ObjectiveSpec[]).map(buildTest); return t => tests.every(f => f(t)); };
    case 'oneWay': return t => oneWay(t, id, t0, t1);                                 // current never changes direction
    case 'oneWayFlow': { const min = o.minFlow as Num; return t => { const i = t.vals(id, key, t0, t1); const mn = Math.min(...i), mx = Math.max(...i); return (mn >= -0.001 && mx >= min) || (mx <= 0.001 && mn <= -min); }; }
    case 'maxAbs': return t => t.vals(id, key, t0, t1).every(v => Math.abs(v) <= (o.max as Num));
    case 'bothHalves': {                                                              // flows one way on both halves of an AC stroke
      const sup = o.supply as string, th = o.threshold as Num, n = o.minSamples as Num, min = o.minFlow as Num;
      return t => {
        const s = t.win(t0, t1), hi2 = s.filter(x => (x.p[sup]?.v ?? 0) > th), lo2 = s.filter(x => (x.p[sup]?.v ?? 0) < -th);
        return hi2.length > n && lo2.length > n && [...hi2, ...lo2].every(x => Math.abs(x.p[id]?.i ?? 0) > min) && oneWay(t, id, t0, t1);
      };
    }
    default: throw new Error(`config/levels.json: unknown goal kind "${o.kind}" (use one of ${OBJECTIVE_KINDS.join(', ')})`);
  }
}

/** Current never changes direction (whichever way round the part is wired). */
const oneWay = (t: Trace, id: string, t0: number, t1: number) => { const v = t.vals(id, 'i', t0, t1); return v.length > 0 && (v.every(x => x >= -0.001) || v.every(x => x <= 0.001)); };

export interface LevelConfig extends Omit<Level, 'objectives' | 'solution'> {
  objectives: ObjectiveSpec[];
  solution?: { parts: PartInst[]; wires: [string, string][] };
}

export function buildLevel(c: LevelConfig): Level {
  return {
    ...c,
    newParts: c.newParts ?? [], fixed: c.fixed ?? [], inventory: c.inventory ?? [],
    scenario: c.scenario ?? { duration: 0, phases: [] },
    solution: c.solution ?? { parts: [], wires: [] },
    objectives: c.objectives.map(o => ({ text: o.text ?? '', test: buildTest(o) })),
  } as Level;
}

const cfg = config as unknown as { sandbox: LevelConfig; levels: LevelConfig[] };
if (!cfg || !cfg.sandbox || !Array.isArray(cfg.levels) || !cfg.levels.length) throw new Error('config/levels.json: needs a "sandbox" level and a non-empty "levels" list');
export const LEVELS: Level[] = cfg.levels.map(buildLevel);
export const SANDBOX: Level = { ...buildLevel(cfg.sandbox), sandbox: true };
export const EDITOR: Level = { ...SANDBOX, id: -1, title: 'Level editor' };

/** Build a Board from a level's fixed parts + a candidate solution (used by tests and "solve" checks). */
export function boardFrom(level: Level, parts: PartInst[], wires: [string, string][]): Board {
  const ps = [...level.fixed.map(p => ({ ...p })), ...parts.map(p => ({ ...p }))];
  const ws: WireInst[] = wires.map(([a, b], k) => {
    const [pa, ta] = a.split('.'); const [pb, tb] = b.split('.');
    return { id: 'w' + k, a: { part: pa, term: +ta }, b: { part: pb, term: +tb } };
  });
  return { parts: ps, wires: ws };
}
