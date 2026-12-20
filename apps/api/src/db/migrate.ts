import { loadConfig } from "../config.js";
import { runMigrations } from "./migrations.js";
import { PostgresDatabase } from "./postgres.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const migrationURL = config.databaseDirectURL ?? config.databaseURL;
  if (!migrationURL) {
    throw new Error("DATABASE_URL is required to run API database migrations.");
  }
  const database = PostgresDatabase.fromConnectionString(migrationURL, {
    max: 2,
    connectionTimeoutMs: config.databasePool?.connectionTimeoutMs,
    queryTimeoutMs: config.databasePool?.queryTimeoutMs,
  });
  try {
    const applied = await runMigrations(database);
    console.log(`supadrive api migrations applied=${applied.length}`);
  } finally {
    await database.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
