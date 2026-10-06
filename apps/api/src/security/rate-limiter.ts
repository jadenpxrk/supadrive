export type RateLimitPolicy = {
  limit: number;
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSeconds: number;
};

export type RateLimiter = {
  consume(key: string, policy: RateLimitPolicy): RateLimitResult | Promise<RateLimitResult>;
};

type RateLimitWindow = {
  count: number;
  expiresAt: number;
};

export class RequestRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, RateLimitWindow>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maximumEntries = 10_000,
  ) {}

  consume(key: string, policy: RateLimitPolicy): RateLimitResult {
    const currentTime = this.now();
    let window = this.windows.get(key);
    if (!window || window.expiresAt <= currentTime) {
      this.ensureCapacity(currentTime);
      window = { count: 0, expiresAt: currentTime + policy.windowMs };
      this.windows.set(key, window);
    }

    if (window.count >= policy.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((window.expiresAt - currentTime) / 1_000)),
      };
    }

    window.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private ensureCapacity(currentTime: number): void {
    if (this.windows.size < this.maximumEntries) {
      return;
    }
    for (const [key, window] of this.windows) {
      if (window.expiresAt <= currentTime) {
        this.windows.delete(key);
      }
    }
    if (this.windows.size >= this.maximumEntries) {
      const oldestKey = this.windows.keys().next().value as string | undefined;
      if (oldestKey) {
        this.windows.delete(oldestKey);
      }
    }
  }
}
