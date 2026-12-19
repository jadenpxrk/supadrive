import { createHash, randomBytes } from "node:crypto";

import type { FileSpaceAccess } from "../contracts/account.js";
import { type ResolvedFileSpaceItemLink, type StorageDefaults, type StorageGrantContext } from "./account-store.js";
import { accessSatisfies, canManageTeam } from "./workspace-membership.js";
import type { FileSpaceItem, LegacyControlManifest } from "../contracts/files.js";
import type { BranchSummary, FileVersionEntry, LandBranchPreview, LandBranchResult } from "../contracts/branches.js";
import { branchSlugSchema } from "../contracts/branches.js";
import {
  branchAncestorChain,
  collectItemObjectKeys,
  computeLandPlan,
  landPreview,
  isItemNeededByActiveChildBranches,
  itemFromVersion,
} from "./branch-logic.js";
import * as itemMutations from "./file-space-item-mutations.js";
import {
  BranchConflictError,
  DEFAULT_BRANCH_ID,
  countInodeLinks,
  resolvePathsFromSnapshot,
  type CommittedItemMutation,
  type FileSpaceGarbageCandidate,
  type FileSpaceItemPage,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  type ResolvedFileSpacePaths,
  pendingUploadObjectKeys,
} from "./file-space-store.js";
import { prefixedID } from "./memory-account-core.js";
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
    for (const version of this.fileVersions) {
      if (version.fileSpaceID !== fileSpaceID) continue;
      if (version.objectKey === objectKey || (version.chunks ?? []).some((chunk) => chunk.key === objectKey)) return true;
    }
    const blob = this.blobs.get(`${fileSpaceID}\0${objectKey}`);
    if (blob && blob.refCount > 0) return true;
    for (const upload of this.fileSpaceUploads.values()) {
      if (upload.fileSpaceID !== fileSpaceID) continue;
      if (pendingUploadObjectKeys(upload).includes(objectKey)) return true;
    }
    return false;
  }

  async assertItemWrite(input: FileSpaceScopeInput & { itemID: string | null }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
  }

  async updateFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string;
    name?: string; mode?: number; parentItemID?: string | null; modifiedAt: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    return this.runItemMutation(() => {
      if (context.principalKind === "access_key") {
        if (context.accessKeyAccess !== "write") throw new Error("forbidden");
      } else {
        this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
        if (input.parentItemID !== undefined) this.requireWriteForContext(context, input.fileSpaceID, input.parentItemID);
      }
      return itemMutations.updateFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), { ...input, ...(branchID ? { branchID } : {}) });
    });
  }

  async renameFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; targetParentItemID: string | null; targetName: string; replace: boolean;
    idempotencyKey: string; modifiedAt: string; requestFingerprint: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    return this.runItemMutation(() => {
      if (context.principalKind === "access_key") {
        if (context.accessKeyAccess !== "write") throw new Error("forbidden");
      } else {
        this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
        this.requireWriteForContext(context, input.fileSpaceID, input.targetParentItemID);
      }
      return itemMutations.renameFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), { ...input, ...(branchID ? { branchID } : {}) });
    });
  }

  async linkFileSpaceItem(input: FileSpaceScopeInput & {
    itemID: string; parentItemID: string | null; name: string; nameKey?: string;
    idempotencyKey: string; modifiedAt: string; requestFingerprint: string;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    return this.runItemMutation(() => {
      this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
      this.requireWriteForContext(context, input.fileSpaceID, input.parentItemID);
      return itemMutations.linkFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), { ...input, ...(branchID ? { branchID } : {}) });
    });
  }

  async deleteFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<{ status: "committed"; itemID: string; revision: number }> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID;
    return this.runItemMutation(() => {
      if (context.principalKind === "access_key") {
        if (context.accessKeyAccess !== "write") throw new Error("forbidden");
      } else {
        this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
      }
      return itemMutations.deleteFileSpaceItem(this.itemMutationHost(input.fileSpaceID, input.teamID, input.now), { ...input, ...(branchID ? { branchID } : {}) });
    });
  }

  async restoreFileSpaceItem(input: FileSpaceScopeInput & { itemID: string; idempotencyKey: string; baseRevision: number; baseVersion: number; requestFingerprint: string }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    return this.runItemMutation(() => {
      this.requireWriteForContext(context, input.fileSpaceID, input.itemID);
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
      const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
      const deleteMaxByItem = new Map<string, number>();
      for (const change of this.fileSpaceChangeRecords.get(input.fileSpaceID) ?? []) {
        if (change.operation !== "delete") continue;
        const prev = deleteMaxByItem.get(change.itemID);
        if (prev === undefined || change.revision > prev) deleteMaxByItem.set(change.itemID, change.revision);
      }
      for (const item of trashed) {
        this.fileSpaceItems.delete(item.id);
        this.state.folderGrants = this.state.folderGrants.filter((grant) => grant.folderItemID !== item.id);
        for (const [linkID, link] of this.itemLinks) {
          if (link.itemID === item.id) {
            this.itemLinks.delete(linkID);
          }
        }
      }
      const minRevByItem = new Map<string, number>();
      for (const v of this.fileVersions) {
        if (v.fileSpaceID !== input.fileSpaceID) continue;
        const prev = minRevByItem.get(v.itemID);
        if (prev === undefined || v.revision < prev) minRevByItem.set(v.itemID, v.revision);
      }
      const trashedIDs = new Set(trashed.map((item) => item.id));
      const versionsToRemove = this.fileVersions.filter((v) => {
        if (v.fileSpaceID !== input.fileSpaceID || !trashedIDs.has(v.itemID)) return false;
        const deleteRev = deleteMaxByItem.get(v.itemID) ?? null;
        return !isItemNeededByActiveChildBranches({
          branches: activeBranches,
          itemBranchID: v.branchID,
          itemMinRevision: minRevByItem.get(v.itemID) ?? v.revision,
          itemDeleteRevision: deleteRev,
        });
      });
      this.decrementVersionBlobRefsInMemory(input.fileSpaceID, versionsToRemove, input.now, input.storage, "deleted");
      const versionedItemIDs = new Set(this.fileVersions.filter((v) => v.fileSpaceID === input.fileSpaceID).map((v) => v.itemID));
      const garbageStorage = this.garbageStorageForFileSpace(input.fileSpaceID, input.storage);
      for (const item of trashed) {
        if (versionedItemIDs.has(item.id)) continue;
        if (versionsToRemove.some((v) => v.itemID === item.id)) continue;
        for (const { key } of collectItemObjectKeys(item)) {
          if (this.garbageCandidateHasReference(input.fileSpaceID, key) || !garbageStorage) continue;
          this.enqueueGarbageCandidate({
            fileSpaceID: input.fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            objectKey: key,
            ...(item.objectKey === key && item.objectVersionID ? { objectVersionID: item.objectVersionID } : {}),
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
        importLegacyItems(input.fileSpaceID, input.manifest, (item) => {
          this.fileSpaceItems.set(item.id, item);
          this.registerVersionInMemory(item, 0, input.now);
        });
      }
      const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
      this.ensureMainBranch(input.fileSpaceID, fileSpace?.createdBy ?? null, fileSpace?.createdAt);
      this.setBranchHeadInMemory(input.fileSpaceID, DEFAULT_BRANCH_ID, input.manifest?.revision ?? 0);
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

  async fileSpaceSnapshot(input: FileSpaceScopeInput & { systemView?: boolean; branchID?: string }): Promise<FileSpaceSnapshot> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
    const items = activeBranches.has(branchID) && branchID !== DEFAULT_BRANCH_ID
      ? this.effectiveItemsForBranch(input.fileSpaceID, branchID)
      : [...this.fileSpaceItems.values()].filter((item) =>
        item.fileSpaceID === input.fileSpaceID
        && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID
        && !item.deletedAt,
      );
    return {
      revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0,
      items: input.systemView || context.fullSpaceAccess ? items : this.visibleItemsFor(context.user.id, input.fileSpaceID, items),
    };
  }

  async listFileSpaceItems(input: FileSpaceScopeInput & {
    branchID?: string;
    parentItemID?: string | null;
    cursor?: string;
    limit: number;
  }): Promise<FileSpaceItemPage> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
    const allBranchItems = activeBranches.has(branchID) && branchID !== DEFAULT_BRANCH_ID
      ? this.effectiveItemsForBranch(input.fileSpaceID, branchID)
      : [...this.fileSpaceItems.values()].filter((item) =>
        item.fileSpaceID === input.fileSpaceID
        && (item.branchID ?? DEFAULT_BRANCH_ID) === branchID
        && !item.deletedAt,
      );
    const visible = context.fullSpaceAccess
      ? allBranchItems
      : this.visibleItemsFor(context.user.id, input.fileSpaceID, allBranchItems);
    const filtered = visible
      .filter((item) => input.parentItemID === undefined || item.parentItemID === input.parentItemID)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .filter((item) => input.cursor === undefined || item.id > input.cursor);
    const hasMore = filtered.length > input.limit;
    const items = filtered.slice(0, input.limit);
    return {
      revision: this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0,
      items,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
    };
  }

  async resolveFileSpacePaths(input: FileSpaceScopeInput & {
    branchID?: string;
    paths: string[][];
    includeLinkCounts?: boolean;
  }): Promise<ResolvedFileSpacePaths> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const snapshot = await this.fileSpaceSnapshot({ ...input, branchID, resolvedContext: context });
    return resolvePathsFromSnapshot(snapshot, input.paths, Boolean(context.fileSpace.caseSensitive), input.includeLinkCounts);
  }

  async fileSpaceInodeLinkCounts(input: FileSpaceScopeInput & {
    branchID?: string;
    inodeIDs: string[];
  }): Promise<Record<string, number>> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const uniqueInodeIDs = [...new Set(input.inodeIDs.filter(Boolean))];
    if (uniqueInodeIDs.length === 0) return {};
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const snapshot = await this.fileSpaceSnapshot({ ...input, branchID, resolvedContext: context });
    return countInodeLinks(snapshot.items, uniqueInodeIDs);
  }

  async findAuthorizedObjectIdentity(input: FileSpaceScopeInput & { objectKey: string }): Promise<{ versionID?: string; etag?: string } | null> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    for (const item of this.fileSpaceItems.values()) {
      if (item.fileSpaceID !== input.fileSpaceID || item.deletedAt) continue;
      if (context.accessKeyBranchID && (item.branchID ?? DEFAULT_BRANCH_ID) !== context.accessKeyBranchID) continue;
      const directMatch = item.objectKey === input.objectKey;
      const chunkMatch = !directMatch && (item.chunks ?? []).some((chunk) => chunk.key === input.objectKey);
      if (!directMatch && !chunkMatch) continue;
      if (!context.fullSpaceAccess && !accessSatisfies(this.effectiveAccessFor(context.user.id, input.fileSpaceID, item.id), "read")) {
        continue;
      }
      return directMatch ? { versionID: item.objectVersionID, etag: item.objectETag } : {};
    }
    const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
    for (const version of this.fileVersions) {
      if (version.fileSpaceID !== input.fileSpaceID) continue;
      if (!activeBranches.has(version.branchID)) continue;
      const item = this.fileSpaceItems.get(version.itemID);
      if ((!item || item.deletedAt) && !isItemNeededByActiveChildBranches({ branches: activeBranches, itemBranchID: version.branchID, itemDeleteRevision: null })) {
        continue;
      }
      if (context.accessKeyBranchID && version.branchID !== context.accessKeyBranchID) {
        const chain = branchAncestorChain(activeBranches, context.accessKeyBranchID);
        if (!chain.some((b) => b.id === version.branchID)) continue;
      }
      const directMatch = version.objectKey === input.objectKey;
      const chunkMatch = !directMatch && (version.chunks ?? []).some((chunk) => chunk.key === input.objectKey);
      if (!directMatch && !chunkMatch) continue;
      if (!context.fullSpaceAccess && !accessSatisfies(this.effectiveAccessFor(context.user.id, input.fileSpaceID, version.itemID), "read")) {
        continue;
      }
      return directMatch ? { versionID: version.objectVersionID, etag: version.objectETag } : {};
    }
    return null;
  }

  async findBlobBySha256(input: FileSpaceScopeInput & { contentSha256: string }): Promise<{ objectKey: string; sizeBytes: number; contentSha256: string; dekVersion?: number } | null> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    for (const blob of this.blobs.values()) {
      if (blob.fileSpaceID === input.fileSpaceID && blob.contentSha256 === input.contentSha256 && blob.refCount > 0) {
        return {
          objectKey: blob.objectKey,
          sizeBytes: blob.sizeBytes,
          contentSha256: blob.contentSha256,
          ...(blob.dekVersion === undefined ? {} : { dekVersion: blob.dekVersion }),
        };
      }
    }
    return null;
  }

  async createBranch(input: FileSpaceScopeInput & { name: string; fromBranchID?: string }): Promise<BranchSummary> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    if (context.principalKind === "access_key" && context.accessKeyBranchID) {
      throw new Error("forbidden");
    }
    const name = branchSlugSchema.parse(input.name);
    const parentBranchID = input.fromBranchID ?? DEFAULT_BRANCH_ID;
    return this.runItemMutation(async () => {
      const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
      if (activeBranches.has(name)) {
        throw new Error("branch already exists");
      }
      const parent = activeBranches.get(parentBranchID);
      if (!parent) {
        throw new Error("branch not found");
      }
      const currentRev = this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0;
      const baseRevision = Math.max(parent.headRevision, currentRev);
      const summary: BranchSummary = {
        id: name,
        parentBranchID,
        baseRevision,
        headRevision: baseRevision,
        createdBy: context.user.id,
        createdAt: input.now.toISOString(),
      };
      this.branches.set(`${input.fileSpaceID}\0${name}`, { ...summary, fileSpaceID: input.fileSpaceID });
      return summary;
    });
  }

  async listBranches(input: FileSpaceScopeInput): Promise<BranchSummary[]> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    return [...this.activeBranchesForSpace(input.fileSpaceID).values()]
      .sort((a, b) => (a.id === DEFAULT_BRANCH_ID ? -1 : b.id === DEFAULT_BRANCH_ID ? 1 : a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));
  }

  async deleteBranch(input: FileSpaceScopeInput & { branchID: string }): Promise<void> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    if (context.principalKind === "access_key" && context.accessKeyBranchID && context.accessKeyBranchID !== input.branchID) {
      throw new Error("forbidden");
    }
    if (input.branchID === DEFAULT_BRANCH_ID) {
      throw new Error("cannot delete main branch");
    }
    return this.runItemMutation(async () => {
      const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
      const key = `${input.fileSpaceID}\0${input.branchID}`;
      const record = this.branches.get(key);
      if (!record || record.deletedAt) {
        throw new Error("branch not found");
      }
      for (const candidate of activeBranches.values()) {
        if (candidate.parentBranchID === input.branchID) {
          throw new Error("branch has active child branches");
        }
      }
      record.deletedAt = input.now.toISOString();
      const branchItemIDs = new Set<string>();
      for (const [itemID, item] of this.fileSpaceItems) {
        if (item.fileSpaceID === input.fileSpaceID && item.branchID === input.branchID) {
          branchItemIDs.add(itemID);
          this.fileSpaceItems.delete(itemID);
        }
      }
      for (const [tKey, tombstone] of this.branchTombstones) {
        if (tombstone.fileSpaceID === input.fileSpaceID && tombstone.branchID === input.branchID) {
          this.branchTombstones.delete(tKey);
        }
      }
      const versionsToRemove = this.fileVersions.filter(
        (v) => v.fileSpaceID === input.fileSpaceID && (v.branchID === input.branchID || branchItemIDs.has(v.itemID)),
      );
      this.decrementVersionBlobRefsInMemory(input.fileSpaceID, versionsToRemove, input.now, input.storage, "deleted");
      this.sweepOrphanedVersionsInMemory(input.fileSpaceID, input.now, input.storage, "deleted");
    });
  }

  private landPlanFor(
    context: StorageGrantContext,
    input: { fileSpaceID: string; sourceBranchID: string; targetBranchID?: string; strategy?: "fail" | "source_wins" },
  ) {
    const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
    const source = activeBranches.get(input.sourceBranchID);
    if (!source) {
      throw new Error("branch not found");
    }
    const targetBranchID = input.targetBranchID ?? source.parentBranchID;
    if (!targetBranchID) {
      throw new Error("cannot land main branch");
    }
    if (context.principalKind === "access_key" && context.accessKeyBranchID && context.accessKeyBranchID !== targetBranchID) {
      throw new Error("forbidden");
    }
    const target = activeBranches.get(targetBranchID);
    if (!target) {
      throw new Error("branch not found");
    }
    const caseSensitive = Boolean(this.state.fileSpaces.get(input.fileSpaceID)?.caseSensitive);
    const baseItems = this.effectiveItemsForBranch(input.fileSpaceID, targetBranchID, source.baseRevision);
    const targetItems = this.effectiveItemsForBranch(input.fileSpaceID, targetBranchID);
    const sourceOverlayItems = [...this.fileSpaceItems.values()].filter(
      (item) => item.fileSpaceID === input.fileSpaceID && item.branchID === source.id && !item.deletedAt,
    );
    const sourceTombstones = [...this.branchTombstones.values()].filter(
      (t) => t.fileSpaceID === input.fileSpaceID && t.branchID === source.id,
    );
    const sourceEffectiveItems = this.effectiveItemsForBranch(input.fileSpaceID, source.id);

    const plan = computeLandPlan({
      baseItems,
      targetItems,
      sourceOverlayItems,
      sourceTombstones,
      sourceEffectiveItems,
      caseSensitive,
      strategy: input.strategy ?? "fail",
    });
    return { source, targetBranchID, targetItems, sourceOverlayItems, plan };
  }

  async previewLandBranch(input: FileSpaceScopeInput & { sourceBranchID: string; targetBranchID?: string }): Promise<LandBranchPreview> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const { source, targetBranchID, plan } = this.landPlanFor(context, input);
    return landPreview(source.id, targetBranchID, plan);
  }

  async landBranch(input: FileSpaceScopeInput & {
    sourceBranchID: string;
    targetBranchID?: string;
    strategy?: "fail" | "source_wins";
  }): Promise<LandBranchResult> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    return this.runItemMutation(async () => {
      const { source, targetBranchID, targetItems, sourceOverlayItems, plan } = this.landPlanFor(context, input);
      if (plan.conflicts.length > 0) {
        throw new BranchConflictError(plan.conflicts);
      }

      let revision = this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0;
      const nowISO = input.now.toISOString();
      const sourceToTargetID = new Map<string, string>();
      const targetLogicalByID = new Map<string, string>();
      for (const item of targetItems) {
        targetLogicalByID.set(item.id, item.originItemID ?? item.id);
      }
      let appliedCount = 0;

      for (const { sourceItem, targetItem } of plan.updates) {
        const colliding = plan.replacementsForSourceWins.get(sourceItem.id);
        if (colliding && colliding.id !== targetItem.id) {
          revision += 1;
          this.fileSpaceItems.set(colliding.id, { ...colliding, deletedAt: nowISO });
          this.insertTombstoneInMemory(input.fileSpaceID, targetBranchID, colliding.id, nowISO, revision);
          this.appendChange(input.fileSpaceID, { revision, operation: "delete", itemID: colliding.id });
        }
        const resolvedParent = sourceItem.parentItemID
          ? (sourceToTargetID.get(sourceItem.parentItemID) ?? targetLogicalByID.get(sourceItem.parentItemID) ?? sourceItem.parentItemID)
          : null;
        const nextItem: FileSpaceItem = {
          ...targetItem,
          name: sourceItem.name,
          parentItemID: resolvedParent,
          kind: sourceItem.kind,
          ...(sourceItem.mode === undefined ? {} : { mode: sourceItem.mode }),
          ...(sourceItem.linkTarget === undefined ? {} : { linkTarget: sourceItem.linkTarget }),
          ...(sourceItem.sizeBytes === undefined ? {} : { sizeBytes: sourceItem.sizeBytes }),
          ...(sourceItem.contentType === undefined ? {} : { contentType: sourceItem.contentType }),
          ...(sourceItem.objectKey === undefined ? {} : { objectKey: sourceItem.objectKey }),
          ...(sourceItem.objectETag === undefined ? {} : { objectETag: sourceItem.objectETag }),
          ...(sourceItem.objectVersionID === undefined ? {} : { objectVersionID: sourceItem.objectVersionID }),
          ...(sourceItem.contentSha256 === undefined ? {} : { contentSha256: sourceItem.contentSha256 }),
          ...(sourceItem.encrypted === undefined ? {} : { encrypted: sourceItem.encrypted }),
          ...(sourceItem.encryptionIV === undefined ? {} : { encryptionIV: sourceItem.encryptionIV }),
          ...(sourceItem.dekVersion === undefined ? {} : { dekVersion: sourceItem.dekVersion }),
          ...(sourceItem.slabOffset === undefined ? {} : { slabOffset: sourceItem.slabOffset }),
          ...(sourceItem.slabLength === undefined ? {} : { slabLength: sourceItem.slabLength }),
          ...(sourceItem.chunkSizeBytes === undefined ? {} : { chunkSizeBytes: sourceItem.chunkSizeBytes }),
          ...(sourceItem.chunks === undefined ? {} : { chunks: sourceItem.chunks }),
          version: targetItem.version + 1,
          modifiedAt: nowISO,
        };
        if (sourceItem.slabOffset === undefined) {
          delete nextItem.slabOffset;
          delete nextItem.slabLength;
        }
        if (sourceItem.encrypted === undefined) delete nextItem.encrypted;
        if (sourceItem.encryptionIV === undefined) delete nextItem.encryptionIV;
        if (sourceItem.dekVersion === undefined) delete nextItem.dekVersion;
        revision += 1;
        this.fileSpaceItems.set(nextItem.id, nextItem);
        this.registerVersionInMemory(nextItem, revision, input.now);
        this.appendChange(input.fileSpaceID, { revision, operation: "upsert", itemID: nextItem.id, item: nextItem });
        appliedCount += 1;
      }

      for (const sourceItem of plan.creates) {
        const colliding = plan.replacementsForSourceWins.get(sourceItem.id);
        if (colliding) {
          revision += 1;
          this.fileSpaceItems.set(colliding.id, { ...colliding, deletedAt: nowISO });
          this.insertTombstoneInMemory(input.fileSpaceID, targetBranchID, colliding.id, nowISO, revision);
          this.appendChange(input.fileSpaceID, { revision, operation: "delete", itemID: colliding.id });
        }
        const newID = prefixedID("item");
        sourceToTargetID.set(sourceItem.id, newID);
        const resolvedParent = sourceItem.parentItemID
          ? (sourceToTargetID.get(sourceItem.parentItemID) ?? this.fileSpaceItems.get(sourceItem.parentItemID)?.originItemID ?? sourceItem.parentItemID)
          : null;
        const created: FileSpaceItem = {
          ...sourceItem,
          id: newID,
          branchID: targetBranchID,
          parentItemID: resolvedParent,
          version: 1,
          modifiedAt: nowISO,
        };
        delete created.originItemID;
        revision += 1;
        this.fileSpaceItems.set(created.id, created);
        this.registerVersionInMemory(created, revision, input.now);
        this.appendChange(input.fileSpaceID, { revision, operation: "upsert", itemID: created.id, item: created });
        this.fileSpaceItems.set(sourceItem.id, { ...sourceItem, originItemID: newID });
        appliedCount += 1;
      }

      for (const { targetItem } of plan.deletes) {
        revision += 1;
        this.fileSpaceItems.set(targetItem.id, { ...targetItem, deletedAt: nowISO });
        this.insertTombstoneInMemory(input.fileSpaceID, targetBranchID, targetItem.id, nowISO, revision);
        this.appendChange(input.fileSpaceID, { revision, operation: "delete", itemID: targetItem.id });
        appliedCount += 1;
      }

      this.fileSpaceRevisions.set(input.fileSpaceID, revision);
      this.setBranchHeadInMemory(input.fileSpaceID, targetBranchID, revision);
      const sourceRecord = this.branches.get(`${input.fileSpaceID}\0${source.id}`);
      if (sourceRecord) {
        sourceRecord.baseRevision = revision;
        sourceRecord.headRevision = Math.max(sourceRecord.headRevision, revision);
      }

      return {
        landed: true,
        revision,
        appliedCount,
        targetBranchID,
        sourceBranchID: source.id,
      };
    });
  }

  async listFileVersions(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    limit?: number;
  }): Promise<FileVersionEntry[]> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    await this.waitForItemMutations();
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const activeBranches = this.activeBranchesForSpace(input.fileSpaceID);
    const chain = branchAncestorChain(activeBranches, branchID);
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);

    const lineageIDs = new Set<string>([input.itemID]);
    const item = this.fileSpaceItems.get(input.itemID);
    if (item?.fileSpaceID === input.fileSpaceID && item.originItemID) {
      lineageIDs.add(item.originItemID);
    }
    let current = item;
    const seen = new Set<string>();
    while (current?.originItemID && !seen.has(current.originItemID)) {
      seen.add(current.originItemID);
      lineageIDs.add(current.originItemID);
      current = this.fileSpaceItems.get(current.originItemID);
    }

    const matches: FileVersionEntry[] = [];
    for (let i = 0; i < chain.length; i += 1) {
      const branch = chain[i]!;
      const isLeaf = i === chain.length - 1;
      const cutoff = isLeaf ? undefined : chain[i + 1]!.baseRevision;
      for (const v of this.fileVersions) {
        if (v.fileSpaceID !== input.fileSpaceID || v.branchID !== branch.id) continue;
        if (!lineageIDs.has(v.itemID)) continue;
        if (cutoff !== undefined && v.revision > cutoff) continue;
        matches.push(v);
      }
    }

    return matches
      .sort((a, b) => b.version - a.version || b.revision - a.revision)
      .slice(0, limit);
  }

  async revertFileVersion(input: FileSpaceScopeInput & {
    branchID?: string;
    itemID: string;
    targetVersion: number;
  }): Promise<CommittedItemMutation> {
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    this.requireBranchForContext(context, input.branchID);
    const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
    const versions = await this.listFileVersions({ ...input, branchID, limit: 500 });
    const target = versions.find((v) => v.version === input.targetVersion);
    if (!target) {
      throw new Error("version not found");
    }
    return this.runItemMutation(async () => {
      const effective = this.effectiveItemsForBranch(input.fileSpaceID, branchID);
      const current = effective.find((candidate) => candidate.id === input.itemID || candidate.originItemID === input.itemID);
      if (!current) {
        throw new Error("item not found");
      }
      const isCOW = (current.branchID ?? DEFAULT_BRANCH_ID) !== branchID;
      const nextVersion = Math.max(current.version, ...versions.map((v) => v.version)) + 1;
      const revision = (this.fileSpaceRevisions.get(input.fileSpaceID) ?? 0) + 1;
      const originItemID = isCOW ? (current.originItemID ?? current.id) : current.originItemID;
      const nextItem: FileSpaceItem = {
        ...itemFromVersion(target, originItemID),
        id: isCOW ? prefixedID("item") : current.id,
        branchID,
        parentItemID: current.parentItemID,
        name: current.name,
        version: nextVersion,
        modifiedAt: input.now.toISOString(),
      };
      this.fileSpaceItems.set(nextItem.id, nextItem);
      this.fileSpaceRevisions.set(input.fileSpaceID, revision);
      this.registerVersionInMemory(nextItem, revision, input.now);
      this.setBranchHeadInMemory(input.fileSpaceID, branchID, revision);
      this.appendChange(input.fileSpaceID, { revision, operation: "upsert", itemID: nextItem.id, item: nextItem });
      return { status: "committed", item: nextItem, revision };
    });
  }

  async principalScopeHash(input: FileSpaceScopeInput): Promise<string> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    if (context.fullSpaceAccess) {
      return "full";
    }
    const grants = [...this.folderGrantsFor(input.fileSpaceID, context.user.id).entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([folderID, access]) => `${folderID}:${access}`)
      .join(",");
    return createHash("sha256").update(`${context.user.id}|${grants}`).digest("hex").slice(0, 16);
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
