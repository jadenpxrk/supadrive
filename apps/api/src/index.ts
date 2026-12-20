import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { runMigrations } from "./db/migrations.js";
import { PostgresDatabase } from "./db/postgres.js";
import { collectObjectGarbage } from "./services/object-garbage-collector.js";
import { PostgresFileSpaceEventBroker } from "./services/file-space-events.js";
import { PostgresRequestRateLimiter } from "./security/postgres-rate-limiter.js";
import { S3StorageGrantIssuer } from "./storage/s3-storage-grant-issuer.js";
import { S3FileSpaceObjectStore } from "./storage/s3-file-space-object-store.js";
import { PostgresAccountStore } from "./store/postgres-account-store.js";

const config = loadConfig();
const database = config.databaseURL
  ? PostgresDatabase.fromConnectionString(config.databaseURL, {
      ...config.databasePool,
      readConnectionStrings: config.databaseReadURLs,
    })
  : undefined;
const store = database ? new PostgresAccountStore(database) : undefined;
const rateLimiter = database ? new PostgresRequestRateLimiter(database) : undefined;
const directDatabaseURL = config.databaseDirectURL ?? config.databaseURL;
const fileSpaceEvents = directDatabaseURL && database
  ? new PostgresFileSpaceEventBroker(directDatabaseURL, database)
  : undefined;
const storageCredentials = {
  accessKeyId: config.storage.accessKeyID,
  secretAccessKey: config.storage.secretAccessKey,
  sessionToken: config.storage.sessionToken,
};
const fileSpaceObjectStore = new S3FileSpaceObjectStore(storageCredentials);

if (database && store) {
  if (config.databaseDirectURL && config.databaseDirectURL !== config.databaseURL) {
    const directDatabase = PostgresDatabase.fromConnectionString(config.databaseDirectURL, {
      max: 2,
      connectionTimeoutMs: config.databasePool?.connectionTimeoutMs,
      queryTimeoutMs: config.databasePool?.queryTimeoutMs,
    });
    try {
      await runMigrations(directDatabase);
    } finally {
      await directDatabase.close();
    }
  } else {
    await runMigrations(database);
  }
  await store.rebindHostedStorage(config.storage);
}

if (fileSpaceEvents) {
  void fileSpaceEvents.start().catch((error) => {
    console.error("postgres event listener failed to start", error);
  });
}

const app = createApp({
  config,
  store,
  storageGrantIssuer: new S3StorageGrantIssuer(storageCredentials),
  fileSpaceObjectStore,
  readiness: database,
  rateLimiter,
  fileSpaceEvents,
});

const server = serve({
  fetch: app.fetch,
  hostname: config.host,
  port: config.port,
});

console.log(`supadrive api listening on ${config.host ?? "0.0.0.0"}:${config.port}`);

let maintenancePromise: Promise<void> | undefined;
async function runStorageMaintenance(): Promise<void> {
  if (!store) return;
  if (maintenancePromise) return maintenancePromise;
  maintenancePromise = (async () => {
    const results = await Promise.allSettled([
      store.purgeExpiredFileSpaces(new Date(), config.storage),
      collectObjectGarbage(store, fileSpaceObjectStore),
      rateLimiter?.cleanup(),
    ]);
    for (const result of results) {
      if (result.status === "rejected") console.error("filespace storage maintenance failed", result.reason);
    }
  })().finally(() => { maintenancePromise = undefined; });
  return maintenancePromise;
}
void runStorageMaintenance();
const storageMaintenanceTimer = setInterval(() => void runStorageMaintenance(), 60_000);
storageMaintenanceTimer.unref();

let shutdownPromise: Promise<void> | undefined;

async function shutdown(): Promise<void> {
  if (shutdownPromise) {
    return shutdownPromise;
  }
  shutdownPromise = (async () => {
    clearInterval(storageMaintenanceTimer);
    const forceClose = setTimeout(() => {
      if ("closeAllConnections" in server && typeof server.closeAllConnections === "function") {
        server.closeAllConnections();
      }
    }, 10_000);
    forceClose.unref();
    try {
      try {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      } finally {
        await maintenancePromise;
        await fileSpaceEvents?.close();
        await database?.close();
      }
    } finally {
      clearTimeout(forceClose);
    }
  })();
  return shutdownPromise;
}

function handleShutdownSignal(): void {
  void shutdown().catch((error) => {
    console.error("supadrive api shutdown failed", error);
    process.exitCode = 1;
  });
}

process.once("SIGINT", handleShutdownSignal);
process.once("SIGTERM", handleShutdownSignal);
