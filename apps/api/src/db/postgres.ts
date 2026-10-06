import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
};

export type Database = Queryable & {
  transaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  check(): Promise<void>;
};

type PoolLike = Queryable & {
  connect(): Promise<PoolClient>;
  end(): Promise<void>;
};

export class PostgresDatabase implements Database {
  constructor(private readonly pool: PoolLike) {}

  static fromConnectionString(databaseURL: string): PostgresDatabase {
    return new PostgresDatabase(new Pool({ connectionString: databaseURL }));
  }

  async query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return await this.pool.query<T>(text, params);
  }

  async transaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async check(): Promise<void> {
    await this.query("SELECT 1");
  }
}
