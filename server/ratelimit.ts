/** Fixed-window in-memory rate limiter with an injectable clock. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = -Infinity;

  constructor(
    private limit: number,
    private windowMs: number,
    private now: () => number,
  ) {}

  /** Counts one request for `key`. `retryAfter` (whole seconds) is set when the request is over the limit. */
  hit(key: string): { ok: true } | { ok: false; retryAfter: number } {
    const t = this.now();
    // At most one O(n) sweep a second, so a flood of distinct keys cannot make every request scan the whole map.
    if (this.hits.size > 5000 && t - this.lastSweep >= 1000) this.sweep(t);
    let e = this.hits.get(key);
    if (!e || e.resetAt <= t) {
      e = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    if (e.count > this.limit) return { ok: false, retryAfter: Math.max(1, Math.ceil((e.resetAt - t) / 1000)) };
    return { ok: true };
  }

  get size(): number {
    return this.hits.size;
  }

  private sweep(t: number): void {
    this.lastSweep = t;
    for (const [k, e] of this.hits) if (e.resetAt <= t) this.hits.delete(k);
  }
}
