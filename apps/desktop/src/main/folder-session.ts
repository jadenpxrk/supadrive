import { createHash } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BackendAppConfig } from "../shared/backend-types";
import { appConfigForFilespace } from "../shared/product-mappers";
import { bandwidthLimitBytesPerSecond } from "../shared/preferences";
import type { AccountService } from "./account-service";
import { FolderService } from "./folder-service";
import {
  WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR,
  WINDOWS_HELPER_CLEANUP_ERROR,
} from "./windows-folder-backend";
import {
  folderReconnectNeedsManualRepair,
  folderServices,
  repoRoot,
  runtime,
} from "./desktop-runtime";

export function folderServiceFor(filespaceID: string): FolderService {
  const existing = folderServices.get(filespaceID);
  if (existing) {
    return existing;
  }
  // Key by user too, so another account on this Mac never inherits this
  // account's cache or pending uploads for a shared Space.
  const userID = runtime.sessionStore?.get().userID;
  const legacyKey = createHash("sha256").update(filespaceID).digest("hex");
  const key = userID ? createHash("sha256").update(`${userID}:${filespaceID}`).digest("hex") : legacyKey;
  const dataRoot = join(runtime.folderDataRoot, "Spaces", key);
  const legacyDataRoot = join(runtime.folderDataRoot, "Spaces", legacyKey);
  if (key !== legacyKey && !existsSync(dataRoot) && existsSync(legacyDataRoot)) {
    renameSync(legacyDataRoot, dataRoot);
  }
  const service = new FolderService(repoRoot, dataRoot, {
    thumbnailCacheDirectory: join(runtime.folderDataRoot, "Thumbnails", key),
  });
  folderServices.set(filespaceID, service);
  return service;
}

export async function removeLocalFileCopies(): Promise<void> {
  folderServices.clear();
  await Promise.all([
    rm(join(runtime.folderDataRoot, "Thumbnails"), { recursive: true, force: true }),
    rm(join(tmpdir(), "supadrive-thumbnails"), { recursive: true, force: true }),
  ]);
}

export function selectedFolderService(): FolderService {
  const filespaceID = runtime.sessionStore?.get().filespaceID;
  return filespaceID ? folderServiceFor(filespaceID) : runtime.legacyFolderService;
}

let maintainingFolders = false;

export async function maintainConnectedFolders(): Promise<void> {
  // Helper status calls can outlast the 5s interval; overlapping ticks would
  // start a second prepare that force-unmounts the first.
  if (maintainingFolders || runtime.folderReconnectStopped || runtime.prepareSupadriveFolderPromise) {
    return;
  }
  maintainingFolders = true;
  try {
    await maintainConnectedFoldersOnce();
  } finally {
    maintainingFolders = false;
  }
}

async function maintainConnectedFoldersOnce(): Promise<void> {
  const stored = runtime.sessionStore.get();
  if (
    stored.autoConnectFilespaceIDs.length === 0 ||
    !stored.teamID ||
    !stored.sessionToken ||
    stored.autoConnectFilespaceIDs.every((filespaceID) => folderReconnectNeedsManualRepair.has(filespaceID))
  ) {
    return;
  }

  let teamState: Awaited<ReturnType<AccountService["teamState"]>> | null = null;
  for (const filespaceID of stored.autoConnectFilespaceIDs) {
    if (folderReconnectNeedsManualRepair.has(filespaceID)) {
      continue;
    }
    const service = folderServiceFor(filespaceID);
    const status = await service.status();
    if (
      runtime.folderReconnectStopped
      || folderReconnectNeedsManualRepair.has(filespaceID)
      || !isCurrentAutoConnected(filespaceID, stored.teamID, stored.sessionToken)
    ) {
      continue;
    }
    if (isManualRepairStatus(status)) {
      folderReconnectNeedsManualRepair.add(filespaceID);
      continue;
    }
    if (status.state === "ready" || status.state === "connecting" || status.state === "needsPermission") {
      continue;
    }
    if (!isCurrentAutoConnected(filespaceID, stored.teamID, stored.sessionToken)) {
      continue;
    }
    if (!teamState) {
      teamState = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
      if (!isCurrentAutoConnected(filespaceID, stored.teamID, stored.sessionToken)) {
        continue;
      }
    }
    const config = appConfigForFilespace(teamState, filespaceID, stored.appConfig);
    const current = runtime.sessionStore.get();
    if (
      !hasFolderConfig(config)
      || runtime.folderReconnectStopped
      || folderReconnectNeedsManualRepair.has(filespaceID)
      || current.teamID !== stored.teamID
      || current.sessionToken !== stored.sessionToken
      || !current.autoConnectFilespaceIDs.includes(filespaceID)
      || runtime.prepareSupadriveFolderPromise
    ) {
      continue;
    }
    const prepare = service.prepare(config, {
      apiBaseURL: runtime.accountService.apiBaseURL(),
      sessionToken: stored.sessionToken,
      ...folderCachePrepareOptions(),
    });
    runtime.prepareSupadriveFolderPromise = prepare;
    try {
      const prepared = await prepare;
      if (isManualRepairStatus(prepared)) {
        folderReconnectNeedsManualRepair.add(filespaceID);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes("mount service is unavailable")
        || message === WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR
        || message === WINDOWS_HELPER_CLEANUP_ERROR
      ) {
        folderReconnectNeedsManualRepair.add(filespaceID);
      } else {
        console.error(`[folder-reconnect-failed] filespace=${filespaceID} ${message}`);
      }
    } finally {
      if (runtime.prepareSupadriveFolderPromise === prepare) {
        runtime.prepareSupadriveFolderPromise = null;
      }
    }
  }
}

export function startFolderConnectionMonitor(): void {
  runtime.folderReconnectStopped = false;
  if (runtime.folderReconnectTimer) {
    return;
  }
  void maintainConnectedFolders();
  runtime.folderReconnectTimer = setInterval(() => void maintainConnectedFolders(), 5_000);
}

export function resumeFolderConnectionMonitor(): void {
  startFolderConnectionMonitor();
}

export function stopFolderConnectionMonitor(): void {
  runtime.folderReconnectStopped = true;
  if (runtime.folderReconnectTimer) {
    clearInterval(runtime.folderReconnectTimer);
    runtime.folderReconnectTimer = null;
  }
}

export async function waitForFolderPrepare(): Promise<void> {
  const prepare = runtime.prepareSupadriveFolderPromise;
  if (!prepare) {
    return;
  }
  try {
    await prepare;
  } catch {
    // The caller is responsible for deciding whether a failed prepare matters.
  }
}

export async function stopConnectedFoldersForQuit(): Promise<void> {
  stopFolderConnectionMonitor();
  await waitForFolderPrepare();
  if (!runtime.sessionStore) {
    return;
  }
  const filespaceIDs = [...new Set([
    ...runtime.sessionStore.get().autoConnectFilespaceIDs,
    ...folderServices.keys(),
  ])];
  await Promise.all(filespaceIDs.map(async (filespaceID) => {
    try {
      await folderServiceFor(filespaceID).disconnect();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[folder-quit-stop-failed] filespace=${filespaceID} ${message}`);
    }
  }));
  await runtime.sessionStore.clearAutoConnectFilespaces();
}

export function folderCachePrepareOptions(): {
  cacheSizeBytes: number;
  cacheRootOverride?: string;
  downloadBytesPerSecond?: number;
  uploadBytesPerSecond?: number;
} {
  const preferences = runtime.preferencesStore.get();
  return {
    cacheSizeBytes: preferences.cacheSizeGiB * 1024 ** 3,
    cacheRootOverride: preferences.cacheLocation || undefined,
    downloadBytesPerSecond: bandwidthLimitBytesPerSecond(preferences.downloadLimitMbps) || undefined,
    uploadBytesPerSecond: bandwidthLimitBytesPerSecond(preferences.uploadLimitMbps) || undefined,
  };
}

export function hasFolderConfig(config: BackendAppConfig | null): config is BackendAppConfig {
  return Boolean(config?.bucket && config.region && config.controlKey && config.priorityKey);
}

function isCurrentAutoConnected(filespaceID: string, teamID: string, sessionToken: string): boolean {
  const current = runtime.sessionStore.get();
  return current.teamID === teamID
    && current.sessionToken === sessionToken
    && current.autoConnectFilespaceIDs.includes(filespaceID);
}

function isManualRepairStatus(status: Awaited<ReturnType<FolderService["status"]>>): boolean {
  return status.state === "error"
    && (
      status.message?.includes("could not verify its folder component identity")
      || status.message === WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR
      || status.message === WINDOWS_HELPER_CLEANUP_ERROR
    );
}
