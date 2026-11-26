// In-memory sliding-window rate limiter for `claude -p` calls. `claude -p` draws from the
// same subscription budget the owner codes against, so the proactive path must self-cap.
// A process restart resets the window (conservative — never over-counts).
export class RateLimiter {
  private hits: number[] = [];

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs = 3_600_000,
  ) {}

  /** Record and allow a call if under the cap; otherwise return false (caller skips). */
  tryAcquire(now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    this.hits = this.hits.filter((t) => t > cutoff);
    if (this.hits.length >= this.maxPerWindow) return false;
    this.hits.push(now);
    return true;
  }

  get count(): number {
    return this.hits.length;
  }
}
