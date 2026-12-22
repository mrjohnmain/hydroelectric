// Part catalogue: every component, its terminals, and the "sizes" it comes in.
import config from '../config/parts.json';

export interface Variant { label: string; value: number; value2?: number }
export interface Term { x: number; y: number; label: string }
export type Interact = 'toggle' | 'hold' | 'dial' | null;

export interface PartDef {
  type: string;
  name: string;      // game name (the water version)
  elec: string;      // the electronics name
  tray: string;      // one-line tray description
  terms: Term[];
  bounds: { x0: number; y0: number; x1: number; y1: number }; // local grid units (for hit tests)
  variants: Variant[];
  interact: Interact;
  color: string;     // tray / accent colour
}

export const fmtSI = (v: number, unit: string, digits = 3): string => {
  const a = Math.abs(v);
  if (a === 0) return `0 ${unit}`;
  const steps: [number, string][] = [[1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n']];
  for (const [s, p] of steps) {
    if (a >= s * 0.9995) return `${+(v / s).toPrecision(digits)} ${p}${unit}`;
  }
  return `${v.toExponential(1)} ${unit}`;
};

/** Every component's name, wording, sizes and shape live in config/parts.json. Edit that file to rename or re-describe a part. */
interface PartConfig extends Omit<PartDef, 'type'> { docs: unknown }
const partsConfig = config as unknown as { order: string[]; parts: Record<string, PartConfig> };

export const PART_ORDER: string[] = partsConfig.order;
export const PARTS: Record<string, PartDef> = Object.fromEntries(PART_ORDER.map(type => {
  const c = partsConfig.parts[type];
  if (!c) throw new Error(`config/parts.json: "${type}" is listed in "order" but has no definition`);
  const { docs, ...def } = c; void docs;
  return [type, { type, ...def } as PartDef];
}));

// ---------- board model ----------
export interface PartInst {
  id: string; type: string; variant: number; x: number; y: number; rot: number;
  fixed?: boolean; on?: boolean; dial?: number;
  give?: boolean; watch?: boolean; // level-editor flags
}
export interface TermRef { part: string; term: number }
export interface Pt { x: number; y: number }
/** pts: player-dragged waypoints (grid units). Undefined = automatic L-shaped route. */
export interface WireInst { id: string; a: TermRef; b: TermRef; flip?: boolean; fixed?: boolean; pts?: Pt[] }
export interface Board { parts: PartInst[]; wires: WireInst[] }

export const COLS = 24, ROWS = 14, CELL = 40;

export function rotPt(x: number, y: number, rot: number): [number, number] {
  switch (((rot % 4) + 4) % 4) {
    case 0: return [x, y];
    case 1: return [-y, x];
    case 2: return [-x, -y];
    default: return [y, -x];
  }
}

export function termWorld(p: PartInst, ti: number): { x: number; y: number } {
  const t = PARTS[p.type].terms[ti];
  const [rx, ry] = rotPt(t.x, t.y, p.rot);
  return { x: p.x + rx, y: p.y + ry };
}

/** 0..1 position of this variant among the part's sizes - used to scale drawings. */
export function sizeFrac(p: PartInst): number {
  const n = PARTS[p.type].variants.length;
  return n <= 1 ? 0.5 : p.variant / (n - 1);
}

export function partBounds(p: PartInst): { x0: number; y0: number; x1: number; y1: number } {
  const b = PARTS[p.type].bounds;
  const pts = [rotPt(b.x0, b.y0, p.rot), rotPt(b.x1, b.y1, p.rot)];
  return {
    x0: p.x + Math.min(pts[0][0], pts[1][0]), x1: p.x + Math.max(pts[0][0], pts[1][0]),
    y0: p.y + Math.min(pts[0][1], pts[1][1]), y1: p.y + Math.max(pts[0][1], pts[1][1]),
  };
}

export function partFits(p: PartInst): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.rot)) return false;
  for (let i = 0; i < PARTS[p.type].terms.length; i++) {
    const t = termWorld(p, i);
    if (t.x < 0.5 || t.y < 0.5 || t.x > COLS - 0.5 || t.y > ROWS - 0.5) return false;
  }
  return true;
}

/** Make a polyline strictly horizontal/vertical, and drop duplicate / collinear points. */
export function normPath(pts: Pt[]): Pt[] {
  const out: Pt[] = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const u = out[out.length - 1], v = pts[k];
    if (u.x !== v.x && u.y !== v.y) out.push({ x: v.x, y: u.y });
    out.push(v);
  }
  const d = out.filter((p, i) => i === 0 || p.x !== out[i - 1].x || p.y !== out[i - 1].y);
  const r: Pt[] = [d[0]];
  for (let i = 1; i < d.length; i++) {
    while (r.length >= 2) {
      const a = r[r.length - 2], b = r[r.length - 1], c = d[i];
      if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) r.pop(); else break;
    }
    r.push(d[i]);
  }
  return r;
}

/** The orthogonal route a pipe takes between two grid points. */
export function wirePath(a: { x: number; y: number }, b: { x: number; y: number }, flip: boolean): { x: number; y: number }[] {
  if (a.x === b.x || a.y === b.y) return [a, b];
  const mid = flip ? { x: a.x, y: b.y } : { x: b.x, y: a.y };
  return [a, mid, b];
}

// ---------- untrusted boards (localStorage, share codes, the server) ----------
/** Ids end up in HTML attributes and CSS selectors, so only plain characters are accepted. */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,32}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** A part read from storage, or null if it is not a well-formed part (unknown type, bad size, off the board...). Only known fields are kept. */
export function cleanPart(raw: unknown): PartInst | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !SAFE_ID.test(raw.id) || typeof raw.type !== 'string' || !Object.hasOwn(PARTS, raw.type)) return null;
  const def = PARTS[raw.type];
  if (!int(raw.variant, 0, def.variants.length - 1) || !int(raw.rot, 0, 3)) return null;
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') return null;
  const p: PartInst = { id: raw.id, type: raw.type, variant: raw.variant, x: raw.x, y: raw.y, rot: raw.rot };
  if (!partFits(p)) return null;
  if (raw.fixed === true) p.fixed = true;
  if (typeof raw.on === 'boolean') p.on = raw.on;
  if (typeof raw.dial === 'number' && Number.isFinite(raw.dial)) p.dial = Math.max(0, Math.min(1, raw.dial));
  if (raw.give === true) p.give = true;
  if (raw.watch === true) p.watch = true;
  return p;
}

/** Keeps the well-formed parts of a list (dropping duplicates of an id already seen, or in `taken`). */
export function cleanParts(raw: unknown, taken: Iterable<string> = []): PartInst[] {
  const seen = new Set(taken), out: PartInst[] = [];
  if (!Array.isArray(raw)) return out;
  for (const r of raw) { const p = cleanPart(r); if (p && !seen.has(p.id)) { seen.add(p.id); out.push(p); } }
  return out;
}

/** Keeps the wires that join two connectors that really exist. `ids` maps part id to part (for the connector count). */
export function cleanWires(raw: unknown, parts: PartInst[]): WireInst[] {
  const byId = new Map(parts.map(p => [p.id, p])), seen = new Set<string>(), out: WireInst[] = [];
  if (!Array.isArray(raw)) return out;
  const end = (e: unknown): TermRef | null => {
    if (!isObj(e) || typeof e.part !== 'string') return null;
    const p = byId.get(e.part);
    return p && int(e.term, 0, PARTS[p.type].terms.length - 1) ? { part: e.part, term: e.term } : null;
  };
  for (const r of raw) {
    if (!isObj(r) || typeof r.id !== 'string' || !SAFE_ID.test(r.id) || seen.has(r.id)) continue;
    const a = end(r.a), b = end(r.b);
    if (!a || !b || (a.part === b.part && a.term === b.term)) continue;
    const w: WireInst = { id: r.id, a, b };
    if (typeof r.flip === 'boolean') w.flip = r.flip;
    if (r.fixed === true) w.fixed = true;
    if (Array.isArray(r.pts) && r.pts.every(q => isObj(q) && Number.isFinite(q.x) && Number.isFinite(q.y))) w.pts = (r.pts as Pt[]).map(q => ({ x: q.x, y: q.y }));
    seen.add(r.id); out.push(w);
  }
  return out;
}
