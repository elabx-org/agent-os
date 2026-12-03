/**
 * How fast a viewer may talk to the simulator: a token bucket, and the
 * flood rule that closes the socket. Used by the Mac (lib/sim/socket.ts)
 * and by the hub before it relays a viewer's messages over the link
 * (lib/link/hub.ts), so a flood never reaches the link that terminals and
 * everything else share. Pure.
 */

export interface RateLimits {
  /** Messages a second the bucket refills */
  rate: number;
  burst: number;
  /** Over this many in a second, two seconds running, is a flood */
  flood: number;
}

/** The Mac's limits for one viewer */
export const VIEWER_RATE: RateLimits = { rate: 300, burst: 120, flood: 1000 };
/** The hub's, a little looser, so the Mac's own rules decide for an honest page */
export const RELAY_RATE: RateLimits = { rate: 400, burst: 200, flood: 1000 };

export class Rate {
  private tokens: number;
  private last: number;
  private windowStart: number;
  private windowCount = 0;
  private lastOver = false;
  constructor(
    now: number,
    private readonly limits: RateLimits = VIEWER_RATE
  ) {
    this.tokens = limits.burst;
    this.last = now;
    this.windowStart = now;
  }
  /**
   * "ok", "drop" (over the rate: ignore it), or "flood" (close it): over the
   * flood line two seconds running, or twice that inside one second
   */
  take(now: number): "ok" | "drop" | "flood" {
    const { rate, burst, flood } = this.limits;
    this.tokens = Math.min(
      burst,
      this.tokens + ((now - this.last) * rate) / 1000
    );
    this.last = now;
    if (now - this.windowStart >= 1000) {
      this.lastOver = this.windowCount > flood && now - this.windowStart < 2000;
      this.windowStart = now;
      this.windowCount = 0;
    }
    this.windowCount++;
    if (this.windowCount > flood * 2) return "flood";
    if (this.lastOver && this.windowCount > flood) return "flood";
    if (this.tokens < 1) return "drop";
    this.tokens -= 1;
    return "ok";
  }
}

/** A path the hub relays to a Mac's simulator socket */
export const isSimSocketPath = (p: string): boolean =>
  /^\/ws\/sim(\?|$)/.test(p);
