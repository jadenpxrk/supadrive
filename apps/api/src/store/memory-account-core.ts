import { randomUUID } from "node:crypto";

import type {
  FileSpaceAccess,
  LoginResponse,
  TeamInvite,
  TeamRole,
  User,
} from "../contracts/account.js";
import {
  accessKeyCoversFileSpace,
  buildAppConfig,
  joinPrefix,
  type ResolvedAccessKey,
  type SessionRecord,
  type StorageDefaults,
  type StorageGrantContext,
  type StoreState,
} from "./account-store.js";
import { hashAccessKeySecret, isAccessKeyToken } from "../services/access-key.js";
import {
  canConnectToFileSpace,
  effectiveItemAccess,
  itemAncestorChain,
  visibleSnapshotItems,
} from "./folder-access.js";
import { planLimits } from "./workspace-plan.js";
import { accessSatisfies, inviteStatus } from "./workspace-membership.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { BranchSummary, FileVersionEntry } from "../contracts/branches.js";
import {
  branchAncestorChain,
  collectItemObjectKeys,
  isItemNeededByActiveChildBranches,
  resolveEffectiveItems,
  type BlobRecord,
  type BranchTombstone,
} from "./branch-logic.js";
import type { FileSpaceItemMutationHost } from "./file-space-item-mutations.js";
import type { FileSpaceGarbageCandidate } from "./file-space-store.js";
import {
  DEFAULT_BRANCH_ID,
  FileSpaceConflictError,
  isWholeFileCreateUpload,
  itemNameKey,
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
  protected readonly itemNameKeys = new Map<string, string>();
  protected readonly fileSpaceIdempotency = new Map<string, FileSpaceIdempotencyRecord>();
  protected readonly fileSpaceUploads = new Map<string, PendingFileUpload>();
  protected readonly fileSpaceChangeRecords = new Map<string, import("../contracts/files.js").FileSpaceChange[]>();
  protected readonly garbageCandidates: Array<FileSpaceGarbageCandidate & { reason: string; unreferencedAt: string; completedAt?: string; lastError?: string }> = [];
  protected readonly heldQuotaByTeam = new Map<string, number>();
  private itemMutationTail: Promise<void> = Promise.resolve();
  protected readonly priorityRequests = new Map<string, Map<string, import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema>>>();
  protected readonly pushTokensBySpaceDevice = new Map<string, { deviceID: string; token: string; environment: "sandbox" | "production" }>();
  protected readonly itemLinks = new Map<string, { id: string; fileSpaceID: string; itemID: string; createdByUserID: string; expiresAt: string; createdAt: string }>();
  protected readonly blobs = new Map<string, BlobRecord>();
  protected readonly branches = new Map<string, BranchSummary & { fileSpaceID: string; deletedAt?: string }>();
  protected readonly branchTombstones = new Map<string, BranchTombstone>();
  protected readonly fileVersions: FileVersionEntry[] = [];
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
    fileSpaceKeys: new Map(),
    storageByTeam: new Map(),
    storageAuthByTeam: new Map(),
    accessKeys: new Map(),
  };

  async resolveAccessKey(input: {
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedAccessKey> {
    const keyHash = hashAccessKeySecret(input.token);
    const key = [...this.state.accessKeys.values()].find((candidate) => candidate.keyHash === keyHash);
    if (!key || key.revokedAt || (key.expiresAt && Date.parse(key.expiresAt) <= input.now.getTime())) {
      throw new Error("session expired");
    }
    const team = this.state.teams.get(key.teamID);
    const workspace = this.state.workspaces.get(key.workspaceID);
    const fileSpace = key.fileSpaceID === null ? undefined : this.state.fileSpaces.get(key.fileSpaceID);
    if (!team || !workspace || workspace.teamID !== team.id || (key.fileSpaceID !== null && (!fileSpace || fileSpace.workspaceID !== workspace.id))) {
      throw new Error("session expired");
    }
    if (fileSpace?.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    key.lastUsedAt = input.now.toISOString();
    const user = this.state.users.get(key.createdBy);
    const storage = this.state.storageByTeam.get(team.id) ?? input.storage;
    const appConfig = buildAppConfig({
      user: user ?? { id: key.createdBy, email: "key@local.supadrive", createdAt: key.createdAt },
      team,
      workspace,
      ...(fileSpace ? { fileSpace } : {}),
      deviceID: `key:${key.id}`,
      storage,
    });
    return {
      id: key.id,
      teamID: key.teamID,
      workspaceID: key.workspaceID,
      fileSpaceID: key.fileSpaceID,
      branchID: key.branchID,
      name: key.name,
      access: key.access === "admin" ? "write" : key.access,
      isAdmin: key.access === "admin",
      ownerType: key.ownerType,
      parentKeyID: key.parentKeyID,
      createdBy: key.createdBy,
      expiresAt: key.expiresAt,
      caseSensitive: Boolean(fileSpace?.caseSensitive),
      storage: {
        bucket: appConfig.bucket!,
        region: appConfig.region!,
        ...(appConfig.endpointURL ? { endpointURL: appConfig.endpointURL } : {}),
        objectPrefix: appConfig.objectPrefix!,
        controlKey: appConfig.controlKey!,
        priorityKey: appConfig.priorityKey!,
      },
    };
  }

  async storageGrantContext(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    minAccess?: "read" | "write";
    branchID?: string;
    resolvedContext?: StorageGrantContext;
  }): Promise<StorageGrantContext> {
    const minAccess = input.minAccess ?? "write";
    if (
      input.resolvedContext
      && input.resolvedContext.team.id === input.teamID
      && input.resolvedContext.workspace.id === input.workspaceID
      && input.resolvedContext.fileSpace.id === input.fileSpaceID
      && (input.branchID === undefined || !input.resolvedContext.accessKeyBranchID || input.resolvedContext.accessKeyBranchID === input.branchID)
      && accessSatisfies(input.resolvedContext.verifiedMinAccess ?? "read", minAccess)
    ) {
      return input.resolvedContext;
    }
    if (isAccessKeyToken(input.token)) {
      const key = await this.resolveAccessKey(input);
      if (!accessKeyCoversFileSpace(key, input)) {
        throw new Error("forbidden");
      }
      if (input.branchID !== undefined && key.branchID !== null && input.branchID !== key.branchID) {
        throw new Error("forbidden");
      }
      if (!accessSatisfies(key.access, minAccess)) {
        throw new Error("forbidden");
      }
      const user = this.state.users.get(key.createdBy);
      const team = this.state.teams.get(key.teamID)!;
      const workspace = this.state.workspaces.get(key.workspaceID)!;
      const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
      if (!fileSpace || fileSpace.workspaceID !== workspace.id || (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime())) {
        throw new Error("filespace not found");
      }
      const resolvedUser = user ?? { id: key.createdBy, email: "key@local.supadrive", createdAt: new Date().toISOString() };
      return {
        user: resolvedUser,
        team,
        workspace,
        fileSpace,
        appConfig: buildAppConfig({
          user: resolvedUser,
          team,
          workspace,
          fileSpace,
          deviceID: `key:${key.id}`,
          storage: this.state.storageByTeam.get(team.id) ?? input.storage,
        }),
        storageAuth: this.state.storageAuthByTeam.get(team.id) ?? { isCustom: false },
        fullSpaceAccess: true,
        principalKind: "access_key",
        accessKeyID: key.id,
        accessKeyAccess: key.access,
        ...(key.branchID ? { accessKeyBranchID: key.branchID } : {}),
        verifiedMinAccess: key.access,
      };
    }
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
      storageAuth: this.state.storageAuthByTeam.get(team.id) ?? { isCustom: false },
      fullSpaceAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "read"),
      principalKind: "session",
      verifiedMinAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "write") ? "write" : minAccess,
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

  protected requireWriteForContext(context: StorageGrantContext, fileSpaceID: string, startItemID: string | null): void {
    if (context.principalKind === "access_key") {
      if (!accessSatisfies(context.accessKeyAccess ?? "read", "write")) {
        throw new Error("forbidden");
      }
      if (context.accessKeyBranchID && startItemID) {
        const item = this.fileSpaceItems.get(startItemID);
        if (item && (item.branchID ?? DEFAULT_BRANCH_ID) !== context.accessKeyBranchID) {
          throw new Error("forbidden");
        }
      }
      return;
    }
    this.requireItemWrite(context.user.id, fileSpaceID, startItemID);
  }

  protected requireBranchForContext(context: StorageGrantContext, branchID: string | undefined): void {
    if (context.principalKind === "access_key" && context.accessKeyBranchID && branchID !== undefined && branchID !== context.accessKeyBranchID) {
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

  protected requireUniqueSiblingName(
    fileSpaceID: string,
    parentItemID: string | null,
    name: string,
    excludingItemID?: string,
    branchID: string = DEFAULT_BRANCH_ID,
    nameKey?: string,
  ): void {
    const caseSensitive = Boolean(this.state.fileSpaces.get(fileSpaceID)?.caseSensitive);
    const targetKey = nameKey ?? itemNameKey(name, caseSensitive);
    const duplicate = [...this.fileSpaceItems.values()].some((item) =>
      item.fileSpaceID === fileSpaceID
      && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID
      && item.parentItemID === parentItemID
      && item.id !== excludingItemID
      && !item.deletedAt
      && (this.itemNameKeys.get(item.id) ?? itemNameKey(item.name, caseSensitive)) === targetKey,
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

  protected ensureMainBranch(fileSpaceID: string, createdBy: string | null = null, createdAt?: string): void {
    const key = `${fileSpaceID}\0${DEFAULT_BRANCH_ID}`;
    if (this.branches.has(key)) return;
    this.branches.set(key, {
      fileSpaceID,
      id: DEFAULT_BRANCH_ID,
      parentBranchID: null,
      baseRevision: 0,
      headRevision: this.fileSpaceRevisions.get(fileSpaceID) ?? 0,
      createdBy,
      createdAt: createdAt ?? new Date().toISOString(),
    });
  }

  protected activeBranchesForSpace(fileSpaceID: string): Map<string, BranchSummary> {
    const fileSpace = this.state.fileSpaces.get(fileSpaceID);
    this.ensureMainBranch(fileSpaceID, fileSpace?.createdBy ?? null, fileSpace?.createdAt);
    const map = new Map<string, BranchSummary>();
    for (const branch of this.branches.values()) {
      if (branch.fileSpaceID === fileSpaceID && !branch.deletedAt) {
        map.set(branch.id, {
          id: branch.id,
          parentBranchID: branch.parentBranchID,
          baseRevision: branch.baseRevision,
          headRevision: branch.headRevision,
          createdBy: branch.createdBy,
          createdAt: branch.createdAt,
        });
      }
    }
    return map;
  }

  protected registerVersionInMemory(item: FileSpaceItem, revision: number, now: Date): FileVersionEntry {
    const createdAt = item.modifiedAt || now.toISOString();
    const version: FileVersionEntry = {
      id: prefixedID("ver"),
      fileSpaceID: item.fileSpaceID,
      branchID: item.branchID ?? DEFAULT_BRANCH_ID,
      itemID: item.id,
      version: item.version,
      revision,
      name: item.name,
      parentItemID: item.parentItemID,
      kind: item.kind,
      ...(item.sizeBytes === undefined ? {} : { sizeBytes: item.sizeBytes }),
      ...(item.contentType === undefined ? {} : { contentType: item.contentType }),
      ...(item.mode === undefined ? {} : { mode: item.mode }),
      ...(item.linkTarget === undefined ? {} : { linkTarget: item.linkTarget }),
      ...(item.objectKey === undefined ? {} : { objectKey: item.objectKey }),
      ...(item.objectETag === undefined ? {} : { objectETag: item.objectETag }),
      ...(item.objectVersionID === undefined ? {} : { objectVersionID: item.objectVersionID }),
      ...(item.contentSha256 === undefined ? {} : { contentSha256: item.contentSha256 }),
      ...(item.encrypted === undefined ? {} : { encrypted: item.encrypted }),
      ...(item.encryptionIV === undefined ? {} : { encryptionIV: item.encryptionIV }),
      ...(item.dekVersion === undefined ? {} : { dekVersion: item.dekVersion }),
      ...(item.slabOffset === undefined ? {} : { slabOffset: item.slabOffset }),
      ...(item.slabLength === undefined ? {} : { slabLength: item.slabLength }),
      ...(item.chunkSizeBytes === undefined ? {} : { chunkSizeBytes: item.chunkSizeBytes }),
      ...(item.chunks === undefined ? {} : { chunks: item.chunks }),
      createdAt,
    };
    this.fileVersions.push(version);
    for (const { key, sizeBytes } of collectItemObjectKeys(item)) {
      const blobKey = `${item.fileSpaceID}\0${key}`;
      const existing = this.blobs.get(blobKey);
      const blobSha = item.objectKey === key && item.slabOffset === undefined ? (item.contentSha256 ?? null) : null;
      if (existing) {
        existing.refCount += 1;
        if (!existing.contentSha256 && blobSha) {
          existing.contentSha256 = blobSha;
        }
        if (existing.dekVersion === undefined && item.dekVersion !== undefined) {
          existing.dekVersion = item.dekVersion;
        }
      } else {
        this.blobs.set(blobKey, {
          fileSpaceID: item.fileSpaceID,
          objectKey: key,
          contentSha256: blobSha,
          sizeBytes,
          refCount: 1,
          createdAt: now.toISOString(),
          ...(item.dekVersion === undefined ? {} : { dekVersion: item.dekVersion }),
        });
      }
    }
    return version;
  }

  protected setBranchHeadInMemory(fileSpaceID: string, branchID: string, revision: number): void {
    this.ensureMainBranch(fileSpaceID);
    const branch = this.branches.get(`${fileSpaceID}\0${branchID}`);
    if (branch && !branch.deletedAt && revision > branch.headRevision) {
      branch.headRevision = revision;
    }
  }

  protected insertTombstoneInMemory(fileSpaceID: string, branchID: string, itemID: string, deletedAt: string, revision: number): void {
    this.branchTombstones.set(`${fileSpaceID}\0${branchID}\0${itemID}`, {
      fileSpaceID,
      branchID,
      itemID,
      deletedAt,
      revision,
    });
  }

  protected deleteTombstoneInMemory(fileSpaceID: string, branchID: string, itemID: string): void {
    this.branchTombstones.delete(`${fileSpaceID}\0${branchID}\0${itemID}`);
  }

  protected effectiveItemsForBranch(fileSpaceID: string, branchID: string, leafOverrideCutoff?: number): FileSpaceItem[] {
    const activeBranches = this.activeBranchesForSpace(fileSpaceID);
    if (!activeBranches.has(branchID)) {
      return [...this.fileSpaceItems.values()].filter((item) => item.fileSpaceID === fileSpaceID && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID && !item.deletedAt);
    }
    const chain = branchAncestorChain(activeBranches, branchID);
    const versionsByBranch = new Map<string, FileVersionEntry[]>();
    for (const v of this.fileVersions) {
      if (v.fileSpaceID !== fileSpaceID) continue;
      const list = versionsByBranch.get(v.branchID) ?? [];
      list.push(v);
      versionsByBranch.set(v.branchID, list);
    }
    const tombstonesByBranch = new Map<string, BranchTombstone[]>();
    for (const t of this.branchTombstones.values()) {
      if (t.fileSpaceID !== fileSpaceID) continue;
      const list = tombstonesByBranch.get(t.branchID) ?? [];
      list.push(t);
      tombstonesByBranch.set(t.branchID, list);
    }
    const deleteRevisionsByItem = new Map<string, number[]>();
    for (const change of this.fileSpaceChangeRecords.get(fileSpaceID) ?? []) {
      if (change.operation !== "delete") continue;
      const list = deleteRevisionsByItem.get(change.itemID) ?? [];
      list.push(change.revision);
      deleteRevisionsByItem.set(change.itemID, list);
    }
    const originByItemID = new Map<string, string | null>();
    for (const item of this.fileSpaceItems.values()) {
      if (item.fileSpaceID === fileSpaceID) {
        originByItemID.set(item.id, item.originItemID ?? null);
      }
    }
    const liveItemsForLeaf = [...this.fileSpaceItems.values()].filter((item) =>
      item.fileSpaceID === fileSpaceID && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID && !item.deletedAt,
    );
    return resolveEffectiveItems({
      chain,
      ...(leafOverrideCutoff === undefined ? {} : { leafOverrideCutoff }),
      versionsByBranch,
      liveItemsForLeaf,
      tombstonesByBranch,
      deleteRevisionsByItem,
      originByItemID,
    });
  }

  protected decrementVersionBlobRefsInMemory(
    fileSpaceID: string,
    versionsToRemove: FileVersionEntry[],
    now: Date,
    fallbackStorage: StorageDefaults,
    reason: string,
  ): void {
    if (versionsToRemove.length === 0) return;
    const removedIDs = new Set(versionsToRemove.map((v) => v.id));
    const versionIDByKey = new Map<string, string | undefined>();
    const decrements = new Map<string, number>();
    for (const v of versionsToRemove) {
      for (const { key } of collectItemObjectKeys(v)) {
        decrements.set(key, (decrements.get(key) ?? 0) + 1);
        if (v.objectKey === key && v.objectVersionID) versionIDByKey.set(key, v.objectVersionID);
      }
    }
    for (let i = this.fileVersions.length - 1; i >= 0; i -= 1) {
      if (removedIDs.has(this.fileVersions[i]!.id)) {
        this.fileVersions.splice(i, 1);
      }
    }
    const garbageStorage = this.garbageStorageForFileSpace(fileSpaceID, fallbackStorage);
    const liveKeys = new Set<string>();
    for (const item of this.fileSpaceItems.values()) {
      if (item.fileSpaceID !== fileSpaceID) continue;
      for (const { key } of collectItemObjectKeys(item)) liveKeys.add(key);
    }
    for (const v of this.fileVersions) {
      if (v.fileSpaceID !== fileSpaceID) continue;
      for (const { key } of collectItemObjectKeys(v)) liveKeys.add(key);
    }
    for (const upload of this.fileSpaceUploads.values()) {
      if (upload.fileSpaceID !== fileSpaceID) continue;
      for (const key of pendingUploadObjectKeys(upload)) liveKeys.add(key);
    }
    for (const [key, count] of decrements) {
      const blobKey = `${fileSpaceID}\0${key}`;
      const blob = this.blobs.get(blobKey);
      if (blob) {
        blob.refCount = Math.max(0, blob.refCount - count);
        if (blob.refCount === 0) {
          this.blobs.delete(blobKey);
          if (!liveKeys.has(key) && garbageStorage) {
            this.enqueueGarbageCandidate({
              fileSpaceID,
              teamID: garbageStorage.teamID,
              storage: garbageStorage.storage,
              storagePrefix: garbageStorage.storagePrefix,
              objectKey: key,
              ...(versionIDByKey.get(key) ? { objectVersionID: versionIDByKey.get(key) } : {}),
              reason,
              now,
            });
          }
        }
      } else if (!liveKeys.has(key) && garbageStorage) {
        this.enqueueGarbageCandidate({
          fileSpaceID,
          teamID: garbageStorage.teamID,
          storage: garbageStorage.storage,
          storagePrefix: garbageStorage.storagePrefix,
          objectKey: key,
          ...(versionIDByKey.get(key) ? { objectVersionID: versionIDByKey.get(key) } : {}),
          reason,
          now,
        });
      }
    }
  }

  protected sweepOrphanedVersionsInMemory(fileSpaceID: string, now: Date, fallbackStorage: StorageDefaults, reason: string): void {
    const activeBranches = this.activeBranchesForSpace(fileSpaceID);
    const deleteMaxByItem = new Map<string, number>();
    for (const change of this.fileSpaceChangeRecords.get(fileSpaceID) ?? []) {
      if (change.operation !== "delete") continue;
      const prev = deleteMaxByItem.get(change.itemID);
      if (prev === undefined || change.revision > prev) {
        deleteMaxByItem.set(change.itemID, change.revision);
      }
    }
    const minRevByItem = new Map<string, number>();
    for (const v of this.fileVersions) {
      if (v.fileSpaceID !== fileSpaceID) continue;
      const prev = minRevByItem.get(v.itemID);
      if (prev === undefined || v.revision < prev) minRevByItem.set(v.itemID, v.revision);
    }
    const versionsToRemove = this.fileVersions.filter((v) => {
      if (v.fileSpaceID !== fileSpaceID) return false;
      if (this.fileSpaceItems.has(v.itemID)) return false;
      const deleteRev = deleteMaxByItem.get(v.itemID) ?? null;
      return !isItemNeededByActiveChildBranches({
        branches: activeBranches,
        itemBranchID: v.branchID,
        itemMinRevision: minRevByItem.get(v.itemID) ?? v.revision,
        itemDeleteRevision: deleteRev,
      });
    });
    this.decrementVersionBlobRefsInMemory(fileSpaceID, versionsToRemove, now, fallbackStorage, reason);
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
      requireUniqueSiblingName: async (parentItemID, name, excludingItemID, branchID, nameKey) => {
        this.requireUniqueSiblingName(fileSpaceID, parentItemID, name, excludingItemID, branchID, nameKey);
      },
      findSiblingByName: async (parentItemID, name, excludingItemID, branchID = DEFAULT_BRANCH_ID, nameKey) => {
        const caseSensitive = Boolean(this.state.fileSpaces.get(fileSpaceID)?.caseSensitive);
        const targetKey = nameKey ?? itemNameKey(name, caseSensitive);
        return [...this.fileSpaceItems.values()].find((item) =>
          item.fileSpaceID === fileSpaceID
          && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID
          && item.parentItemID === parentItemID
          && item.id !== excludingItemID
          && !item.deletedAt
          && (this.itemNameKeys.get(item.id) ?? itemNameKey(item.name, caseSensitive)) === targetKey,
        ) ?? null;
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
      insertItem: async (item, nameKey) => {
        const caseSensitive = Boolean(this.state.fileSpaces.get(fileSpaceID)?.caseSensitive);
        this.fileSpaceItems.set(item.id, item);
        this.itemNameKeys.set(item.id, nameKey ?? itemNameKey(item.name, caseSensitive));
      },
      updateItem: async (item, nameKey) => {
        const caseSensitive = Boolean(this.state.fileSpaces.get(fileSpaceID)?.caseSensitive);
        const previous = this.fileSpaceItems.get(item.id);
        this.fileSpaceItems.set(item.id, item);
        if (nameKey !== undefined) {
          this.itemNameKeys.set(item.id, nameKey);
        } else if (previous && previous.name !== item.name) {
          this.itemNameKeys.set(item.id, itemNameKey(item.name, caseSensitive));
        }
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
      registerVersion: async (item, revision) => {
        this.registerVersionInMemory(item, revision, now);
      },
      setBranchHead: async (branchID, revision) => {
        this.setBranchHeadInMemory(fileSpaceID, branchID, revision);
      },
      insertTombstone: async (branchID, itemID, deletedAt, revision) => {
        this.insertTombstoneInMemory(fileSpaceID, branchID, itemID, deletedAt, revision);
      },
      deleteTombstone: async (branchID, itemID) => {
        this.deleteTombstoneInMemory(fileSpaceID, branchID, itemID);
      },
      effectiveItems: async (branchID) => this.effectiveItemsForBranch(fileSpaceID, branchID),
      inodeSiblings: async (branchID, inodeID) =>
        (branchID === DEFAULT_BRANCH_ID
          ? [...this.fileSpaceItems.values()].filter((item) =>
            item.fileSpaceID === fileSpaceID && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID && !item.deletedAt)
          : this.effectiveItemsForBranch(fileSpaceID, branchID))
          .filter((item) => item.inodeID === inodeID && !item.deletedAt),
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
