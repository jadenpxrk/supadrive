import { randomUUID } from "node:crypto";

import type {
  FileSpaceAccess,
  LoginResponse,
  TeamInvite,
  TeamRole,
  User,
} from "../contracts/account.js";
import {
  buildAppConfig,
  joinPrefix,
  type SessionRecord,
  type StorageDefaults,
  type StoreState,
} from "./account-store.js";
import {
  canConnectToFileSpace,
  effectiveItemAccess,
  itemAncestorChain,
  visibleSnapshotItems,
} from "./folder-access.js";
import { planLimits } from "./workspace-plan.js";
import { accessSatisfies, inviteStatus } from "./workspace-membership.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { FileSpaceItemMutationHost } from "./file-space-item-mutations.js";
import type { FileSpaceGarbageCandidate } from "./file-space-store.js";
import {
  FileSpaceConflictError,
  isWholeFileCreateUpload,
  pendingUploadObjectKeys,
  type CommittedItemMutation,
  type FileSpaceIdempotencyRecord,
  type PendingFileUpload,
  type UploadingItemMutation,
} from "./file-space-store.js";

export function prefixedID(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

export class MemoryAccountStoreCore {
  protected readonly fileSpaceRevisions = new Map<string, number>();
  protected readonly fileSpaceBootstrapped = new Set<string>();
  protected readonly fileSpacePublishedRevisions = new Map<string, number>();
  protected readonly fileSpaceItems = new Map<string, FileSpaceItem>();
  protected readonly fileSpaceIdempotency = new Map<string, FileSpaceIdempotencyRecord>();
  protected readonly fileSpaceUploads = new Map<string, PendingFileUpload>();
  protected readonly fileSpaceChangeRecords = new Map<string, import("../contracts/files.js").FileSpaceChange[]>();
  protected readonly garbageCandidates: Array<FileSpaceGarbageCandidate & { reason: string; unreferencedAt: string; completedAt?: string; lastError?: string }> = [];
  protected readonly heldQuotaByTeam = new Map<string, number>();
  private itemMutationTail: Promise<void> = Promise.resolve();
  protected readonly priorityRequests = new Map<string, Map<string, import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema>>>();
  protected readonly pushTokensBySpaceDevice = new Map<string, { deviceID: string; token: string; environment: "sandbox" | "production" }>();
  protected readonly itemLinks = new Map<string, { id: string; fileSpaceID: string; itemID: string; createdByUserID: string; expiresAt: string; createdAt: string }>();
  protected readonly state: StoreState = {
    users: new Map(),
    usersByEmail: new Map(),
    loginCodes: new Map(),
    sessions: new Map(),
    teams: new Map(),
    memberships: [],
    invites: [],
    grants: [],
    folderGrants: [],
    workspaces: new Map(),
    fileSpaces: new Map(),
    storageByTeam: new Map(),
  };

  async storageGrantContext(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    minAccess?: "read" | "write";
  }) {
    const session = this.state.sessions.get(input.token);
    if (!session || Date.parse(session.expiresAt) <= input.now.getTime()) {
      throw new Error("session expired");
    }
    if (!this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const user = this.state.users.get(session.userID);
    const team = this.state.teams.get(input.teamID);
    const workspace = this.state.workspaces.get(input.workspaceID);
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (fileSpace?.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!user || !team || !workspace || !fileSpace || workspace.teamID !== team.id || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    const minAccess = input.minAccess ?? "write";
    if (!this.canAccessFileSpace(session.userID, fileSpace.id, minAccess)) {
      throw new Error(minAccess === "write" ? "forbidden" : "filespace not found");
    }
    const role = this.teamRole(team.id, session.userID);
    const spaceGrant = this.state.grants.find((grant) => grant.fileSpaceID === fileSpace.id && grant.userID === session.userID);
    return {
      user,
      team,
      workspace,
      fileSpace,
      appConfig: buildAppConfig({
        user,
        team,
        workspace,
        fileSpace,
        deviceID: session.deviceID,
        storage: this.state.storageByTeam.get(team.id) ?? input.storage,
      }),
      fullSpaceAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "read"),
    };
  }

  protected async loginResponseFor(user: User, session: SessionRecord, fallbackStorage: StorageDefaults): Promise<LoginResponse> {
    const teams = this.state.memberships
      .filter((membership) => membership.userID === user.id)
      .map((membership) => this.state.teams.get(membership.teamID))
      .filter((team) => team !== undefined)
      .flatMap((team) => {
        const workspace = [...this.state.workspaces.values()].find((item) => item.teamID === team.id);
        if (!workspace) {
          return [];
        }
        return [{
          team,
          workspace,
          appConfig: buildAppConfig({
            user,
            team,
            workspace,
            deviceID: session.deviceID,
            storage: this.state.storageByTeam.get(team.id) ?? fallbackStorage,
          }),
        }];
      });
    return {
      user,
      teams,
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
    };
  }

  protected isTeamMember(teamID: string, userID: string): boolean {
    return this.teamRole(teamID, userID) !== null;
  }

  protected teamRole(teamID: string, userID: string): TeamRole | null {
    return this.state.memberships.find((membership) => membership.teamID === teamID && membership.userID === userID)?.role ?? null;
  }

  protected requireLiveSession(token: string, now: Date): SessionRecord {
    const session = this.state.sessions.get(token);
    if (!session || Date.parse(session.expiresAt) <= now.getTime()) {
      throw new Error("session expired");
    }
    return session;
  }

  protected canAccessFileSpace(userID: string, fileSpaceID: string, minAccess: "read" | "write"): boolean {
    const fileSpace = this.state.fileSpaces.get(fileSpaceID);
    if (!fileSpace) {
      return false;
    }
    const role = this.teamRole(fileSpace.teamID, userID);
    if (!role) {
      return false;
    }
    return canConnectToFileSpace(
      role,
      this.state.grants.find((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID),
      this.state.folderGrants.some((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID),
      minAccess,
    );
  }

  protected folderGrantsFor(fileSpaceID: string, userID: string): Map<string, "read" | "write"> {
    return new Map(this.state.folderGrants
      .filter((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID)
      .map((grant) => [grant.folderItemID, grant.access]));
  }

  protected effectiveAccessFor(userID: string, fileSpaceID: string, startItemID: string | null): FileSpaceAccess {
    const fileSpace = this.state.fileSpaces.get(fileSpaceID);
    const role = fileSpace ? this.teamRole(fileSpace.teamID, userID) : null;
    if (!role) {
      return "none";
    }
    const parentByItemID = new Map<string, string | null>([...this.fileSpaceItems.values()]
      .filter((item) => item.fileSpaceID === fileSpaceID)
      .map((item) => [item.id, item.parentItemID]));
    return effectiveItemAccess(
      role,
      this.state.grants.find((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID),
      itemAncestorChain(startItemID, parentByItemID),
      this.folderGrantsFor(fileSpaceID, userID),
    );
  }

  protected requireItemWrite(userID: string, fileSpaceID: string, startItemID: string | null): void {
    if (!accessSatisfies(this.effectiveAccessFor(userID, fileSpaceID, startItemID), "write")) {
      throw new Error("forbidden");
    }
  }

  protected visibleItemsFor(userID: string, fileSpaceID: string, items: FileSpaceItem[]): FileSpaceItem[] {
    const fileSpace = this.state.fileSpaces.get(fileSpaceID);
    const role = fileSpace ? this.teamRole(fileSpace.teamID, userID) : null;
    if (!role) {
      return [];
    }
    if (role === "owner") {
      return items;
    }
    const spaceGrant = this.state.grants.find((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID);
    const folderGrants = this.folderGrantsFor(fileSpaceID, userID);
    return visibleSnapshotItems(items, (chain) =>
      accessSatisfies(effectiveItemAccess(role, spaceGrant, chain, folderGrants), "read"));
  }

  protected itemSpacePath(fileSpaceID: string, itemID: string): string {
    const parts: string[] = [];
    let current: string | null = itemID;
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      const item: FileSpaceItem | undefined = this.fileSpaceItems.get(current);
      if (!item || item.fileSpaceID !== fileSpaceID) {
        break;
      }
      parts.unshift(item.name);
      current = item.parentItemID;
    }
    return `/${parts.join("/")}`;
  }

  protected grantWriteToTeamMembers(fileSpaceID: string, teamID: string, createdAt: string): void {
    for (const membership of this.state.memberships.filter((candidate) => candidate.teamID === teamID)) {
      this.upsertGrant(fileSpaceID, teamID, membership.userID, "write", createdAt);
    }
  }

  protected upsertGrant(
    fileSpaceID: string,
    teamID: string,
    userID: string,
    access: Exclude<FileSpaceAccess, "none">,
    createdAt: string,
  ): void {
    const existing = this.state.grants.find((grant) => grant.fileSpaceID === fileSpaceID && grant.userID === userID);
    if (existing) {
      existing.access = access;
      return;
    }
    this.state.grants.push({ fileSpaceID, teamID, userID, access, createdAt });
  }

  protected requireAvailableSeat(team: { id: string; plan: string }, now: Date, mode: "invite" | "accept"): void {
    const limits = planLimits(team.plan);
    const memberCount = this.state.memberships.filter((membership) => membership.teamID === team.id).length;
    const pendingCount = this.state.invites.filter((invite) =>
      invite.teamID === team.id && inviteStatus(invite, now) === "pending",
    ).length;
    const used = mode === "invite" ? memberCount + pendingCount : memberCount;
    if (used >= limits.maxMembers) {
      throw new Error("seat limit reached");
    }
  }

  protected usedBytesForTeam(teamID: string): number {
    const fileSpaceIDs = new Set([...this.state.fileSpaces.values()].filter((space) => space.teamID === teamID).map((space) => space.id));
    return [...this.fileSpaceItems.values()]
      .filter((item) => fileSpaceIDs.has(item.fileSpaceID) && item.kind === "file")
      .reduce((total, item) => total + (item.sizeBytes ?? 0), 0);
  }

  protected toTeamInvite(invite: (typeof this.state.invites)[number], teamName: string, now: Date): TeamInvite {
    return {
      id: invite.id,
      teamID: invite.teamID,
      teamName,
      email: invite.email,
      role: invite.role,
      defaultAccess: invite.defaultAccess,
      invitedByUserID: invite.invitedByUserID,
      expiresAt: invite.expiresAt,
      acceptedAt: invite.acceptedAt,
      createdAt: invite.createdAt,
      status: inviteStatus(invite, now),
    };
  }

  // Progressive prepare replays return the live item so a resuming writer sees
  // the chunks that were already published.
  protected refreshedUploadingReplay(fileSpaceID: string, result: CommittedItemMutation | UploadingItemMutation): CommittedItemMutation | UploadingItemMutation {
    if (result.status !== "uploading" || !result.upload.progressive) return result;
    const live = this.fileSpaceItems.get(result.item.id);
    if (!live || live.fileSpaceID !== fileSpaceID) return result;
    return { ...result, item: live };
  }

  protected requireParentFolder(fileSpaceID: string, parentItemID: string | null): void {
    if (parentItemID === null) {
      return;
    }
    const parent = this.fileSpaceItems.get(parentItemID);
    if (!parent || parent.fileSpaceID !== fileSpaceID || parent.kind !== "folder" || parent.deletedAt) {
      throw new Error("parent folder not found");
    }
  }

  protected requireUniqueSiblingName(fileSpaceID: string, parentItemID: string | null, name: string, excludingItemID?: string): void {
    const normalizedName = name.trim().toLocaleLowerCase();
    const duplicate = [...this.fileSpaceItems.values()].some((item) =>
      item.fileSpaceID === fileSpaceID
      && item.parentItemID === parentItemID
      && item.id !== excludingItemID
      && !item.deletedAt
      && item.name.trim().toLocaleLowerCase() === normalizedName,
    );
    if (duplicate) {
      throw new Error("resource already exists");
    }
  }

  protected requireRevision(fileSpaceID: string, baseRevision: number): void {
    const current = this.fileSpaceRevisions.get(fileSpaceID) ?? 0;
    if (baseRevision !== current) throw new FileSpaceConflictError(current);
  }

  protected garbageStorageForFileSpace(fileSpaceID: string, fallbackStorage: StorageDefaults): {
    teamID: string;
    storage: StorageDefaults;
    storagePrefix: string;
  } | null {
    const fileSpace = this.state.fileSpaces.get(fileSpaceID);
    const workspace = fileSpace ? this.state.workspaces.get(fileSpace.workspaceID) : undefined;
    if (!fileSpace || !workspace) return null;
    const storage = this.state.storageByTeam.get(fileSpace.teamID) ?? fallbackStorage;
    return {
      teamID: fileSpace.teamID,
      storage,
      storagePrefix: joinPrefix(storage.prefix, fileSpace.teamID, workspace.id, fileSpace.id),
    };
  }

  protected enqueueGarbageCandidate(input: {
    fileSpaceID: string;
    teamID: string;
    storage: StorageDefaults;
    storagePrefix: string;
    objectKey: string;
    objectVersionID?: string;
    reason: string;
    now: Date;
  }): void {
    if (!isObjectKeyUnderPrefix(input.objectKey, input.storagePrefix)) return;
    const versionID = input.objectVersionID ?? "";
    if (this.garbageCandidates.some((candidate) => candidate.fileSpaceID === input.fileSpaceID
      && candidate.objectKey === input.objectKey
      && (candidate.objectVersionID ?? "") === versionID)) return;
    this.garbageCandidates.push({
      fileSpaceID: input.fileSpaceID,
      teamID: input.teamID,
      bucket: input.storage.bucket,
      region: input.storage.region,
      ...(input.storage.endpointURL ? { endpointURL: input.storage.endpointURL } : {}),
      storagePrefix: input.storagePrefix,
      objectKey: input.objectKey,
      ...(input.objectVersionID ? { objectVersionID: input.objectVersionID } : {}),
      attempts: 0,
      nextAttemptAt: input.now.toISOString(),
      reason: input.reason,
      unreferencedAt: input.now.toISOString(),
    });
  }

  protected requireItem(fileSpaceID: string, itemID: string): FileSpaceItem {
    const item = this.fileSpaceItems.get(itemID);
    if (!item || item.fileSpaceID !== fileSpaceID || item.deletedAt) throw new Error("item not found");
    return item;
  }

  protected appendChange(fileSpaceID: string, change: import("../contracts/files.js").FileSpaceChange): void {
    const changes = this.fileSpaceChangeRecords.get(fileSpaceID) ?? [];
    changes.push(change);
    this.fileSpaceChangeRecords.set(fileSpaceID, changes);
  }

  protected requireTeamQuota(teamID: string, reservationBytes: number, now: Date): void {
    const team = this.state.teams.get(teamID);
    if (!team) throw new Error("team not found");
    for (const [uploadID, upload] of this.fileSpaceUploads) {
      if (Date.parse(upload.expiresAt) > now.getTime()) continue;
      this.fileSpaceUploads.delete(uploadID);
      const garbageStorage = this.garbageStorageForFileSpace(upload.fileSpaceID, this.state.storageByTeam.get(teamID) ?? {
        bucket: "", region: "", prefix: "",
      });
      if (garbageStorage) {
        for (const objectKey of pendingUploadObjectKeys(upload)) {
          this.enqueueGarbageCandidate({
            fileSpaceID: upload.fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            objectKey,
            reason: "abandoned",
            now,
          });
        }
      }
      if (isWholeFileCreateUpload(upload) && this.fileSpaceItems.get(upload.item.id)?.uploadStatus === "uploading") {
        this.fileSpaceItems.delete(upload.item.id);
      }
    }
    const fileSpaceIDs = new Set([...this.state.fileSpaces.values()].filter((space) => space.teamID === teamID).map((space) => space.id));
    const reservedItemIDs = new Set(
      [...this.fileSpaceUploads.values()]
        .filter((upload) => fileSpaceIDs.has(upload.fileSpaceID) && upload.reservedBytes > 0)
        .map((upload) => upload.item.id),
    );
    const committed = [...this.fileSpaceItems.values()].filter((item) => fileSpaceIDs.has(item.fileSpaceID) && item.kind === "file" && !reservedItemIDs.has(item.id))
      .reduce((total, item) => total + (item.sizeBytes ?? 0), 0);
    const pending = [...this.fileSpaceUploads.values()].filter((upload) => fileSpaceIDs.has(upload.fileSpaceID))
      .reduce((total, upload) => total + upload.reservedBytes, 0);
    const held = this.heldQuotaByTeam.get(teamID) ?? 0;
    if (committed + pending + held + reservationBytes > team.quotaBytes) throw new Error("team storage quota exceeded");
  }

  protected itemMutationHost(fileSpaceID: string, teamID: string, now: Date): FileSpaceItemMutationHost {
    return {
      replay: async <T>(operation: string, key: string, fingerprint: string): Promise<T | null> => {
        const replay = this.fileSpaceIdempotency.get(`${fileSpaceID}:${key}`);
        if (!replay) {
          return null;
        }
        if (replay.operation !== operation || replay.requestFingerprint !== fingerprint) {
          throw new Error("idempotency key already used");
        }
        return replay.result as T;
      },
      saveIdempotency: async (operation, key, fingerprint, result) => {
        this.fileSpaceIdempotency.set(`${fileSpaceID}:${key}`, { operation, requestFingerprint: fingerprint, result });
      },
      updateIdempotencyResult: async (key, result) => {
        const existing = this.fileSpaceIdempotency.get(`${fileSpaceID}:${key}`);
        if (existing) {
          this.fileSpaceIdempotency.set(`${fileSpaceID}:${key}`, { ...existing, result });
        }
      },
      currentRevision: async () => this.fileSpaceRevisions.get(fileSpaceID) ?? 0,
      advanceRevision: async (from) => {
        const revision = from + 1;
        this.fileSpaceRevisions.set(fileSpaceID, revision);
        return revision;
      },
      requireParentFolder: async (parentItemID) => {
        this.requireParentFolder(fileSpaceID, parentItemID);
      },
      requireUniqueSiblingName: async (parentItemID, name, excludingItemID) => {
        this.requireUniqueSiblingName(fileSpaceID, parentItemID, name, excludingItemID);
      },
      requireTeamQuota: async (bytes) => {
        this.requireTeamQuota(teamID, bytes, now);
        this.heldQuotaByTeam.set(teamID, (this.heldQuotaByTeam.get(teamID) ?? 0) + bytes);
      },
      releaseQuotaHold: async (bytes) => {
        this.heldQuotaByTeam.set(teamID, Math.max(0, (this.heldQuotaByTeam.get(teamID) ?? 0) - bytes));
      },
      newPrefixedID: (kind) => prefixedID(kind),
      requireItem: async (itemID) => this.requireItem(fileSpaceID, itemID),
      insertItem: async (item) => {
        this.fileSpaceItems.set(item.id, item);
      },
      updateItem: async (item) => {
        this.fileSpaceItems.set(item.id, item);
      },
      saveUpload: async (upload) => {
        this.fileSpaceUploads.set(upload.id, upload);
      },
      deleteUpload: async (uploadID) => {
        this.fileSpaceUploads.delete(uploadID);
      },
      requireUpload: async (uploadID) => {
        const upload = this.fileSpaceUploads.get(uploadID);
        if (!upload || upload.fileSpaceID !== fileSpaceID) {
          throw new Error("upload not found");
        }
        return upload;
      },
      appendChange: async (change) => {
        this.appendChange(fileSpaceID, change);
      },
      refreshedUploadingReplay: async (result) => this.refreshedUploadingReplay(fileSpaceID, result),
      clearGarbageCandidate: async (objectKey) => {
        const candidates = this.garbageCandidates.filter((candidate) => candidate.fileSpaceID === fileSpaceID && candidate.objectKey === objectKey);
        if (candidates.some((candidate) => candidate.completedAt || candidate.claimToken || candidate.attempts > 0)) {
          throw new Error("upload object is no longer available");
        }
        for (let index = this.garbageCandidates.length - 1; index >= 0; index -= 1) {
          const candidate = this.garbageCandidates[index];
          if (candidate?.fileSpaceID === fileSpaceID && candidate.objectKey === objectKey) {
            this.garbageCandidates.splice(index, 1);
          }
        }
      },
      recordGarbage: async (item, reason) => {
        const garbageStorage = this.garbageStorageForFileSpace(fileSpaceID, { bucket: "", region: "", prefix: "" });
        if (!garbageStorage) return;
        const currentKeys = new Set([...this.fileSpaceItems.values()]
          .filter((candidate) => candidate.fileSpaceID === fileSpaceID)
          .flatMap((candidate) => [
            ...(candidate.objectKey ? [candidate.objectKey] : []),
            ...(candidate.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
          ]));
        for (const upload of this.fileSpaceUploads.values()) {
          if (upload.fileSpaceID !== fileSpaceID) continue;
          for (const objectKey of pendingUploadObjectKeys(upload)) currentKeys.add(objectKey);
        }
        const references: Array<{ objectKey: string; objectVersionID?: string }> = [
          ...(item.objectKey ? [{ objectKey: item.objectKey, objectVersionID: item.objectVersionID }] : []),
          ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [{ objectKey: chunk.key }] : []),
        ];
        for (const reference of references) {
          if (currentKeys.has(reference.objectKey)) continue;
          this.enqueueGarbageCandidate({
            fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            objectKey: reference.objectKey,
            objectVersionID: reference.objectVersionID,
            reason,
            now,
          });
        }
      },
      isDescendant: async (parentItemID, folderID) => this.isDescendant(fileSpaceID, parentItemID, folderID),
      hasLiveChildren: async (itemID) => [...this.fileSpaceItems.values()].some(
        (candidate) => candidate.parentItemID === itemID && !candidate.deletedAt,
      ),
      trashItem: async (itemID, deletedAt) => {
        const item = this.fileSpaceItems.get(itemID);
        if (item) {
          this.fileSpaceItems.set(itemID, { ...item, deletedAt });
        }
      },
      requireTrashedItem: async (itemID) => {
        const trashed = this.fileSpaceItems.get(itemID);
        if (!trashed || trashed.fileSpaceID !== fileSpaceID || !trashed.deletedAt) {
          throw new Error("item not found");
        }
        return trashed;
      },
      restoreItem: async (item) => {
        this.fileSpaceItems.set(item.id, item);
      },
    };
  }

  protected async runItemMutation<T>(mutation: () => Promise<T>): Promise<T> {
    const previous = this.itemMutationTail;
    let release!: () => void;
    this.itemMutationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await mutation();
    } finally {
      release();
    }
  }

  protected async waitForItemMutations(): Promise<void> {
    await this.itemMutationTail;
  }

  protected isDescendant(fileSpaceID: string, itemID: string | null, ancestorID: string): boolean {
    let currentID = itemID;
    while (currentID) {
      if (currentID === ancestorID) return true;
      const current = this.fileSpaceItems.get(currentID);
      if (!current || current.fileSpaceID !== fileSpaceID) return false;
      currentID = current.parentItemID;
    }
    return false;
  }
}

function isObjectKeyUnderPrefix(objectKey: string, prefix: string): boolean {
  const normalizedPrefix = prefix.replace(/^\/+|\/+$/g, "");
  return normalizedPrefix.length > 0 && objectKey.startsWith(`${normalizedPrefix}/`);
}
