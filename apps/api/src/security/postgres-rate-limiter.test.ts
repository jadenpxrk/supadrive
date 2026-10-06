import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { runMigrations } from "../db/migrations.js";
import { PostgresDatabase } from "../db/postgres.js";
import { PostgresRequestRateLimiter } from "./postgres-rate-limiter.js";

describe("PostgresRequestRateLimiter", () => {
  it("shares limits across instances and resets expired windows", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const firstInstance = new PostgresRequestRateLimiter(database);
      const secondInstance = new PostgresRequestRateLimiter(database);
      const policy = { limit: 2, windowMs: 60_000 };

      await expect(firstInstance.consume("login:test", policy)).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
      await expect(secondInstance.consume("login:test", policy)).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
      await expect(firstInstance.consume("login:test", policy)).resolves.toEqual({
        allowed: false,
        retryAfterSeconds: 60,
      });

      await database.query("UPDATE supadrive_rate_limit_windows SET expires_at = '2000-01-01' WHERE key = 'login:test'");
      await expect(secondInstance.consume("login:test", policy)).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
    } finally {
      await database.close();
    }
  });

  it("bounds new keys, preserves active counters and sweeps only expired rows", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const limiter = new PostgresRequestRateLimiter(database, 2);
      const policy = { limit: 1, windowMs: 60_000 };
      await limiter.consume("first", policy);
      await limiter.consume("second", policy);
      expect((await limiter.consume("third", policy)).allowed).toBe(false);
      expect((await limiter.consume("first", policy)).allowed).toBe(false);
      await database.query("UPDATE supadrive_rate_limit_windows SET expires_at = '2000-01-01' WHERE key = 'second'");
      await limiter.cleanup();
      expect((await limiter.consume("third", policy)).allowed).toBe(true);
      expect((await limiter.consume("first", policy)).allowed).toBe(false);
    } finally { await database.close(); }
  });
});

function testDatabase(): PostgresDatabase {
  const memory = newDb({ noAstCoverageCheck: true });
  const trimImpl = (value: string | null) => (value ?? "").trim();
  memory.public.registerFunction({
    name: "trim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "btrim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    implementation: () => 1,
  });
  const adapter = memory.adapters.createPg();
  return new PostgresDatabase(new adapter.Pool());
}
