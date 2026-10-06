import { randomBytes } from "node:crypto";

import type { FileSpaceAccess } from "../contracts/account.js";
import { type ResolvedFileSpaceItemLink, type StorageDefaults } from "./account-store.js";
import { accessSatisfies, canManageTeam } from "./workspace-membership.js";
import type { FileSpaceItem, LegacyControlManifest } from "../contracts/files.js";
import * as itemMutations from "./file-space-item-mutations.js";
import {
  type CommittedItemMutation,
  type FileSpaceGarbageCandidate,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  pendingUploadObjectKeys,
} from "./file-space-store.js";
import { importLegacyItems } from "./memory-legacy-items.js";
import { MemoryFileSpaceUploads } from "./memory-file-space-uploads.js";

export class MemoryFileSpaceItems extends MemoryFileSpaceUploads {
  async claimFileSpaceGarbageCandidates(input: {
    fileSpaceID?: string;
    limit?: number;
    now: Date;
    claimToken: string;
    claimExpiresAt: Date;
  }): Promise<FileSpaceGarbageCandidate[]> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 1_000);
    return await this.runItemMutation(async () => {
      const candidates = this.garbageCandidates
        .filter((candidate) => !candidate.completedAt
          && candidate.teamID.length > 0 && candidate.storagePrefix.length > 0
          && candidate.bucket.length > 0 && candidate.region.length > 0
          && (!input.fileSpaceID || candidate.fileSpaceID === input.fileSpaceID)
          && Date.parse(candidate.nextAttemptAt) <= input.now.getTime()
          && (!candidate.claimExpiresAt || Date.parse(candidate.claimExpiresAt) <= input.now.getTime()))
        .sort((left, right) => Date.parse(left.nextAttemptAt) - Date.parse(right.nextAttemptAt)
          || Date.parse(left.unreferencedAt) - Date.parse(right.unreferencedAt)
          || left.objectKey.localeCompare(right.objectKey))
        .slice(0, limit);
      const claimed: FileSpaceGarbageCandidate[] = [];
      for (const candidate of candidates) {
        candidate.claimToken = input.claimToken;
        candidate.claimExpiresAt = input.claimExpiresAt.toISOString();
        candidate.attempts += 1;
        if (this.garbageCandidateHasReference(candidate.fileSpaceID, candidate.objectKey)) {
          const index = this.garbageCandidates.indexOf(candidate);
          if (index >= 0) this.garbageCandidates.splice(index, 1);
          continue;
        }
        claimed.push(this.publicGarbageCandidate(candidate));
      }
      return claimed;
    });
  }

  async retryFileSpaceGarbageCandidate(input: {
    candidate: FileSpaceGarbageCandidate;
    now: Date;
    error: string;
  }): Promise<void> {
    await this.runItemMutation(async () => {
      const candidate = this.garbageCandidates.find((current) => this.sameGarbageCandidate(current, input.candidate));
      if (!candidate || candidate.completedAt || candidate.claimToken !== input.candidate.claimToken) return;
      const delay = Math.min(60 * 60 * 1_000, 30 * 1_000 * 2 ** Math.min(candidate.attempts, 10));
      candidate.nextAttemptAt = new Date(input.now.getTime() + delay).toISOString();
      delete candidate.claimToken;
      delete candidate.claimExpiresAt;
      candidate.lastError = input.error.slice(0, 1_000);
    });
  }

  async completeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    await this.runItemMutation(async () => {
      const candidate = this.garbageCandidates.find((current) => this.sameGarbageCandidate(current, input));
      if (!candidate || candidate.completedAt || candidate.claimToken !== input.claimToken) return;
      candidate.completedAt = new Date().toISOString();
      delete candidate.claimToken;
      delete candidate.claimExpiresAt;
    });
  }

  async fileSpaceGarbageCandidates(input: { fileSpaceID?: string; limit?: number } = {}): Promise<FileSpaceGarbageCandidate[]> {
    return this.garbageCandidates
      .filter((candidate) => !candidate.completedAt && (!input.fileSpaceID || candidate.fileSpaceID === input.fileSpaceID))
      .sort((left, right) => Date.parse(left.nextAttemptAt) - Date.parse(right.nextAttemptAt)
        || Date.parse(left.unreferencedAt) - Date.parse(right.unreferencedAt))
      .slice(0, Math.min(Math.max(input.limit ?? 100, 1), 1_000))
      .map((candidate) => this.publicGarbageCandidate(candidate));
  }

  async removeFileSpaceGarbageCandidate(input: FileSpaceGarbageCandidate): Promise<void> {
    const index = this.garbageCandidates.findIndex((candidate) => candidate.attempts === 0
      && !candidate.completedAt && !candidate.claimToken
      && candidate.fileSpaceID === input.fileSpaceID
      && candidate.objectKey === input.objectKey
      && (candidate.objectVersionID ?? "") === (input.objectVersionID ?? ""));
    if (index >= 0) this.garbageCandidates.splice(index, 1);
  }

  private sameGarbageCandidate(left: FileSpaceGarbageCandidate, right: FileSpaceGarbageCandidate): boolean {
    return left.fileSpaceID === right.fileSpaceID
      && left.objectKey === right.objectKey
      && (left.objectVersionID ?? "") === (right.objectVersionID ?? "");
  }

  private publicGarbageCandidate(candidate: FileSpaceGarbageCandidate & { reason: string; unreferencedAt: string; completedAt?: string; lastError?: string }): FileSpaceGarbageCandidate {
    const { reason: _reason, unreferencedAt: _unreferencedAt, completedAt: _completedAt, lastError: _lastError, ...publicCandidate } = candidate;
    return publicCandidate;
  }

  private garbageCandidateHasReference(fileSpaceID: string, objectKey: string): boolean {
    for (const item of this.fileSpaceItems.values()) {
      if (item.fileSpaceID !== fileSpaceID) continue;
      if (item.objectKey === objectKey || (item.chunks ?? []).some((chunk) => chunk.key === objectKey)) return true;
    }
    for (const upload of this.fileSpaceUploads.values()) {
      if (upload.fileSpaceID !== fileSpaceID) continue;
      if (pendingUploadObjectKeys(upload).includes(objectKey)) return true;
    }
    return false;
  }

  async assertItemWrite(input: FileSpaceScopeInput & { itemID: string | null }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    this.requireItemWrite(context.user.id, input.fileSpaceID, input.itemID);
  }

  async updateFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    name?: string; parentItemID?: string | null; modifiedAt: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireItemWrite(context.user.id, input.fileSpaceID, input.itemID);
      if (input.parentItemID !== undefined) this.requireItemWrite(context.user.id, input.fileSpaceID, input.parentItemID);
      return itemMutations.updateFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input);
    });
  }

  async deleteFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<{ status: "committed"; itemID: string; revision: number }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireItemWrite(context.user.id, input.fileSpaceID, input.itemID);
      return itemMutations.deleteFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input);
    });
  }

  async restoreFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireItemWrite(context.user.id, input.fileSpaceID, input.itemID);
      return itemMutations.restoreFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), input);
    });
  }

  async fileSpaceTrash(input: FileSpaceScopeInput): Promise<FileSpaceSnapshot> {
    await this.storageGrantContext(input);
    await this.waitForItemMutations();
    return {
      revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0,
      items: [...this.fileSpaceItems.values()].filter((item) => item.fileSpaceID === input.fileSpaceID && item.deletedAt),
    };
  }

  async emptyFileSpaceTrash(input: FileSpaceScopeInput): Promise<{ removed: number }> {
    await this.storageGrantContext(input);
    return this.runItemMutation(async () => {
      const trashed = [...this.fileSpaceItems.values()].filter((item) => item.fileSpaceID === input.fileSpaceID && item.deletedAt);
      const garbageStorage = this.garbageStorageForFileSpace(input.fileSpaceID, input.storage);
      for (const item of trashed) {
        this.fileSpaceItems.delete(item.id);
        this.state.folderGrants = this.state.folderGrants.filter((grant) => grant.folderItemID !== item.id);
        for (const [linkID, link] of this.itemLinks) {
          if (link.itemID === item.id) {
            this.itemLinks.delete(linkID);
          }
        }
      }
      const referencedKeys = new Set([...this.fileSpaceItems.values()]
        .filter((item) => item.fileSpaceID === input.fileSpaceID)
        .flatMap((item) => [
          ...(item.objectKey ? [item.objectKey] : []),
          ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
        ]));
      for (const item of trashed) {
        const keys = [
          ...(item.objectKey ? [item.objectKey] : []),
          ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [chunk.key] : []),
        ];
        for (const objectKey of keys) {
          if (referencedKeys.has(objectKey)) continue;
          if (!garbageStorage) continue;
          this.enqueueGarbageCandidate({
            fileSpaceID: input.fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            objectKey,
            ...(item.objectKey === objectKey && item.objectVersionID ? { objectVersionID: item.objectVersionID } : {}),
            reason: "deleted",
            now: input.now,
          });
        }
      }
      return { removed: trashed.length };
    });
  }

  async fileSpaceChanges(input: FileSpaceScopeInput & { after: number; limit: number }): Promise<{ revision: number; changes: import("../contracts/files.js").FileSpaceChange[]; hasMore: boolean; snapshotRequired?: boolean }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    if (!context.fullSpaceAccess) return { revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0, changes: [], hasMore: false, snapshotRequired: true };
    const all = (this.fileSpaceChangeRecords.get(input.fileSpaceID) ?? []).filter((change) => change.revision > input.after);
    return { revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0, changes: all.slice(0, input.limit), hasMore: all.length > input.limit };
  }

  async registerFileProviderPushToken(input: FileSpaceScopeInput & { deviceID: string; pushToken: string; environment: "sandbox" | "production" }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    if (context.appConfig.deviceID !== input.deviceID) throw new Error("device not authorized");
    this.pushTokensBySpaceDevice.set(`${input.fileSpaceID}:${input.deviceID}`, {
      deviceID: input.deviceID,
      token: input.pushToken.toLowerCase(),
      environment: input.environment,
    });
  }

  async fileProviderPushTokens(input: FileSpaceScopeInput): Promise<Array<{ deviceID: string; token: string; environment: "sandbox" | "production" }>> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return [...this.pushTokensBySpaceDevice.entries()]
      .filter(([key]) => key.startsWith(`${input.fileSpaceID}:`))
      .map(([, token]) => token);
  }

  async bootstrapFileSpace(input: FileSpaceScopeInput & { manifest: LegacyControlManifest | null }): Promise<boolean> {
    await this.storageGrantContext(input);
    return this.runItemMutation(async () => {
      if (this.fileSpaceBootstrapped.has(input.fileSpaceID)) {
        return false;
      }
      this.fileSpaceRevisions.set(input.fileSpaceID, input.manifest?.revision ?? 0);
      this.fileSpaceBootstrapped.add(input.fileSpaceID);
      if (input.manifest) {
        importLegacyItems(input.fileSpaceID, input.manifest, (item) => this.fileSpaceItems.set(item.id, item));
      }
      return true;
    });
  }

  async fileSpaceBootstrapState(input: FileSpaceScopeInput): Promise<{ bootstrapped: boolean; revision: number; publishedRevision: number }> {
    await this.storageGrantContext(input);
    await this.waitForItemMutations();
    return {
      bootstrapped: this.fileSpaceBootstrapped.has(input.fileSpaceID),
      revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0,
      publishedRevision: this.fileSpacePublishedRevisions.get(input.fileSpaceID) ?? -1,
    };
  }

  async markFileSpacePublished(input: FileSpaceScopeInput & { revision: number }): Promise<boolean> {
    await this.storageGrantContext(input);
    const current = this.fileSpacePublishedRevisions.get(input.fileSpaceID) ?? -1;
    if (input.revision < current) return false;
    this.fileSpacePublishedRevisions.set(input.fileSpaceID, input.revision);
    return true;
  }

  async claimPriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string; request: import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema> }): Promise<{ status: "new" | "replay"; requests: Array<import("zod").infer<typeof import("../contracts/files.js").priorityRequestSchema>> }> {
    await this.storageGrantContext(input);
    const key = `${input.fileSpaceID}:${input.idempotencyKey}`;
    const existing = this.fileSpaceIdempotency.get(key);
    if (existing) {
      if (existing.operation !== "publish-priority" || existing.requestFingerprint !== input.requestFingerprint) throw new Error("idempotency key already used");
      return { status: "replay", requests: [...(this.priorityRequests.get(input.fileSpaceID)?.values() ?? [])] };
    }
    this.fileSpaceIdempotency.set(key, { operation: "publish-priority", requestFingerprint: input.requestFingerprint, result: { status: "published", idempotencyKey: input.idempotencyKey } });
    const requests = this.priorityRequests.get(input.fileSpaceID) ?? new Map();
    requests.set(input.request.requestID, input.request);
    this.priorityRequests.set(input.fileSpaceID, requests);
    return { status: "new", requests: [...requests.values()] };
  }

  async releasePriorityPublication(input: FileSpaceScopeInput & { idempotencyKey: string; requestFingerprint: string }): Promise<void> {
    const key = `${input.fileSpaceID}:${input.idempotencyKey}`;
    const existing = this.fileSpaceIdempotency.get(key);
    if (existing?.operation === "publish-priority" && existing.requestFingerprint === input.requestFingerprint) this.fileSpaceIdempotency.delete(key);
  }

  async fileSpaceSnapshot(input: FileSpaceScopeInput & { systemView?: boolean }): Promise<FileSpaceSnapshot> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const items = [...this.fileSpaceItems.values()].filter((item) => item.fileSpaceID === input.fileSpaceID && !item.deletedAt);
    return {
      revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0,
      items: input.systemView ? items : this.visibleItemsFor(context.user.id, input.fileSpaceID, items),
    };
  }

  async setFileSpaceItemGrant(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    const workspace = this.state.workspaces.get(input.workspaceID);
    if (!fileSpace || fileSpace.teamID !== input.teamID || !workspace || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    await this.waitForItemMutations();
    const item = this.fileSpaceItems.get(input.itemID);
    if (!item || item.fileSpaceID !== input.fileSpaceID || item.deletedAt || item.kind !== "folder") {
      throw new Error("folder item not found");
    }
    const targetRole = this.teamRole(input.teamID, input.userID);
    if (!targetRole) {
      throw new Error("member not found");
    }
    if (targetRole === "owner") {
      throw new Error("cannot change owner access");
    }
    if (input.access === "none") {
      this.state.folderGrants = this.state.folderGrants.filter((grant) =>
        !(grant.fileSpaceID === input.fileSpaceID && grant.folderItemID === input.itemID && grant.userID === input.userID),
      );
      return;
    }
    const existing = this.state.folderGrants.find((grant) =>
      grant.fileSpaceID === input.fileSpaceID && grant.folderItemID === input.itemID && grant.userID === input.userID,
    );
    if (existing) {
      existing.access = input.access;
      return;
    }
    this.state.folderGrants.push({
      fileSpaceID: input.fileSpaceID,
      folderItemID: input.itemID,
      userID: input.userID,
      access: input.access,
      createdAt: input.now.toISOString(),
    });
  }

  async fileSpaceItemGrants(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
  }): Promise<Array<{ userID: string; access: "read" | "write" }>> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!fileSpace || fileSpace.teamID !== input.teamID) {
      throw new Error("filespace not found");
    }
    await this.waitForItemMutations();
    const item = this.fileSpaceItems.get(input.itemID);
    if (!item || item.fileSpaceID !== input.fileSpaceID || item.deletedAt || item.kind !== "folder") {
      throw new Error("folder item not found");
    }
    return this.state.folderGrants
      .filter((grant) => grant.fileSpaceID === input.fileSpaceID && grant.folderItemID === input.itemID)
      .map((grant) => ({ userID: grant.userID, access: grant.access }));
  }

  async createFileSpaceItemLink(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    expiresAt: string;
  }): Promise<{ id: string; path: string; expiresAt: string }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const item = this.fileSpaceItems.get(input.itemID);
    if (!item || item.fileSpaceID !== input.fileSpaceID || item.deletedAt) {
      throw new Error("item not found");
    }
    if (!accessSatisfies(this.effectiveAccessFor(context.user.id, input.fileSpaceID, item.id), "read")) {
      throw new Error("item not found");
    }
    const link = {
      id: `lnk_${randomBytes(24).toString("base64url")}`,
      fileSpaceID: input.fileSpaceID,
      itemID: item.id,
      createdByUserID: context.user.id,
      expiresAt: input.expiresAt,
      createdAt: input.now.toISOString(),
    };
    this.itemLinks.set(link.id, link);
    return { id: link.id, path: this.itemSpacePath(input.fileSpaceID, item.id), expiresAt: link.expiresAt };
  }

  async resolveFileSpaceItemLink(input: {
    linkID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedFileSpaceItemLink> {
    const session = this.requireLiveSession(input.token, input.now);
    const link = this.itemLinks.get(input.linkID);
    if (!link || Date.parse(link.expiresAt) <= input.now.getTime()) {
      throw new Error("link not found");
    }
    await this.waitForItemMutations();
    const item = this.fileSpaceItems.get(link.itemID);
    const fileSpace = this.state.fileSpaces.get(link.fileSpaceID);
    if (!item || item.fileSpaceID !== link.fileSpaceID || item.deletedAt || !fileSpace) {
      throw new Error("link not found");
    }
    if (!accessSatisfies(this.effectiveAccessFor(session.userID, link.fileSpaceID, item.id), "read")) {
      throw new Error("link not found");
    }
    const path = this.itemSpacePath(link.fileSpaceID, item.id);
    if (item.kind === "folder") {
      return { kind: "folder", path };
    }
    if (!item.objectKey) {
      throw new Error("link not found");
    }
    const storage = this.state.storageByTeam.get(fileSpace.teamID) ?? input.storage;
    return {
      kind: "file",
      path,
      bucket: item.bucket ?? storage.bucket,
      region: item.region ?? storage.region,
      endpointURL: item.endpoint ?? storage.endpointURL,
      objectKey: item.objectKey,
      objectETag: item.objectETag,
      objectVersionID: item.objectVersionID,
    };
  }
}
