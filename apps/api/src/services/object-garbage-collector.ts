import { randomUUID } from "node:crypto";

import type { FileSpaceObjectStore } from "../storage/file-space-object-store.js";
import type { FileSpaceGarbageCandidate, FileSpaceStore } from "../store/file-space-store.js";

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_MAX_BATCHES = 10;
const DEFAULT_TIME_BUDGET_MS = 5_000;
const DEFAULT_CLAIM_LEASE_MS = 10 * 60_000;

type GarbageStore = Pick<FileSpaceStore,
  | "claimFileSpaceGarbageCandidates"
  | "retryFileSpaceGarbageCandidate"
  | "completeFileSpaceGarbageCandidate"
>;

export type ObjectGarbageCollectionOptions = {
  now?: () => Date;
  batchSize?: number;
  maxBatches?: number;
  timeBudgetMs?: number;
  claimLeaseMs?: number;
};

export async function collectObjectGarbage(
  store: GarbageStore,
  objectStore: Pick<FileSpaceObjectStore, "deleteObject">,
  fileSpaceID?: string,
  options: ObjectGarbageCollectionOptions = {},
): Promise<{ deleted: number; failed: number }> {
  const now = options.now ?? (() => new Date());
  const batchSize = Math.min(Math.max(options.batchSize ?? DEFAULT_BATCH_SIZE, 1), 1_000);
  const maxBatches = Math.min(Math.max(options.maxBatches ?? DEFAULT_MAX_BATCHES, 1), 100);
  const timeBudgetMs = Math.min(Math.max(options.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS, 1), 60_000);
  const claimLeaseMs = Math.min(Math.max(options.claimLeaseMs ?? DEFAULT_CLAIM_LEASE_MS, 1_000), 60 * 60_000);
  const startedAt = Date.now();
  let deleted = 0;
  let failed = 0;

  for (let batch = 0; batch < maxBatches && Date.now() - startedAt < timeBudgetMs; batch += 1) {
    const claimNow = now();
    const claimToken = `gc_${randomUUID()}`;
    const candidates = await store.claimFileSpaceGarbageCandidates({
      fileSpaceID,
      limit: batchSize,
      now: claimNow,
      claimToken,
      claimExpiresAt: new Date(claimNow.getTime() + claimLeaseMs),
    });
    if (candidates.length === 0) break;

    for (const candidate of candidates) {
      if (!isObjectKeyUnderPrefix(candidate.objectKey, candidate.storagePrefix)) {
        await store.retryFileSpaceGarbageCandidate({ candidate, now: now(), error: "garbage candidate key is outside its storage prefix" });
        failed += 1;
        continue;
      }
      if (Date.now() - startedAt >= timeBudgetMs) {
        await store.retryFileSpaceGarbageCandidate({ candidate, now: now(), error: "garbage collector time budget exceeded" });
        failed += 1;
        continue;
      }
      try {
        await objectStore.deleteObject({
          bucket: candidate.bucket,
          region: candidate.region,
          endpointURL: candidate.endpointURL,
          objectKey: candidate.objectKey,
          versionID: candidate.objectVersionID,
        });
        await store.completeFileSpaceGarbageCandidate(candidate);
        deleted += 1;
      } catch (error) {
        failed += 1;
        await store.retryFileSpaceGarbageCandidate({ candidate, now: now(), error: deletionErrorMessage(error) });
        logDeletionFailure(candidate, error);
      }
    }
  }

  return { deleted, failed };
}

function deletionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isObjectKeyUnderPrefix(objectKey: string, prefix: string): boolean {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");
  return normalizedPrefix.length > 0 && objectKey.startsWith(`${normalizedPrefix}/`);
}

function logDeletionFailure(candidate: FileSpaceGarbageCandidate, error: unknown): void {
  console.error("filespace object deletion failed", {
    fileSpaceID: candidate.fileSpaceID,
    objectKey: candidate.objectKey,
    error,
  });
}
