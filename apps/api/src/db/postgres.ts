import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

export type PostgresPoolOptions = {
  max?: number;
  readMax?: number;
  idleTimeoutMs?: number;
  connectionTimeoutMs?: number;
  queryTimeoutMs?: number;
  readConnectionStrings?: string[];
};

export type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
};

export type Database = Queryable & {
  readQuery<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  transaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T>;
  readTransaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T>;
  hasReadReplicas(): boolean;
  close(): Promise<void>;
  check(): Promise<void>;
};

type PoolLike = Queryable & {
  connect(): Promise<PoolClient>;
  end(): Promise<void>;
};

export class PostgresDatabase implements Database {
  private nextReadPoolIndex = 0;

  constructor(
    private readonly pool: PoolLike,
    private readonly readPools: PoolLike[] = [],
    private readonly options?: { repeatableReadOnly?: boolean },
  ) {}

  static fromConnectionString(databaseURL: string, options?: PostgresPoolOptions): PostgresDatabase {
    const sharedOptions = {
      idleTimeoutMillis: options?.idleTimeoutMs,
      connectionTimeoutMillis: options?.connectionTimeoutMs,
      query_timeout: options?.queryTimeoutMs,
    };
    const primary = new Pool({
      connectionString: databaseURL,
      max: options?.max,
      ...sharedOptions,
    });
    const readPools = (options?.readConnectionStrings ?? []).map((connectionString) => new Pool({
      connectionString,
      max: options?.readMax ?? options?.max,
      ...sharedOptions,
    }));
    return new PostgresDatabase(primary, readPools, { repeatableReadOnly: true });
  }

  async query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return await this.pool.query<T>(text, params);
  }

  async readQuery<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
    return await this.selectReadPool().query<T>(text, params);
  }

  async transaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T> {
    return await this.runTransaction(this.pool, "BEGIN", fn);
  }

  async readTransaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T> {
    const beginStatement = this.options?.repeatableReadOnly
      ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
      : "BEGIN";
    return await this.runTransaction(this.selectReadPool(), beginStatement, fn);
  }

  hasReadReplicas(): boolean {
    return this.readPools.length > 0;
  }

  async close(): Promise<void> {
    await Promise.all([this.pool.end(), ...this.readPools.map((pool) => pool.end())]);
  }

  async check(): Promise<void> {
    await this.query("SELECT 1");
  }

  private selectReadPool(): PoolLike {
    if (this.readPools.length === 0) {
      return this.pool;
    }
    const pool = this.readPools[this.nextReadPoolIndex];
    this.nextReadPoolIndex = (this.nextReadPoolIndex + 1) % this.readPools.length;
    return pool ?? this.pool;
  }

  private async runTransaction<T>(pool: PoolLike, beginStatement: string, fn: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query(beginStatement);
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
}
