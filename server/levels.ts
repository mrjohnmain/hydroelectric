/**
 * Community levels: request validation, server-side verification (re-running the game's own simulator) and
 * pure helpers for the API. Throws HttpError (400) for malformed input; verification failures are returned as data.
 */
import type { Level } from '../src/levels';
import { Circuit, TestRun } from '../src/circuit';
import { recordChecks, selfTest, specToLevel, type Check, type CustomSpec } from '../src/custom';
import { PARTS, type PartInst, type WireInst } from '../src/parts';
import { HttpError } from './validate.js';

export const MAX_SPEC_CHARS = 100_000;
export const MAX_TITLE = 60;
export const MAX_STORY = 500;
export const MAX_PARTS = 60;
export const MAX_WIRES = 150;
export const MAX_WAYPOINTS = 20;
export const MAX_REVIEW = 500;
export const MAX_REASON = 200;
export const MAX_LIVE_LEVELS_PER_USER = 20;
export const MAX_DURATION = 20;

const ID_RE = /^[A-Za-z0-9_-]{1,24}$/;
// Also the bidi overrides/isolates (U+202A-202E, U+2066-2069), which can make text display as something it is not.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const CONTROL_EXCEPT_NEWLINE_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
export const LEVEL_KEY_RE = /^(L[0-9]{1,3}|U[0-9]{1,12}|C[0-9]{1,12}|sandbox|editor)$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (msg: string): never => {
  throw new HttpError(400, msg);
};
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A string that is well-formed Unicode with no control characters (newlines allowed on request). */
function text(v: unknown, name: string, o: { min?: number; max: number; newlines?: boolean }): string {
  if (typeof v !== 'string') return bad(`${name} must be a string`);
  const t = v.trim();
  if (!(t as string & { isWellFormed(): boolean }).isWellFormed()) return bad(`${name} is not valid Unicode text`);
  if ((o.newlines ? CONTROL_EXCEPT_NEWLINE_RE : CONTROL_RE).test(t)) return bad(`${name} must not contain control characters`);
  if (t.length < (o.min ?? 0)) return bad(`${name} must be at least ${o.min} character${o.min === 1 ? '' : 's'}`);
  if (t.length > o.max) return bad(`${name} is too long (max ${o.max} characters)`);
  return t;
}

export const validateReview = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  return text(v, '"review"', { max: MAX_REVIEW }) || null;
};

export const validateReason = (v: unknown): string => text(v, '"reason"', { max: MAX_REASON });

export function validateStars(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5) return bad('"stars" must be an integer from 1 to 5');
  return v;
}

function cleanPart(raw: unknown, i: number, seen: Set<string>): PartInst {
  const at = `spec.parts[${i}]`;
  if (!isObj(raw)) return bad(`${at} must be an object`);
  const { id, type, variant, x, y, rot, dial, give, watch } = raw;
  if (typeof id !== 'string' || !ID_RE.test(id)) return bad(`${at}.id must be a short string (letters, digits, _ or -; at most 24 characters)`);
  if (seen.has(id)) return bad(`${at}.id "${id}" is used twice`);
  seen.add(id);
  if (typeof type !== 'string' || !Object.hasOwn(PARTS, type)) return bad(`${at}.type is not a known part`);
  if (typeof variant !== 'number' || !Number.isInteger(variant) || variant < 0 || variant >= PARTS[type]!.variants.length) return bad(`${at}.variant is not valid for ${type}`);
  if (!num(x) || !num(y) || Math.abs(x) > 1000 || Math.abs(y) > 1000) return bad(`${at} needs numeric x and y`);
  if (typeof rot !== 'number' || !Number.isInteger(rot) || rot < 0 || rot > 3) return bad(`${at}.rot must be 0, 1, 2 or 3`);
  const out: PartInst = { id, type, variant, x, y, rot };
  if (dial !== undefined) {
    if (!num(dial) || dial < 0 || dial > 1) return bad(`${at}.dial must be a number from 0 to 1`);
    out.dial = dial;
  }
  for (const [k, v] of [['give', give], ['watch', watch]] as const) {
    if (v === undefined) continue;
    if (typeof v !== 'boolean') return bad(`${at}.${k} must be true or false`);
    out[k] = v;
  }
  return out;
}

function cleanWire(raw: unknown, i: number, parts: Map<string, PartInst>, seen: Set<string>): WireInst {
  const at = `spec.wires[${i}]`;
  if (!isObj(raw)) return bad(`${at} must be an object`);
  const { id, a, b, flip, pts } = raw;
  if (typeof id !== 'string' || !ID_RE.test(id)) return bad(`${at}.id must be a short string`);
  if (seen.has(id)) return bad(`${at}.id "${id}" is used twice`);
  seen.add(id);
  const end = (e: unknown, name: string) => {
    if (!isObj(e) || typeof e.part !== 'string' || typeof e.term !== 'number' || !Number.isInteger(e.term)) return bad(`${at}.${name} must be {part, term}`);
    const p = parts.get(e.part);
    if (!p) return bad(`${at}.${name} refers to an unknown part`);
    if (e.term < 0 || e.term >= PARTS[p.type]!.terms.length) return bad(`${at}.${name}.term does not exist on ${p.type}`);
    return { part: e.part, term: e.term };
  };
  const out: WireInst = { id, a: end(a, 'a'), b: end(b, 'b') };
  if (flip !== undefined) {
    if (typeof flip !== 'boolean') return bad(`${at}.flip must be true or false`);
    out.flip = flip;
  }
  if (pts !== undefined) {
    if (!Array.isArray(pts) || pts.length > MAX_WAYPOINTS) return bad(`${at}.pts must be a list of at most ${MAX_WAYPOINTS} points`);
    out.pts = pts.map((p) => {
      if (!isObj(p) || !num(p.x) || !num(p.y) || Math.abs(p.x) > 1000 || Math.abs(p.y) > 1000) return bad(`${at}.pts must contain {x, y} numbers`);
      return { x: p.x as number, y: p.y as number };
    });
  }
  return out;
}

/** Validates the client's spec and returns a clean copy (unknown fields, `checks` and `issues` are dropped; checks are recomputed later). */
export function validateSpec(raw: unknown): Omit<CustomSpec, 'checks'> {
  if (!isObj(raw)) return bad('"spec" must be an object');
  if (JSON.stringify(raw).length > MAX_SPEC_CHARS) return bad(`"spec" is too large (max ${MAX_SPEC_CHARS} characters of JSON)`);
  const title = text(raw.title, 'spec.title', { min: 1, max: MAX_TITLE });
  const story = text(raw.story ?? '', 'spec.story', { max: MAX_STORY, newlines: true });
  if (typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id) || raw.id < 0) return bad('spec.id must be a non-negative integer');
  if (!num(raw.duration) || raw.duration < 1 || raw.duration > MAX_DURATION) return bad(`spec.duration must be between 1 and ${MAX_DURATION} seconds`);
  if (typeof raw.pulse !== 'boolean') return bad('spec.pulse must be true or false');
  if (!Array.isArray(raw.parts) || raw.parts.length > MAX_PARTS) return bad(`spec.parts must be a list of at most ${MAX_PARTS} parts`);
  if (!Array.isArray(raw.wires) || raw.wires.length > MAX_WIRES) return bad(`spec.wires must be a list of at most ${MAX_WIRES} wires`);
  const seen = new Set<string>();
  const parts = raw.parts.map((p, i) => cleanPart(p, i, seen));
  const byId = new Map(parts.map((p) => [p.id, p]));
  const wireIds = new Set<string>();
  const wires = raw.wires.map((w, i) => cleanWire(w, i, byId, wireIds));
  return { id: raw.id, title, story, duration: raw.duration, pulse: raw.pulse, parts, wires };
}

export type Verified = { ok: true; spec: CustomSpec } | { ok: false; issues: string[] };

/**
 * Re-checks that a level really works, with the same code and tolerance retries the editor's save button uses.
 * Bounded CPU: the simulator runs a fixed number of steps (duration <= 20 s, parts <= 60), a few tens of ms.
 */
export function verifySpec(clean: Omit<CustomSpec, 'checks'>): Verified {
  const issues: string[] = [];
  if (!clean.parts.some((p) => p.type === 'pump' || p.type === 'acpump')) issues.push('The circuit has no pump');
  if (!clean.wires.length) issues.push('No pipes laid');
  if (issues.length) return { ok: false, issues };
  try {
    for (const tol of [1, 2, 3.5]) {
      const rec = recordChecks({ parts: clean.parts, wires: clean.wires, duration: clean.duration, pulse: clean.pulse }, tol);
      if (rec.error) return { ok: false, issues: [rec.error] };
      if (rec.blown.length) return { ok: false, issues: ['Something burns out in the circuit! A challenge must be solvable safely.'] };
      const spec: CustomSpec = { ...clean, checks: rec.checks as Check[] };
      if (selfTest(specToLevel(spec))) return { ok: true, spec };
    }
    return { ok: false, issues: ['That circuit is too lively to turn into stable goals (try a longer test, or steadier parts).'] };
  } catch {
    return { ok: false, issues: ['The circuit could not be simulated'] };
  }
}

/**
 * Replays a player's board against a published level, so "completed" means the circuit really passes its goals.
 * `raw` is {parts, wires} as the game keeps them (parts the player added, and all their pipes). Returns a reason
 * the board is refused, or null when it passes. Bounded CPU, like verifySpec (a fixed number of simulator steps).
 */
export function checkSolution(spec: CustomSpec, raw: unknown): string | null {
  if (!isObj(raw) || !Array.isArray(raw.parts) || !Array.isArray(raw.wires)) return 'A solution needs parts and wires';
  if (raw.parts.length > MAX_PARTS || raw.wires.length > MAX_WIRES) return 'That solution is too large';
  const level: Level = specToLevel(spec);
  const seen = new Set(level.fixed.map((p) => p.id));
  const mine = raw.parts.map((p, i): PartInst => { const { give, watch, ...c } = cleanPart(p, i, seen); void give; void watch; return c; });
  const byId = new Map<string, PartInst>([...level.fixed, ...mine].map((p) => [p.id, p]));
  const wireIds = new Set<string>();
  const wires = raw.wires.map((w, i) => cleanWire(w, i, byId, wireIds));
  const allowed = new Map(level.inventory.map((it) => [`${it.type}:${it.variant}`, it.n]));
  for (const p of mine) {
    const k = `${p.type}:${p.variant}`, left = (allowed.get(k) ?? 0) - 1;
    if (left < 0) return 'That solution uses parts the level does not give you';
    allowed.set(k, left);
  }
  try {
    const run = new TestRun(new Circuit({ parts: [...level.fixed.map((p) => ({ ...p })), ...mine], wires }), level.scenario);
    while (!run.done) run.advance(0.1);
    return level.objectives.every((o) => o.test(run.trace)) && run.trace.anyBlown().length === 0 ? null : 'That circuit does not pass the level';
  } catch {
    return 'The circuit could not be simulated';
  }
}

/** "Ada Lovelace" -> "Ada L.", "Ada" -> "Ada". Never anything resembling an email address. */
export function displayName(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first || first.includes('@')) return 'Player';
  const clip = (s: string, n: number) => Array.from(s).slice(0, n).join('');
  if (words.length === 1) return clip(first, 20);
  const last = words[words.length - 1]!;
  return last.includes('@') ? clip(first, 20) : `${clip(first, 20)} ${Array.from(last)[0]!.toUpperCase()}.`;
}

export interface Summary {
  id: number;
  title: string;
  story: string;
  author: string;
  createdAt: number;
  plays: number;
  completions: number;
  ratingAvg: number | null;
  ratingCount: number;
  myStars: number | null;
  mine: boolean;
  parts: number;
  goals: number;
}

export const SORTS = ['popular', 'new', 'rating'] as const;
export type Sort = (typeof SORTS)[number];

/** Ordering of the list query (columns come from the derived table `t`). */
export const ORDER_BY: Record<Sort, string> = {
  popular: 't.plays DESC, t.completions DESC, COALESCE(t.rating_avg, 0) DESC, t.created_at DESC, t.id DESC',
  new: 't.created_at DESC, t.id DESC',
  rating: 'COALESCE(t.rating_avg, 0) DESC, t.rating_count DESC, t.plays DESC, t.created_at DESC, t.id DESC',
};

/** Columns of one level plus its statistics. `?` placeholder: the caller's user id (for my_stars). */
export const LEVEL_SELECT =
  'SELECT l.id AS id, l.title AS title, l.story AS story, l.spec AS spec, l.status AS status, l.author_id AS author_id, l.created_at AS created_at, u.name AS author_name, ' +
  "(SELECT COUNT(DISTINCT a.user_id) FROM activity a WHERE a.level_key = CONCAT('U', l.id) AND a.event = 'start') AS plays, " +
  "(SELECT COUNT(DISTINCT a.user_id) FROM activity a WHERE a.level_key = CONCAT('U', l.id) AND a.event = 'complete') AS completions, " +
  '(SELECT AVG(r.stars) FROM ratings r WHERE r.level_id = l.id) AS rating_avg, ' +
  '(SELECT COUNT(*) FROM ratings r WHERE r.level_id = l.id) AS rating_count, ' +
  '(SELECT r.stars FROM ratings r WHERE r.level_id = l.id AND r.user_id = ?) AS my_stars ' +
  'FROM levels l JOIN users u ON u.id = l.author_id';

export interface LevelRow {
  id: number;
  title: string;
  story: string;
  spec: string;
  status: string;
  author_id: number;
  created_at: number;
  author_name: string;
  plays: number;
  completions: number;
  rating_avg: number | string | null;
  rating_count: number;
  my_stars: number | null;
}

export function toSummary(r: LevelRow, userId: number): Summary {
  const spec = JSON.parse(r.spec) as CustomSpec;
  const avg = r.rating_avg === null ? null : Math.round(Number(r.rating_avg) * 10) / 10;
  return {
    id: Number(r.id),
    title: r.title,
    story: r.story,
    author: displayName(r.author_name),
    createdAt: Number(r.created_at),
    plays: Number(r.plays),
    completions: Number(r.completions),
    ratingAvg: avg,
    ratingCount: Number(r.rating_count),
    myStars: r.my_stars === null ? null : Number(r.my_stars),
    mine: Number(r.author_id) === userId,
    parts: new Set(spec.parts.map((p) => p.type)).size,
    goals: spec.checks.length,
  };
}

/** Activity is kept for a rolling three months (about 91 days), then deleted. */
export const ACTIVITY_KEEP_MS = 91 * 86_400_000;
export async function purgeActivity(db: { run(sql: string, params?: unknown[]): Promise<unknown> }, nowMs: number): Promise<void> {
  await db.run('DELETE FROM activity WHERE created_at < ?', [nowMs - ACTIVITY_KEEP_MS]);
}

/** Purges now and every few hours; errors are logged, never thrown. The timer never keeps the process alive. */
export function startRetention(db: Parameters<typeof purgeActivity>[0], log: (m: string) => void = console.error, now: () => number = Date.now, everyMs = 6 * 3_600_000): () => void {
  const run = () => void purgeActivity(db, now()).catch((e: unknown) => log(`activity purge failed: ${(e as Error).message}`));
  run();
  const t = setInterval(run, everyMs);
  t.unref();
  return () => clearInterval(t);
}
