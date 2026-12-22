// Community levels: publishing, browsing, rating, and the activity log. Everything here needs a signed-in player;
// the game itself never depends on it.
import type { Account } from './account';
import type { CustomSpec } from './custom';

export interface Summary {
  id: number; title: string; story: string; author: string; createdAt: number;
  plays: number; completions: number; ratingAvg: number | null; ratingCount: number;
  myStars: number | null; mine: boolean; parts: number; goals: number;
}
export interface Review { stars: number; review: string; author: string; at: number; mine: boolean }
export type Sort = 'popular' | 'new' | 'rating';
export type Result<T> = { ok: true; data: T } | { ok: false; status: number; error: string; issues?: string[] };

/** Level reference used in the activity log: L = built-in, U = community, C = the player's own local challenge. */
export const levelKey = (l: { id: number; sandbox?: boolean; custom?: boolean; communityId?: number }, editor: boolean): string =>
  editor ? 'editor' : l.sandbox ? 'sandbox' : l.communityId ? `U${l.communityId}` : l.custom ? `C${l.id}` : `L${l.id}`;

/** Community levels are given ids well away from built-in and local ones so saved stars never collide. */
export const COMMUNITY_BASE = 2_000_000;

const MESSAGES: Record<string, string> = {
  'play-first': 'Complete the level before rating it.',
  'own-level': 'You cannot rate or report your own level.',
  'play-history': 'Complete at least one level before reporting a level.',
  limit: 'You have reached the limit of published levels. Unpublish one first.',
};

export class Community {
  constructor(private account: Account) {}

  get signedIn(): boolean { return !!this.account.state.user; }

  private async run<T>(method: string, path: string, body?: unknown): Promise<Result<T>> {
    const r = await this.account.call<T & { error?: string; issues?: string[] }>(method, path, body);
    if (r.ok) return { ok: true, data: r.data as T };
    if (r.status === 0) return { ok: false, status: 0, error: 'Could not reach the server. Check your connection and try again.' };
    const e = r.data?.error ?? '';
    if (r.status === 401) return { ok: false, status: 401, error: 'Sign in to use community levels.' };
    return { ok: false, status: r.status, error: MESSAGES[e] ?? (r.status === 422 ? 'This level has problems that need fixing.' : r.status === 429 ? 'Slow down a little and try again soon.' : 'Something went wrong. Please try again.'), issues: r.data?.issues };
  }

  list(sort: Sort): Promise<Result<{ levels: Summary[] }>> { return this.run('GET', `/api/levels?sort=${sort}&limit=50`); }
  get(id: number): Promise<Result<{ level: Summary; spec: CustomSpec; reviews: Review[] }>> { return this.run('GET', `/api/levels/${id}`); }
  publish(spec: CustomSpec): Promise<Result<{ level: Summary }>> { return this.run('POST', '/api/levels', { spec }); }
  update(id: number, spec: CustomSpec): Promise<Result<{ level: Summary }>> { return this.run('PUT', `/api/levels/${id}`, { spec }); }
  unpublish(id: number): Promise<Result<null>> { return this.run('DELETE', `/api/levels/${id}`); }
  rate(id: number, stars: number, review: string): Promise<Result<{ level: Summary }>> { return this.run('PUT', `/api/levels/${id}/rating`, { stars, review }); }
  unrate(id: number): Promise<Result<null>> { return this.run('DELETE', `/api/levels/${id}/rating`); }
  report(id: number, reason: string): Promise<Result<null>> { return this.run('POST', `/api/levels/${id}/report`, { reason }); }

  /** Record that this signed-in player started or completed a level. Silent: it never gets in the way of play. */
  log(event: 'start' | 'complete', level: string, stars?: number, solution?: { parts: unknown[]; wires: unknown[] }): void {
    if (!this.signedIn) return;
    // Completing a community level sends the board too: the server replays it before it counts as a completion.
    void this.account.call('POST', '/api/activity', event === 'complete' ? { event, level, stars, ...(solution ? { solution } : {}) } : { event, level }, true);
  }
}
