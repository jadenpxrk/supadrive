import { clipboard, nativeImage } from "electron";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type {
  CreateSpaceFolderInput,
  DeleteSpaceItemInput,
  ListSpaceDirectoryInput,
  PrepareSupadriveFolderInput,
  SetSpaceItemGrantInput,
  SpaceAISearch,
  SpaceDirectory,
  SpaceItemGrants,
  SpaceItemLink,
  SpaceTrash,
} from "../shared/product-types";
import { appConfigForFilespace } from "../shared/product-mappers";
import { folderReconnectNeedsManualRepair, runtime } from "./desktop-runtime";
import {
  folderCachePrepareOptions,
  folderServiceFor,
  hasFolderConfig,
  selectedFolderService,
  waitForFolderPrepare,
} from "./folder-session";
import {
  WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR,
  WINDOWS_HELPER_CLEANUP_ERROR,
} from "./windows-folder-backend";
import { listRemoteSpaceDirectory, mapSpaceTrash, registerHandle, requireSelectedSpaceScope, requireSignedInTeam, resolveSpaceItemID } from "./ipc-helpers";

async function shareImportedThumbnails(
  service: ReturnType<typeof selectedFolderService>,
  copied: string[],
  destination: string,
  scope: ReturnType<typeof requireSelectedSpaceScope>,
): Promise<void> {
  for (const file of copied) {
    const path = `${destination.replace(/\/$/, "")}/${basename(file)}`;
    if (!/\.(mov|mp4|m4v|avi|mkv|webm|jpe?g|png|heic|heif|gif|webp|tiff?|pdf)$/i.test(path)) continue;
    const image = await service.getSpaceThumbnail(path);
    if (!image) continue;
    const jpeg = nativeImage.createFromDataURL(image).toJPEG(70);
    if (jpeg.length > 128 * 1024) continue;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      try {
        const shared = await runtime.accountService.sharedThumbnail(scope, path);
        if (!shared.jpeg) await runtime.accountService.publishThumbnail(scope, path, shared.objectKey, jpeg.toString("base64"));
        break;
      } catch {
        await delay(2_000);
      }
    }
  }
}

export function registerFolderIpc(): void {
  const watchers = new Map<number, { id: string; controller: AbortController }>();
  registerHandle("supadrive:watchSpaceChanges", (event, id: string, enabled: boolean) => {
    if (typeof id !== "string" || id.length > 100) throw new Error("Invalid subscription");
    const previous = watchers.get(event.sender.id);
    if (!enabled && previous?.id !== id) return;
    previous?.controller.abort();
    watchers.delete(event.sender.id);
    if (!enabled) return;
    const scope = requireSelectedSpaceScope();
    const controller = new AbortController();
    const sender = event.sender;
    watchers.set(sender.id, { id, controller });
    const stop = () => controller.abort();
    sender.once("destroyed", stop);
    void (async () => {
      try {
        while (!controller.signal.aborted) {
          try {
            await runtime.accountService.watchSpaceChanges(scope, controller.signal, () => {
              const current = runtime.sessionStore.get();
              if (current.filespaceID !== scope.fileSpaceID || current.sessionToken !== scope.sessionToken) return controller.abort();
              if (!sender.isDestroyed()) sender.send("supadrive:spaceChanged", id);
            });
          } catch (error) {
            if (!controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
              console.warn(`[space-watch-failed] filespace=${scope.fileSpaceID}`, error);
            }
          }
          await delay(1_000, undefined, { signal: controller.signal }).catch(() => undefined);
        }
      } finally {
        sender.removeListener("destroyed", stop);
        if (watchers.get(sender.id)?.id === id) watchers.delete(sender.id);
      }
    })();
  });
  registerHandle("supadrive:prepareSupadriveFolder", async (_event, input: PrepareSupadriveFolderInput) => {
    if (runtime.folderReconnectStopped) {
      throw new Error("Supadrive Folder is unavailable while the account is signing out.");
    }
    if (runtime.prepareSupadriveFolderPromise) {
      throw new Error("Supadrive Folder is already connecting.");
    }
    const prepare = (async () => {
      await runtime.accountService.ensureStarted();
      let stored = runtime.sessionStore.get();
      let folderConfig = stored.appConfig;
      if (!folderConfig || folderConfig.fileSpaceID !== input.filespaceID || !hasFolderConfig(folderConfig)) {
        if (!stored.teamID || !stored.sessionToken) {
          throw new Error("Choose a filespace before preparing Supadrive Folder.");
        }
        const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
        folderConfig = appConfigForFilespace(state, input.filespaceID, folderConfig);
      }
      if (!folderConfig || folderConfig.fileSpaceID !== input.filespaceID) {
        throw new Error("Choose a filespace before preparing Supadrive Folder.");
      }
      if (!hasFolderConfig(folderConfig)) {
        throw new Error("This folder is missing its storage config. Update Supadrive API, then try connecting again.");
      }
      if (stored.filespaceID === input.filespaceID) {
        await runtime.sessionStore.setFilespace(input.filespaceID, folderConfig);
        stored = runtime.sessionStore.get();
      }
      const status = await folderServiceFor(input.filespaceID).prepare(folderConfig, {
        apiBaseURL: runtime.accountService.apiBaseURL(),
        sessionToken: stored.sessionToken ?? undefined,
        ...folderCachePrepareOptions(),
      });
      if (status.state === "ready" || status.state === "connecting") {
        await runtime.sessionStore.setAutoConnectFilespace(input.filespaceID);
      }
      if (
        status.state === "error"
        && (
          status.message?.includes("could not verify its folder component identity")
          || status.message === WINDOWS_CACHE_ROOT_OVERRIDE_UNSUPPORTED_ERROR
          || status.message === WINDOWS_HELPER_CLEANUP_ERROR
        )
      ) {
        folderReconnectNeedsManualRepair.add(input.filespaceID);
      } else {
        folderReconnectNeedsManualRepair.delete(input.filespaceID);
      }
      return status;
    })();
    runtime.prepareSupadriveFolderPromise = prepare;
    try {
      return await prepare;
    } finally {
      if (runtime.prepareSupadriveFolderPromise === prepare) {
        runtime.prepareSupadriveFolderPromise = null;
      }
    }
  });

  registerHandle("supadrive:disconnectSupadriveFolder", async (_event, input: PrepareSupadriveFolderInput) => {
    if (!input?.filespaceID || typeof input.filespaceID !== "string") {
      throw new Error("Choose a Space before disconnecting it.");
    }
    const service = folderServiceFor(input.filespaceID);
    folderReconnectNeedsManualRepair.add(input.filespaceID);
    try {
      await runtime.sessionStore.removeAutoConnectFilespace(input.filespaceID);
      await waitForFolderPrepare();
      const current = await service.status();
      if (current.state === "notPrepared") {
        return current;
      }
      return await service.disconnect();
    } finally {
      folderReconnectNeedsManualRepair.delete(input.filespaceID);
    }
  });

  registerHandle("supadrive:getSupadriveFolderStatus", () => selectedFolderService().status());
  registerHandle("supadrive:openSupadriveFolder", (_event, spacePath?: string) =>
    selectedFolderService().openFolder(typeof spacePath === "string" ? spacePath : "/"),
  );
  registerHandle("supadrive:openFilespaceFolder", (_event, filespaceID: string) => {
    if (typeof filespaceID !== "string" || !filespaceID.trim()) {
      throw new Error("Choose a Space before opening Finder.");
    }
    return folderServiceFor(filespaceID).openFolder();
  });
  registerHandle("supadrive:openSpaceFile", async (_event, spacePath: string) => {
    if (typeof spacePath !== "string" || !spacePath.trim()) {
      throw new Error("Choose a file to open.");
    }
    await selectedFolderService().openSpaceFile(spacePath);
  });
  registerHandle("supadrive:openFileSystemExtensions", () => selectedFolderService().openFileSystemExtensions());
  registerHandle("supadrive:chooseFiles", async (_event, destinationPath?: string) => {
    const service = selectedFolderService();
    const scope = requireSelectedSpaceScope();
    const copied = await service.chooseFiles(typeof destinationPath === "string" ? destinationPath : "/");
    if (copied[0]) {
      await runtime.sessionStore.setFirstLocalFile(copied[0]);
    }
    void shareImportedThumbnails(service, copied, destinationPath ?? "/", scope).catch(() => undefined);
    return service.uploadStatus();
  });
  registerHandle("supadrive:importFiles", async (_event, paths: string[], destinationPath?: string) => {
    const service = selectedFolderService();
    const scope = requireSelectedSpaceScope();
    const copied = await service.importFiles(
      Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string") : [],
      typeof destinationPath === "string" ? destinationPath : "/",
    );
    if (copied[0]) {
      await runtime.sessionStore.setFirstLocalFile(copied[0]);
    }
    void shareImportedThumbnails(service, copied, destinationPath ?? "/", scope).catch(() => undefined);
    return service.uploadStatus();
  });
  registerHandle("supadrive:getUploadStatus", async () => {
    return selectedFolderService().uploadStatus();
  });
  registerHandle("supadrive:listSpaceFiles", async () => {
    return selectedFolderService().listSpaceFiles();
  });
  registerHandle("supadrive:searchSpace", async (_event, query: string): Promise<SpaceAISearch> => {
    if (typeof query !== "string" || query.trim().length < 3) {
      throw new Error("Describe what you remember using at least three characters.");
    }
    return runtime.accountService.searchFileSpace(requireSelectedSpaceScope(), query.trim());
  });
  registerHandle(
    "supadrive:listSpaceDirectory",
    async (_event, input?: ListSpaceDirectoryInput): Promise<SpaceDirectory> => {
      const path = input?.path ?? "/";
      const remoteRequest = listRemoteSpaceDirectory(path);
      let local: SpaceDirectory | null = null;
      let localError: unknown;
      try {
        local = await selectedFolderService().listSpaceDirectory(path);
      } catch (error) {
        localError = error;
      }
      const remote = await remoteRequest;
      if (remote) {
        const entries = new Map((local?.entries ?? []).map((entry) => [entry.path, entry]));
        for (const entry of remote.entries) entries.set(entry.path, entry);
        return {
          path: remote.path,
          entries: [...entries.values()].sort((left, right) =>
            left.kind === right.kind ? left.name.localeCompare(right.name) : left.kind === "directory" ? -1 : 1),
        };
      }
      if (local) {
        return local;
      }
      throw localError;
    },
  );
  registerHandle("supadrive:getSpaceThumbnail", async (_event, spacePath: string, sharedOnly = false): Promise<string | null> => {
    if (typeof spacePath !== "string") {
      return null;
    }
    const service = selectedFolderService();
    const scope = requireSelectedSpaceScope();
    const shared = await runtime.accountService.sharedThumbnail(scope, spacePath).catch(() => null);
    if (shared?.jpeg) return `data:image/jpeg;base64,${shared.jpeg}`;
    if (sharedOnly || shared?.uploading) return null;
    const local = await service.getSpaceThumbnail(spacePath);
    if (local && shared) {
      const jpeg = nativeImage.createFromDataURL(local).toJPEG(70);
      if (jpeg.length <= 128 * 1024) {
        await runtime.accountService.publishThumbnail(scope, spacePath, shared.objectKey, jpeg.toString("base64")).catch(() => undefined);
      }
    }
    return local;
  });
  registerHandle(
    "supadrive:createSpaceFolder",
    async (_event, input: CreateSpaceFolderInput): Promise<SpaceDirectory> => {
      if (!input?.path || typeof input.path !== "string") {
        throw new Error("Choose a folder name.");
      }
      return selectedFolderService().createSpaceFolder(input.path);
    },
  );
  registerHandle(
    "supadrive:deleteSpaceItem",
    async (_event, input: DeleteSpaceItemInput): Promise<SpaceDirectory> => {
      if (!input?.path || typeof input.path !== "string") {
        throw new Error("Choose an item to delete.");
      }
      // The renderer may still show a list from the Space it just switched away from.
      if (typeof input.filespaceID !== "string" || input.filespaceID !== runtime.sessionStore.get().filespaceID) {
        throw new Error("This Space changed. Refresh and try again.");
      }
      return folderServiceFor(input.filespaceID).deleteSpaceItem(input.path);
    },
  );
  registerHandle("supadrive:listSpaceTrash", async (): Promise<SpaceTrash> => {
    const scope = requireSelectedSpaceScope();
    const trash = await runtime.accountService.fileSpaceTrash(scope.teamID, scope.workspaceID, scope.fileSpaceID, scope.sessionToken);
    return mapSpaceTrash(trash);
  });
  registerHandle("supadrive:restoreSpaceTrashItem", async (_event, itemID: string): Promise<SpaceTrash> => {
    if (typeof itemID !== "string" || !itemID.trim()) {
      throw new Error("Choose an item to restore.");
    }
    const scope = requireSelectedSpaceScope();
    const trash = await runtime.accountService.fileSpaceTrash(scope.teamID, scope.workspaceID, scope.fileSpaceID, scope.sessionToken);
    const item = trash.items.find((candidate) => candidate.id === itemID);
    if (!item) {
      throw new Error("That item is no longer in the trash.");
    }
    await runtime.accountService.restoreFileSpaceItem(scope.teamID, scope.workspaceID, scope.fileSpaceID, itemID, {
      deviceID: runtime.deviceID,
      idempotencyKey: randomUUID(),
      baseRevision: trash.revision,
      baseVersion: item.version,
    }, scope.sessionToken);
    return mapSpaceTrash(await runtime.accountService.fileSpaceTrash(scope.teamID, scope.workspaceID, scope.fileSpaceID, scope.sessionToken));
  });
  registerHandle("supadrive:emptySpaceTrash", async (): Promise<SpaceTrash> => {
    const scope = requireSelectedSpaceScope();
    await runtime.accountService.emptyFileSpaceTrash(scope.teamID, scope.workspaceID, scope.fileSpaceID, scope.sessionToken);
    return { items: [] };
  });
  registerHandle("supadrive:getSpaceItemGrants", async (_event, path: string): Promise<SpaceItemGrants> => {
    if (typeof path !== "string" || !path.trim()) {
      throw new Error("Choose a folder to share.");
    }
    const scope = requireSelectedSpaceScope();
    const itemID = await resolveSpaceItemID(scope, path);
    const result = await runtime.accountService.fileSpaceItemGrants(scope.teamID, scope.workspaceID, scope.fileSpaceID, itemID, scope.sessionToken);
    return { itemID, grants: result.grants };
  });
  registerHandle("supadrive:setSpaceItemGrant", async (_event, input: SetSpaceItemGrantInput): Promise<void> => {
    if (!input?.path || typeof input.path !== "string" || typeof input.userID !== "string") {
      throw new Error("Choose a folder to share.");
    }
    const scope = requireSelectedSpaceScope();
    const itemID = await resolveSpaceItemID(scope, input.path);
    await runtime.accountService.setFileSpaceItemGrant(
      scope.teamID, scope.workspaceID, scope.fileSpaceID, itemID, input.userID, input.access, scope.sessionToken,
    );
  });
  registerHandle("supadrive:copySpaceItemLink", async (_event, path: string): Promise<SpaceItemLink> => {
    if (typeof path !== "string" || !path.trim()) {
      throw new Error("Choose an item to link.");
    }
    const scope = requireSelectedSpaceScope();
    const itemID = await resolveSpaceItemID(scope, path);
    const link = await runtime.accountService.createFileSpaceItemLink(scope.teamID, scope.workspaceID, scope.fileSpaceID, itemID, scope.sessionToken);
    clipboard.writeText(link.url);
    return { url: link.url };
  });
  registerHandle("supadrive:getPinnedSpacePaths", async (): Promise<{ paths: string[] }> => ({
    paths: await selectedFolderService().pinnedPaths(),
  }));
  registerHandle("supadrive:unpinAllSpacePaths", async (): Promise<{ paths: string[] }> => {
    await selectedFolderService().unpinAll();
    return { paths: await selectedFolderService().pinnedPaths() };
  });
  registerHandle("supadrive:dropSpaceCache", async (): Promise<void> => {
    await selectedFolderService().dropCache();
  });
}
