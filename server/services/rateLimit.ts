/** Small in-memory sliding-window limiter. Per process; swap for a shared store if the API is scaled out. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}
  /** Records a hit and returns true if the key is still within its limit. */
  hit(key: string): boolean {
    const t = this.now(), list = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    list.push(t); this.hits.set(key, list);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((x) => t - x < this.windowMs)) this.hits.delete(k);
    return list.length <= this.max;
  }
  blocked(key: string): boolean {
    const t = this.now(); return (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs).length >= this.max;
  }
  reset(): void { this.hits.clear(); }
}
