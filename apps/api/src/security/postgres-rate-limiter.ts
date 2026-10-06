import type { Database } from "../db/postgres.js";
import type { RateLimiter, RateLimitPolicy, RateLimitResult } from "./rate-limiter.js";

type RateLimitRow = {
  count: number | string;
  expires_at: Date | string;
};

export class PostgresRequestRateLimiter implements RateLimiter {
  constructor(
    private readonly database: Database,
    private readonly maximumEntries = 10_000,
  ) {}

  async consume(key: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    return await this.database.transaction(async (client) => {
      // Auth counters are short transactions. Serialize admissions so distinct
      // attacker-controlled keys cannot race past the table's capacity.
      await client.query("SELECT pg_advisory_xact_lock(1112688469, 1380731209)");
      const clock = (await client.query<{ now: Date }>("SELECT NOW() AS now")).rows[0].now;
      const currentTime = new Date(clock).getTime();
      const currentTimeISO = new Date(currentTime).toISOString();
      const expiresAt = new Date(currentTime + policy.windowMs).toISOString();
      const existing = (await client.query("SELECT key FROM supadrive_rate_limit_windows WHERE key = $1", [key])).rows[0];
      if (!existing) {
        const total = (await client.query<{ count: string }>("SELECT COUNT(*) AS count FROM supadrive_rate_limit_windows")).rows[0];
        if (Number(total.count) >= this.maximumEntries) return { allowed: false, retryAfterSeconds: 60 };
      }
      const row = (await client.query<RateLimitRow>(`
        INSERT INTO supadrive_rate_limit_windows (key, count, expires_at)
        VALUES ($1, 1, $2)
        ON CONFLICT (key) DO UPDATE
        SET count = CASE
          WHEN supadrive_rate_limit_windows.expires_at <= $3 THEN 1
          WHEN supadrive_rate_limit_windows.count > $4 THEN supadrive_rate_limit_windows.count
          ELSE supadrive_rate_limit_windows.count + 1 END,
          expires_at = CASE WHEN supadrive_rate_limit_windows.expires_at <= $3
            THEN EXCLUDED.expires_at ELSE supadrive_rate_limit_windows.expires_at END
        RETURNING count, expires_at
      `, [key, expiresAt, currentTimeISO, policy.limit])).rows[0];
      const count = Number(row.count);
      const retryAfterSeconds = count > policy.limit
        ? Math.max(1, Math.ceil((new Date(row.expires_at).getTime() - currentTime) / 1_000))
        : 0;
      return { allowed: count <= policy.limit, retryAfterSeconds };
    });
  }

  async cleanup(): Promise<void> {
    await this.database.query(`
      DELETE FROM supadrive_rate_limit_windows WHERE expires_at <= NOW() AND key IN (
        SELECT key FROM supadrive_rate_limit_windows WHERE expires_at <= NOW() ORDER BY expires_at LIMIT 1000
      )
    `);
  }
}
