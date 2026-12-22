// Level editor support: turn a circuit you built into a playable challenge.
// The author's own circuit IS the reference solution, and the goals are recorded
// from how it behaves, so every custom challenge is solvable by construction.
import { Level, Objective, boardFrom } from './levels';
import { PartInst, WireInst, PARTS, fmtSI, cleanParts, cleanWires } from './parts';
import { Circuit, Scenario, TestRun } from './circuit';
import { store } from './store';

export interface Check { text: string; id: string; key: 'v' | 'i' | 'b'; t0: number; t1: number; lo: number; hi: number; abs: boolean }
export interface CustomSpec {
  id: number; title: string; story: string; duration: number; pulse: boolean;
  parts: PartInst[]; wires: WireInst[]; checks: Check[];
  /** Why the challenge cannot be played or published yet (absent or empty = it works). */
  issues?: string[];
  /** Set once the author has published it: its id on the server. */
  publishedId?: number;
}

/** Inputs power or steer a circuit; outputs are the things you watch. Everything else sits in between. */
export type Role = 'input' | 'output' | null;
export const partRole = (type: string): Role =>
  ['pump', 'acpump', 'switch', 'button', 'rheostat'].includes(type) ? 'input' : ['lamp', 'led', 'motor', 'voltmeter', 'ammeter'].includes(type) ? 'output' : null;

/** The little icons the editor uses, and what each one means (shown on hover and in the Tip key). */
export const MARKS = {
  input: { icon: '⚡', label: 'Input', text: 'powers the circuit, or is something the player controls (pump, tap, button, dial). Inputs can’t be goals.' },
  output: { icon: '👁', label: 'Output', text: 'shows what the circuit is doing (lamp, LED, motor, gauge, meter). Goals are chosen from these.' },
  locked: { icon: '🔒', label: 'Locked', text: 'part of the puzzle. The player can’t move or remove it.' },
  give: { icon: '🎁', label: 'Player part', text: 'the player is given this part and has to place and wire it.' },
  goal: { icon: '🎯', label: 'Goal', text: 'the player’s circuit has to make this part behave the same way as yours.' },
} as const;
export type MarkKey = keyof typeof MARKS;
export const marksOf = (p: PartInst): MarkKey[] => {
  const r = partRole(p.type);
  return [...(r ? [r] : []), p.give ? 'give' : 'locked', ...(p.watch && watchKey(p.type) ? ['goal' as const] : [])];
};

export const watchKey = (type: string): 'v' | 'i' | 'b' | null => {
  if (partRole(type) === 'input') return null;
  if (type === 'lamp' || type === 'led') return 'b';
  if (type === 'voltmeter' || type === 'capacitor') return 'v';
  return 'i';
};

export function buildScenario(parts: PartInst[], duration: number, pulse: boolean): Scenario {
  const sw = (v: boolean) => {
    const m: Record<string, boolean> = { '*': v };
    parts.filter(p => p.type === 'switch' || p.type === 'button').forEach(p => { m[p.id] = v; });
    return m;
  };
  return pulse
    ? { duration, phases: [{ at: 0, sw: sw(false) }, { at: duration * 0.25, sw: sw(true) }, { at: duration * 0.65, sw: sw(false) }] }
    : { duration, phases: [{ at: 0, sw: sw(true) }] };
}

const checkTest = (c: Check) => (t: import('./circuit').Trace) => { const m = t.mean(c.id, c.key, c.t0, c.t1, c.abs); return m >= c.lo && m <= c.hi; };

/** Run the author's circuit and record what the watched parts do. */
export function recordChecks(spec: Pick<CustomSpec, 'parts' | 'wires' | 'duration' | 'pulse'>, tolMul = 1): { checks: Check[]; blown: string[]; error?: string } {
  const watched = spec.parts.filter(p => p.watch && watchKey(p.type));
  if (!watched.length) return { checks: [], blown: [], error: 'Mark at least one OUTPUT as a goal: click a lamp, LED, motor, gauge or meter on the board, then tick “🎯 Make this a goal” in the box at the top of the editor panel. The goal is what the game checks the player’s circuit against.' };
  if (watched.some(p => p.give)) return { checks: [], blown: [], error: 'Goal parts (🎯) must be locked in place, not handed to the player. Untick "Player gets this part" on them.' };
  const board = { parts: spec.parts.map(p => ({ ...p, fixed: false })), wires: spec.wires.map(w => ({ ...w })) };
  const sc = buildScenario(spec.parts, spec.duration, spec.pulse);
  const run = new TestRun(new Circuit(board), sc);
  while (!run.done) run.advance(0.1);
  const d = spec.duration;
  const times = spec.pulse ? [0.24 * d, 0.64 * d, 0.98 * d] : [0.5 * d, 0.98 * d];
  const names = new Map<string, number>();
  const out: Check[] = [];
  for (const p of watched) {
    const key = watchKey(p.type)!, abs = key !== 'b';
    const n = (names.get(p.type) ?? 0) + 1; names.set(p.type, n);
    const label = `${PARTS[p.type].name}${watched.filter(q => q.type === p.type).length > 1 ? ' ' + n : ''}`;
    for (const te of times) {
      const t0 = Math.max(0.1, te - Math.min(2, te * 0.5)), m = run.trace.mean(p.id, key, t0, te, abs);
      const atol = key === 'b' ? 0.1 : key === 'v' ? 0.25 : 0.004;
      const tol = (0.12 * Math.abs(m) + atol) * tolMul;
      const lo = key === 'v' && !abs ? m - tol : Math.max(0, m - tol), hi = m + tol;
      const when = `at ${te.toFixed(1)} s`;
      const text = key === 'b' ? (m < 0.08 ? `${label} is dark ${when}` : `${label} glows at about ${Math.round(m * 100)}% brightness ${when}`)
        : key === 'v' ? `${label} reads about ${fmtSI(m, 'V', 2)} ${when}` : `Flow through ${label} is about ${fmtSI(m, 'A', 2)} ${when}`;
      // the id used by players is the ORIGINAL part id only for locked parts; given parts are matched in the level by role
      out.push({ text, id: p.id, key, t0, t1: te, lo, hi, abs });
    }
  }
  return { checks: out, blown: run.trace.anyBlown() };
}

export function specToLevel(spec: CustomSpec): Level {
  const strip = (p: PartInst, fixed: boolean): PartInst => { const { give, watch, ...r } = p; void give; void watch; return { ...r, fixed: fixed || undefined, on: undefined }; };
  const given = spec.parts.filter(p => p.give), locked = spec.parts.filter(p => !p.give);
  const inv = new Map<string, { type: string; variant: number; n: number }>();
  for (const p of given) { const k = p.type + ':' + p.variant; const e = inv.get(k) ?? { type: p.type, variant: p.variant, n: 0 }; e.n++; inv.set(k, e); }
  const objectives: Objective[] = spec.checks.map(c => ({ text: c.text, test: checkTest(c) }));
  const types = [...new Set(spec.parts.map(p => p.type))];
  return {
    id: spec.id, title: spec.title || 'My challenge', emoji: '🧪', custom: true,
    story: spec.story || 'Someone made this challenge for you. Complete the circuit to match the goals!',
    learn: 'You solved a challenge made in the level editor! Try making your own too.',
    newParts: types.length <= 4 ? types : [],
    fixed: locked.map(p => strip(p, true)),
    inventory: [...inv.values()],
    objectives, scenario: buildScenario(spec.parts, spec.duration, spec.pulse),
    solution: { parts: given.map(p => strip(p, false)), wires: spec.wires.map(w => [`${w.a.part}.${w.a.term}`, `${w.b.part}.${w.b.term}`] as [string, string]) },
  };
}

/** Check that a spec's reference solution passes its own goals. */
export function selfTest(level: Level): boolean {
  const c = new Circuit(boardFrom(level, level.solution.parts, level.solution.wires));
  const run = new TestRun(c, level.scenario);
  while (!run.done) run.advance(0.1);
  return level.objectives.every(o => o.test(run.trace)) && run.trace.anyBlown().length === 0;
}

// ---- storage / sharing
/** Challenge ids stay below this so they can never collide with community level ids (2,000,000 and up, see community.ts). */
const ID_LIMIT = 2_000_000;
export const DURATIONS = [4, 6, 10, 20];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * Turn anything (a share code, localStorage, a reply from the server) into a challenge the game can safely run,
 * or null if it is not one. Every field is checked and only known fields are kept, so a hand-edited or hostile
 * challenge can neither crash the game nor smuggle markup into it.
 */
export function cleanSpec(raw: unknown): CustomSpec | null {
  if (!isObj(raw) || !num(raw.id) || !Array.isArray(raw.parts) || !Array.isArray(raw.wires) || !Array.isArray(raw.checks)) return null;
  const parts = cleanParts(raw.parts);
  if (parts.length !== raw.parts.length) return null;   // an unknown or damaged part: the challenge can't be played as designed
  const wires = cleanWires(raw.wires, parts);
  if (wires.length !== raw.wires.length) return null;
  const checks: Check[] = [];
  for (const c of raw.checks) {
    if (!isObj(c) || typeof c.id !== 'string' || !parts.some(p => p.id === c.id) || (c.key !== 'v' && c.key !== 'i' && c.key !== 'b')) return null;
    if (![c.t0, c.t1, c.lo, c.hi].every(num)) return null;
    checks.push({ text: text(c.text, 200), id: c.id, key: c.key, t0: c.t0 as number, t1: c.t1 as number, lo: c.lo as number, hi: c.hi as number, abs: c.abs === true });
  }
  const spec: CustomSpec = {
    id: raw.id, title: text(raw.title, 40), story: text(raw.story, 2000),
    duration: num(raw.duration) && raw.duration >= 1 && raw.duration <= 60 ? raw.duration : 6, pulse: raw.pulse === true,
    parts, wires, checks,
  };
  if (Array.isArray(raw.issues)) spec.issues = raw.issues.filter((i): i is string => typeof i === 'string').map(i => i.slice(0, 300));
  if (num(raw.publishedId)) spec.publishedId = raw.publishedId;
  return spec;
}

const KEY = 'hydro.custom';
/** The saved challenges. A damaged list gives []; a damaged entry is skipped rather than taking the rest down with it. */
export const loadCustom = (): CustomSpec[] => {
  try {
    const raw = JSON.parse(store.get(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.map(cleanSpec).filter((s): s is CustomSpec => !!s) : [];
  } catch { return []; }
};
export const saveCustom = (list: CustomSpec[]) => { try { store.set(KEY, JSON.stringify(list)); } catch { /* full */ } };
export const encodeSpec = (s: CustomSpec) => btoa(unescape(encodeURIComponent(JSON.stringify(s))));
export function decodeSpec(code: string): CustomSpec | null {
  try {
    const s = cleanSpec(JSON.parse(decodeURIComponent(escape(atob(code.trim())))));
    if (!s) return null;
    s.id = 1000 + Math.floor(Math.random() * (ID_LIMIT - 1000));
    delete s.publishedId;   // someone else's published id means nothing here
    return s;
  } catch { return null; }
}
