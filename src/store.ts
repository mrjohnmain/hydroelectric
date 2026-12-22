// All game saves go through here. It is plain localStorage (so the game works offline and signed out),
// plus a modification time for every key so that signed-in players can be synced across devices.
export interface Entry { value: string | null; updatedAt: number }
export type Listener = (key: string, e: Entry) => void;

const META = 'hydro.meta';          // { key: updatedAt } - local bookkeeping, never synced
export const SYNCED = (key: string) => /^hydro\.[A-Za-z0-9._-]{1,64}$/.test(key) && key !== META;

const listeners = new Set<Listener>();
const readMeta = (): Record<string, number> => {
  try { const m = JSON.parse(localStorage.getItem(META) ?? '{}'); return typeof m === 'object' && m !== null && !Array.isArray(m) ? m : {}; } catch { return {}; }
};
const writeMeta = (m: Record<string, number>) => { try { localStorage.setItem(META, JSON.stringify(m)); } catch { /* storage full */ } };

function touch(key: string, value: string | null) {
  if (!SYNCED(key)) return;
  const m = readMeta();
  const at = Math.max(Date.now(), (Number.isFinite(m[key]) ? m[key] : 0) + 1);      // a later edit always counts as later, even within the same millisecond
  m[key] = at; writeMeta(m);
  for (const l of listeners) l(key, { value, updatedAt: at });
}

export const store = {
  get(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } },   // storage blocked (private mode, policy): behave as empty
  set(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { return; }       // storage full: keep playing, just not saved
    touch(key, value);
  },
  remove(key: string): void { try { localStorage.removeItem(key); } catch { return; } touch(key, null); },
  /** Subscribe to local changes (used to push them to the server). Returns an unsubscribe function. */
  onChange(fn: Listener): () => void { listeners.add(fn); return () => listeners.delete(fn); },
  /** Every synced key with its value and modification time (deleted keys have value null). */
  snapshot(): Record<string, Entry> {
    const m = readMeta(), out: Record<string, Entry> = {};
    const at = (k: string) => (typeof m[k] === 'number' && Number.isFinite(m[k]) ? m[k] : 0);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      if (SYNCED(k)) out[k] = { value: localStorage.getItem(k), updatedAt: at(k) };
    }
    for (const k of Object.keys(m)) if (!(k in out) && SYNCED(k)) out[k] = { value: null, updatedAt: at(k) };
    return out;
  },
  /** Write a value received from the server without treating it as a local edit. */
  apply(key: string, e: Entry): void {
    if (!SYNCED(key)) return;
    try { if (e.value === null) localStorage.removeItem(key); else localStorage.setItem(key, e.value); } catch { return; }
    const m = readMeta(); m[key] = e.updatedAt; writeMeta(m);
  },
  /** Forget everything that is synced (used when signing out of a shared device). */
  clearSynced(): void {
    for (const k of Object.keys(store.snapshot())) localStorage.removeItem(k);
    localStorage.removeItem(META);
  },
};
