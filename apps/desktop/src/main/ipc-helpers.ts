import { ipcMain } from "electron";
import type { IpcMainInvokeEvent } from "electron";

import { normalizeSpacePath } from "./space-path";
import type { SpaceDirectory, SpaceTrash } from "../shared/product-types";
import { spaceEntriesFromRemoteItems } from "./space-directory-items";
import { runtime } from "./desktop-runtime";
import { isTrustedRendererURL } from "./main-window";

export function isTrustedIpcSender(event: IpcMainInvokeEvent): boolean {
  const senderURL = event.senderFrame?.url;
  if (!senderURL || !isTrustedRendererURL(senderURL)) {
    return false;
  }
  return (
    event.sender === runtime.mainWindow?.webContents
    || event.sender === runtime.spotlightWindow?.webContents
  );
}

export function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedIpcSender(event)) {
    throw new Error("Blocked IPC request from an untrusted renderer.");
  }
}

// Spotlight shares the preload but only needs read-only lookups and its own
// window controls. Keep account, member, and file-mutation calls main-window only.
const spotlightChannels = new Set([
  "supadrive:getSupadriveFolderStatus",
  "supadrive:getTheme",
  "supadrive:hideSpotlight",
  "supadrive:listFilespaces",
  "supadrive:listSpaceFiles",
  "supadrive:listWorkspaces",
  "supadrive:openSpaceFile",
  "supadrive:resizeSpotlight",
  "supadrive:spotlightAction",
]);

export function registerHandle<Args extends unknown[], Result>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedIpcSender(event);
    if (event.sender !== runtime.mainWindow?.webContents && !spotlightChannels.has(channel)) {
      throw new Error("Blocked IPC request from an untrusted renderer.");
    }
    return handler(event, ...args as Args);
  });
}

export function requireSignedInTeam(message = "Create a workspace before managing members."): { teamID: string; sessionToken: string } {
  const stored = runtime.sessionStore.get();
  if (!stored.teamID || !stored.sessionToken) {
    throw new Error(message);
  }
  return { teamID: stored.teamID, sessionToken: stored.sessionToken };
}

export function requireSelectedSpaceScope(): { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string } {
  const stored = runtime.sessionStore.get();
  if (!stored.teamID || !stored.sessionToken) {
    throw new Error("Sign in before managing the trash.");
  }
  const workspaceID = stored.appConfig?.workspaceID ?? stored.workspaceID;
  if (!stored.filespaceID || !workspaceID) {
    throw new Error("Choose a Space before managing the trash.");
  }
  return { teamID: stored.teamID, workspaceID, fileSpaceID: stored.filespaceID, sessionToken: stored.sessionToken };
}

export async function resolveSpaceItemID(
  scope: { teamID: string; workspaceID: string; fileSpaceID: string; sessionToken: string },
  spacePath: string,
): Promise<string> {
  const target = normalizeSpacePath(spacePath);
  const snapshot = await runtime.accountService.fileSpaceItems(scope.teamID, scope.workspaceID, scope.fileSpaceID, scope.sessionToken);
  const byID = new Map(snapshot.items.map((item) => [item.id, item]));
  for (const item of snapshot.items) {
    const parts: string[] = [];
    let current: typeof item | undefined = item;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      parts.unshift(current.name);
      current = current.parentItemID ? byID.get(current.parentItemID) : undefined;
    }
    if (`/${parts.join("/")}` === target) {
      return item.id;
    }
  }
  throw new Error("That item is no longer in this Space.");
}

export async function listRemoteSpaceDirectory(spacePath: string): Promise<SpaceDirectory | null> {
  try {
    const scope = requireSelectedSpaceScope();
    const snapshot = await runtime.accountService.fileSpaceItems(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      scope.sessionToken,
    );
    const path = normalizeSpacePath(spacePath);
    return { path, entries: spaceEntriesFromRemoteItems(snapshot.items ?? [], path) };
  } catch {
    return null;
  }
}

export function mapSpaceTrash(trash: import("../shared/backend-types").BackendFileSpaceTrash): SpaceTrash {
  return {
    items: trash.items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
      ...(item.deletedAt === undefined ? {} : { deletedAt: item.deletedAt }),
    })),
  };
}
