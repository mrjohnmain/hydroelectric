// Optional Google sign-in and cross-device saving. The game never needs it: signed out, everything
// stays in this browser exactly as before. Signed in, saves are also kept on the server.
import { store, Entry, SYNCED } from './store';
import { mergeAll, sameEntry } from './merge';

export interface User { id: number; name: string; email: string; picture: string | null; isAdmin?: boolean }
export interface AccountState { available: boolean; clientId: string | null; user: User | null; syncing: boolean; lastSync: number | null; error: string | null }
export interface AccountDeps {
  fetch?: typeof fetch;
  reload?: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  pushDelayMs?: number;
}

/** What the server sent, reduced to entries this device can safely store (anything malformed is ignored, never thrown on). */
export function cleanSaves(raw: unknown): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [k, e] of Object.entries(raw)) {
    if (!SYNCED(k) || typeof e !== 'object' || e === null) continue;
    const { value, updatedAt } = e as { value?: unknown; updatedAt?: unknown };
    if ((typeof value === 'string' || value === null) && typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt >= 0) out[k] = { value, updatedAt };
  }
  return out;
}

const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'hydro' };

export class Account {
  state: AccountState = { available: false, clientId: null, user: null, syncing: false, lastSync: null, error: null };
  private listeners = new Set<(s: AccountState) => void>();
  private dirty = new Set<string>();
  private timer: unknown = null;
  private unsub: (() => void) | null = null;
  private busy: Promise<boolean> | null = null;
  private f: typeof fetch;
  private reload: () => void;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (h: unknown) => void;
  private delay: number;

  constructor(d: AccountDeps = {}) {
    this.f = d.fetch ?? ((...a) => fetch(...a));
    this.reload = d.reload ?? (() => location.reload());
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? (h => clearTimeout(h as number));
    this.delay = d.pushDelayMs ?? 1500;
  }

  onChange(fn: (s: AccountState) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private set(p: Partial<AccountState>) { this.state = { ...this.state, ...p }; for (const l of this.listeners) l(this.state); }

  private async api(method: string, path: string, body?: unknown, keepalive = false): Promise<Response> {
    return this.f(path, {
      method, credentials: 'same-origin', keepalive,
      headers: method === 'GET' ? undefined : HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  /** Call any API route (used by the community features). Never throws; status 0 means the server could not be reached. */
  async call<T = unknown>(method: string, path: string, body?: unknown, keepalive = false): Promise<{ ok: boolean; status: number; data: T | null }> {
    try {
      const r = await this.api(method, path, body, keepalive);
      let data: T | null = null;
      if (r.status !== 204) { try { data = await r.json() as T; } catch { /* no body */ } }
      if (r.status === 401 && this.state.user) this.dropSession();
      return { ok: r.ok, status: r.status, data };
    } catch { return { ok: false, status: 0, data: null }; }
  }

  /** Find out whether the server offers sign-in, and whether we already have a session. Never throws. */
  async init(): Promise<void> {
    try {
      const r = await this.api('GET', '/api/config');
      if (!r.ok) return;
      const cfg = await r.json() as { auth?: boolean; googleClientId?: string };
      if (!cfg.auth || !cfg.googleClientId) return;
      this.set({ available: true, clientId: cfg.googleClientId });
      const me = await this.api('GET', '/api/me');
      if (me.ok) { this.set({ user: (await me.json() as { user: User }).user }); this.startSyncing(); await this.sync(); }
    } catch { /* offline or no server (static hosting): stay signed out */ }
  }

  /** Called with the ID token Google gives the page after the player chooses an account. */
  async signIn(credential: string): Promise<boolean> {
    try {
      const r = await this.api('POST', '/api/auth/google', { credential });
      if (!r.ok) { this.set({ error: r.status === 403 ? 'That Google account is not allowed to sign in here.' : 'Sign-in did not work. Please try again.' }); return false; }
      this.set({ user: (await r.json() as { user: User }).user, error: null });
      this.startSyncing();
      await this.sync();
      return true;
    } catch { this.set({ error: 'Could not reach the server. Check your connection and try again.' }); return false; }
  }

  private startSyncing() {
    this.unsub?.();
    this.unsub = store.onChange(key => { this.dirty.add(key); this.schedulePush(); });
  }
  private schedulePush() {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => { this.timer = null; void this.sync(); }, this.delay);
  }

  /** Pull, merge, push. Returns true if this device's saves changed (the page then reloads so the game sees them). */
  sync(keepalive = false): Promise<boolean> {
    if (!this.state.user) return Promise.resolve(false);
    if (this.busy) return this.busy;
    this.busy = this.doSync(keepalive).finally(() => { this.busy = null; });
    return this.busy;
  }

  private async doSync(keepalive: boolean): Promise<boolean> {
    this.set({ syncing: true });
    try {
      const got = await this.api('GET', '/api/saves');
      if (got.status === 401) { this.dropSession(); return false; }
      if (!got.ok) throw new Error('load');
      const remote = cleanSaves((await got.json() as { saves?: unknown }).saves);
      const local = store.snapshot();
      const merged = mergeAll(local, remote);
      let changedHere = false;
      const toPush: Record<string, Entry> = {};
      for (const [k, e] of Object.entries(merged)) {
        if (!sameEntry(e, local[k])) { store.apply(k, e); if (local[k]?.value !== e.value) changedHere = true; }
        if (!sameEntry(e, remote[k])) toPush[k] = e;
      }
      if (Object.keys(toPush).length) {
        const put = await this.api('PUT', '/api/saves', { saves: toPush }, keepalive);
        if (put.status === 401) { this.dropSession(); return false; }
        if (!put.ok) throw new Error('save');
      }
      this.dirty.clear();
      this.set({ syncing: false, lastSync: Date.now(), error: null });
      if (changedHere) this.reload();
      return changedHere;
    } catch {
      this.set({ syncing: false, error: 'Could not sync just now. Your progress is safe on this device and will sync when the connection is back.' });
      return false;
    }
  }

  private dropSession() {
    this.unsub?.(); this.unsub = null;
    this.set({ user: null, syncing: false, error: 'You were signed out. Sign in again to keep syncing.' });
  }

  /** Push anything still waiting (e.g. as the page is hidden). */
  flush(): Promise<boolean> {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    return this.dirty.size ? this.sync(true) : Promise.resolve(false);
  }

  /** Sign out. Saves are pushed first; this device's copy is then removed so the next player on a shared computer starts fresh. */
  async signOut(): Promise<boolean> {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
    if (this.state.user) {
      await this.sync();
      if (this.state.error) return false;      // could not save: keep the local copy rather than lose it
    }
    try { await this.api('POST', '/api/auth/logout'); } catch { return false; }
    this.unsub?.(); this.unsub = null;
    store.clearSynced();
    this.set({ user: null, error: null, lastSync: null });
    this.reload();
    return true;
  }

  /** Delete the account and everything stored on the server. The copy on this device is kept. */
  async deleteAccount(): Promise<boolean> {
    try {
      const r = await this.api('DELETE', '/api/me');
      if (!r.ok && r.status !== 401) { this.set({ error: 'Could not delete the account. Please try again.' }); return false; }
    } catch { this.set({ error: 'Could not reach the server. Please try again.' }); return false; }
    this.unsub?.(); this.unsub = null;
    this.set({ user: null, error: null, lastSync: null });
    return true;
  }
}

/** Load Google's sign-in script, but only when the player asks to sign in. */
export function loadGoogleIdentity(doc: Document = document): Promise<GoogleIdentity> {
  const w = doc.defaultView as unknown as { google?: { accounts: { id: GoogleIdentity } } };
  if (w.google?.accounts?.id) return Promise.resolve(w.google.accounts.id);
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
    s.onload = () => (w.google?.accounts?.id ? resolve(w.google.accounts.id) : reject(new Error('Google sign-in did not load')));
    s.onerror = () => reject(new Error('Google sign-in could not be loaded'));
    doc.head.appendChild(s);
  });
}
export interface GoogleIdentity {
  initialize(o: { client_id: string; callback: (r: { credential: string }) => void; auto_select?: boolean }): void;
  renderButton(el: HTMLElement, o: Record<string, unknown>): void;
  disableAutoSelect?(): void;
}
