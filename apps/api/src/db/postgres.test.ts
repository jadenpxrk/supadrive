import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { describe, expect, it } from "vitest";

import { PostgresDatabase } from "./postgres.js";

type StubPool = {
  readonly name: string;
  readonly queries: string[];
  readonly clientQueries: string[];
  released: number;
  ended: number;
  query<T extends QueryResultRow = QueryResultRow>(text: string): Promise<QueryResult<T>>;
  connect(): Promise<PoolClient>;
  end(): Promise<void>;
};

function createStubPool(name: string): StubPool {
  const pool: StubPool = {
    name,
    queries: [],
    clientQueries: [],
    released: 0,
    ended: 0,
    async query<T extends QueryResultRow = QueryResultRow>(text: string): Promise<QueryResult<T>> {
      pool.queries.push(text);
      return {
        command: "SELECT",
        rowCount: 1,
        oid: 0,
        fields: [],
        rows: [{ pool: name } as unknown as T],
      };
    },
    async connect(): Promise<PoolClient> {
      const client = {
        async query<T extends QueryResultRow = QueryResultRow>(text: string): Promise<QueryResult<T>> {
          pool.clientQueries.push(text);
          return {
            command: text.split(" ")[0] ?? "SELECT",
            rowCount: 1,
            oid: 0,
            fields: [],
            rows: [{ pool: name } as unknown as T],
          };
        },
        release(): void {
          pool.released += 1;
        },
      };
      return client as unknown as PoolClient;
    },
    async end(): Promise<void> {
      pool.ended += 1;
    },
  };
  return pool;
}

describe("PostgresDatabase", () => {
  it("routes readQuery and readTransaction round-robin across read replicas", async () => {
    const primary = createStubPool("primary");
    const readA = createStubPool("read-a");
    const readB = createStubPool("read-b");
    const db = new PostgresDatabase(primary, [readA, readB]);

    expect(db.hasReadReplicas()).toBe(true);

    const r1 = await db.readQuery<{ pool: string }>("SELECT 1");
    const r2 = await db.readQuery<{ pool: string }>("SELECT 2");
    const r3 = await db.readQuery<{ pool: string }>("SELECT 3");
    expect([r1.rows[0]?.pool, r2.rows[0]?.pool, r3.rows[0]?.pool]).toEqual(["read-a", "read-b", "read-a"]);
    expect(primary.queries).toEqual([]);

    const t1 = await db.readTransaction((client) => client.query<{ pool: string }>("SELECT 4"));
    const t2 = await db.readTransaction((client) => client.query<{ pool: string }>("SELECT 5"));
    expect([t1.rows[0]?.pool, t2.rows[0]?.pool]).toEqual(["read-b", "read-a"]);
    expect(readA.clientQueries).toEqual(["BEGIN", "SELECT 5", "COMMIT"]);
    expect(readB.clientQueries).toEqual(["BEGIN", "SELECT 4", "COMMIT"]);
    expect(readA.released).toBe(1);
    expect(readB.released).toBe(1);
    expect(primary.clientQueries).toEqual([]);

    await db.query("INSERT INTO t VALUES (1)");
    expect(primary.queries).toEqual(["INSERT INTO t VALUES (1)"]);
  });

  it("falls back to primary when no read replicas are configured", async () => {
    const primary = createStubPool("primary");
    const db = new PostgresDatabase(primary);

    expect(db.hasReadReplicas()).toBe(false);

    const readResult = await db.readQuery<{ pool: string }>("SELECT 1");
    expect(readResult.rows[0]?.pool).toBe("primary");
    expect(primary.queries).toEqual(["SELECT 1"]);

    const txResult = await db.readTransaction((client) => client.query<{ pool: string }>("SELECT 2"));
    expect(txResult.rows[0]?.pool).toBe("primary");
    expect(primary.clientQueries).toEqual(["BEGIN", "SELECT 2", "COMMIT"]);
    expect(primary.released).toBe(1);
  });

  it("uses REPEATABLE READ READ ONLY and rolls back on error when enabled", async () => {
    const primary = createStubPool("primary");
    const read = createStubPool("read");
    const db = new PostgresDatabase(primary, [read], { repeatableReadOnly: true });

    await db.readTransaction((client) => client.query("SELECT 1"));
    expect(read.clientQueries).toEqual([
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SELECT 1",
      "COMMIT",
    ]);
    expect(read.released).toBe(1);

    await expect(
      db.readTransaction(async (client) => {
        await client.query("SELECT 2");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(read.clientQueries).toEqual([
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SELECT 1",
      "COMMIT",
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "SELECT 2",
      "ROLLBACK",
    ]);
    expect(read.released).toBe(2);
  });

  it("closes primary and all read pools", async () => {
    const primary = createStubPool("primary");
    const readA = createStubPool("read-a");
    const readB = createStubPool("read-b");
    const db = new PostgresDatabase(primary, [readA, readB]);

    await db.close();

    expect(primary.ended).toBe(1);
    expect(readA.ended).toBe(1);
    expect(readB.ended).toBe(1);
  });
});
