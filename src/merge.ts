// How the same save from two places (this device and the server) is combined.
import { Entry } from './store';

const parse = (s: string | null): unknown => { try { return s === null ? null : JSON.parse(s); } catch { return null; } };

interface WithId { id: number }
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasId = (v: unknown): v is WithId => isObj(v) && typeof v.id === 'number' && Number.isFinite(v.id);

/** Merge two versions of one key. `a` and `b` may each be missing. The result is what both sides should end up with. */
export function mergeEntry(key: string, a: Entry | undefined, b: Entry | undefined): Entry | undefined {
  if (!a) return b;
  if (!b) return a;
  const newer = a.updatedAt >= b.updatedAt ? a : b, older = newer === a ? b : a;
  const at = newer.updatedAt;
  if (key === 'hydro.progress' && a.value !== null && b.value !== null) {
    const p = parse(a.value), q = parse(b.value);
    if (isObj(p) && isObj(q)) {
      // only numbers are kept: a damaged save on one side must not break the other
      const stars: Record<string, number> = {};
      for (const side of [p, q]) if (isObj(side.stars)) for (const [k, v] of Object.entries(side.stars)) if (typeof v === 'number' && Number.isFinite(v)) stars[k] = Math.max(stars[k] ?? 0, v);
      const nums = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []);
      const seen = [...new Set([...nums(p.seen), ...nums(q.seen)])].sort((x, y) => x - y);
      return { value: JSON.stringify({ stars, seen, unlockAll: false }), updatedAt: at };
    }
  }
  if (key === 'hydro.custom' && a.value !== null && b.value !== null) {
    const p = parse(a.value), q = parse(b.value);
    if (Array.isArray(p) && Array.isArray(q)) {
      const byId = new Map<number, WithId>();
      for (const x of parse(older.value) as unknown[]) if (hasId(x)) byId.set(x.id, x);
      for (const x of parse(newer.value) as unknown[]) if (hasId(x)) byId.set(x.id, x);   // the newer side wins a clash
      return { value: JSON.stringify([...byId.values()]), updatedAt: at };
    }
  }
  return newer;   // everything else: last write wins (including deletions)
}

/** Merge two whole sets of saves. */
export function mergeAll(local: Record<string, Entry>, remote: Record<string, Entry>): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) out[k] = mergeEntry(k, local[k], remote[k])!;
  return out;
}

export const sameEntry = (a: Entry | undefined, b: Entry | undefined) => !!a && !!b && a.value === b.value && a.updatedAt === b.updatedAt;
