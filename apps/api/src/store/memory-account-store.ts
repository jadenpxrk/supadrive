import { randomBytes } from "node:crypto";

import type { AccessKeySummary, CreatedAccessKey } from "../contracts/access-keys.js";
import type { E2eeDeviceRecord, E2eeDeviceStatus, E2eeOwnerState } from "../contracts/e2ee.js";
import type {
  CreateFileSpaceResponse,
  CreateTeamResponse,
  EncryptionMode,
  FileSpace,
  FileSpaceAccess,
  StorageClass,
  Workspace,
  GrantedFileSpaceAccess,
  LoginResponse,
  TeamDirectory,
  TeamInvite,
  TeamRole,
  TeamState,
  User,
} from "../contracts/account.js";
import { fileSpaceDeletionDelayDays, fileSpaceDeletionPhrase } from "../contracts/account.js";
import type { AcquireFileLockResult, FileLockRecord, FileLockType } from "../contracts/files-api.js";
import { generateAccessKeySecret, isAccessKeyToken } from "../services/access-key.js";
import {
  buildAppConfig,
  joinPrefix,
  type AccountStore,
  type FileLockScope,
  type FileSpaceAuthScope,
  type FileSpaceEncryptionRecord,
  type LoginCode,
  type NewAccessKeyRecord,
  type RotatedFileSpaceEncryptionKey,
  type SessionRecord,
  type StorageDefaults,
  type TeamStorageConfigRecord,
} from "./account-store.js";
import {
  includedStorageBytes,
  inviteExpiry,
  planLimits,
  quotaAfterMemberJoin,
} from "./workspace-plan.js";
import {
  canManageTeam,
  defaultGrantAccess,
  inviteStatus,
  memberFileSpaceAccess,
} from "./workspace-membership.js";
import { MemoryFileSpaceItems } from "./memory-file-space-items.js";
import { prefixedID } from "./memory-account-core.js";
import { pendingUploadObjectKeys } from "./file-space-store.js";
import { findLockConflict } from "./file-locks.js";
export { importLegacyItems } from "./memory-legacy-items.js";

export class MemoryAccountStore extends MemoryFileSpaceItems implements AccountStore {
  private readonly fileLocks = new Map<string, FileLockRecord>();
  private readonly e2eeOwners = new Map<string, E2eeOwnerState>();
  private readonly e2eeDeviceRecords = new Map<string, E2eeDeviceRecord>();

  async createUser(input: { email: string; name?: string }): Promise<User> {
    const existingID = this.state.usersByEmail.get(input.email);
    if (existingID) {
      return this.state.users.get(existingID)!;
    }
    const user: User = {
      id: prefixedID("user"),
      email: input.email,
      name: input.name,
      createdAt: new Date().toISOString(),
    };
    this.state.users.set(user.id, user);
    this.state.usersByEmail.set(user.email, user.id);
    return user;
  }

  async userByEmail(email: string): Promise<User | null> {
    const userID = this.state.usersByEmail.get(email);
    return userID ? this.state.users.get(userID) ?? null : null;
  }

  async userByID(userID: string): Promise<User | null> {
    return this.state.users.get(userID) ?? null;
  }

  async createLoginCode(input: { email: string; code: string; expiresAt: string }): Promise<LoginCode> {
    const record = { email: input.email, code: input.code, expiresAt: input.expiresAt };
    this.state.loginCodes.set(input.email, record);
    return record;
  }

  async consumeLoginCode(input: { email: string; code: string; now: Date }): Promise<User> {
    const record = this.state.loginCodes.get(input.email);
    if (!record || record.code !== input.code || Date.parse(record.expiresAt) <= input.now.getTime()) {
      throw new Error("invalid sign-in code");
    }
    const user = await this.userByEmail(input.email) ?? await this.createUser({ email: input.email });
    this.state.loginCodes.delete(input.email);
    return user;
  }

  async createSession(input: { userID: string; deviceID: string; expiresAt: string }): Promise<SessionRecord> {
    const record = {
      token: `bw_${randomBytes(32).toString("base64url")}`,
      userID: input.userID,
      deviceID: input.deviceID,
      expiresAt: input.expiresAt,
    };
    this.state.sessions.set(record.token, record);
    return record;
  }

  async restoreSession(input: { token: string; deviceID: string; now: Date; storage: StorageDefaults }): Promise<LoginResponse> {
    const session = this.state.sessions.get(input.token);
    if (!session || session.deviceID !== input.deviceID || Date.parse(session.expiresAt) <= input.now.getTime()) {
      throw new Error("session expired");
    }
    const user = this.state.users.get(session.userID);
    if (!user) {
      throw new Error("session user not found");
    }
    return this.loginResponseFor(user, session, input.storage);
  }

  async revokeSession(input: { token: string; now: Date }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    await this.revokeDeviceSessions({ ...input, deviceID: session.deviceID });
  }

  async revokeDeviceSessions(input: { token: string; deviceID: string; now: Date }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    for (const [token, candidate] of this.state.sessions) {
      if (candidate.userID === session.userID && candidate.deviceID === input.deviceID) {
        this.state.sessions.delete(token);
      }
    }
  }

  async revokeAllSessions(input: { token: string; now: Date }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    for (const [token, candidate] of this.state.sessions) {
      if (candidate.userID === session.userID) {
        this.state.sessions.delete(token);
      }
    }
  }

  async createTeam(input: {
    ownerUserID: string;
    name: string;
    workspaceName: string;
    deviceID: string;
    sessionExpiresAt: string;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse> {
    const user = this.state.users.get(input.ownerUserID);
    if (!user) {
      throw new Error("owner user not found");
    }
    const team = {
      id: prefixedID("team"),
      name: input.name,
      plan: "Supadrive Starter",
      quotaBytes: 100 * 1_000_000_000,
      createdAt: new Date().toISOString(),
    };
    const workspace = {
      id: prefixedID("workspace"),
      teamID: team.id,
      name: input.workspaceName,
      createdAt: team.createdAt,
    };
    this.state.teams.set(team.id, team);
    this.state.workspaces.set(workspace.id, workspace);
    this.state.storageByTeam.set(team.id, input.storage);
    this.state.memberships.push({ teamID: team.id, userID: user.id, role: "owner", createdAt: team.createdAt });
    const session = await this.createSession({
      userID: user.id,
      deviceID: input.deviceID,
      expiresAt: input.sessionExpiresAt,
    });
    return {
      team,
      workspace,
      appConfig: buildAppConfig({ user, team, workspace, deviceID: input.deviceID, storage: input.storage }),
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
    };
  }

  async teamState(input: { teamID: string; token: string; now: Date; storage: StorageDefaults }): Promise<TeamState> {
    await this.purgeExpiredFileSpaces(input.now, input.storage);
    const session = this.state.sessions.get(input.token);
    if (!session || Date.parse(session.expiresAt) <= input.now.getTime()) {
      throw new Error("session expired");
    }
    if (!this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const team = this.state.teams.get(input.teamID);
    if (!team) {
      throw new Error("team not found");
    }
    const user = this.state.users.get(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    const workspaces = [...this.state.workspaces.values()].filter((workspace) => workspace.teamID === input.teamID);
    const storage = this.state.storageByTeam.get(team.id) ?? input.storage;
    const fileSpaces = [...this.state.fileSpaces.values()]
      .filter((fileSpace) => fileSpace.teamID === input.teamID)
      .filter((fileSpace) => this.canAccessFileSpace(session.userID, fileSpace.id, "read"))
      .map((fileSpace) => {
        const workspace = workspaces.find((candidate) => candidate.id === fileSpace.workspaceID);
        if (!workspace) {
          throw new Error("workspace not found");
        }
        return {
          ...fileSpace,
          appConfig: buildAppConfig({ user, team, workspace, fileSpace, deviceID: session.deviceID, storage }),
        };
      });
    return { team, workspaces, fileSpaces };
  }

  async createFileSpace(input: {
    teamID: string;
    workspaceID: string;
    name: string;
    deviceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    caseSensitive?: boolean;
    encryptionMode?: EncryptionMode;
    kmsKeyArn?: string;
    wrappedDek?: string;
    storageClass?: StorageClass;
    region?: string;
  }): Promise<CreateFileSpaceResponse> {
    let userID: string;
    if (isAccessKeyToken(input.token)) {
      const key = await this.resolveAccessKey(input);
      if (!key.isAdmin || key.fileSpaceID !== null || key.teamID !== input.teamID || key.workspaceID !== input.workspaceID) {
        throw new Error("forbidden");
      }
      userID = key.createdBy;
    } else {
      userID = this.requireLiveSession(input.token, input.now).userID;
    }
    if (!this.isTeamMember(input.teamID, userID)) {
      throw new Error("team not found");
    }
    const user = this.state.users.get(userID);
    const team = this.state.teams.get(input.teamID);
    const workspace = this.state.workspaces.get(input.workspaceID);
    if (!user || !team || !workspace || workspace.teamID !== input.teamID) {
      throw new Error("workspace not found");
    }
    const normalizedName = input.name.trim().toLowerCase();
    const existing = [...this.state.fileSpaces.values()].find((candidate) =>
      candidate.workspaceID === workspace.id && candidate.name.trim().toLowerCase() === normalizedName,
    );
    const encryptionMode = input.encryptionMode ?? "none";
    const fileSpace = existing ?? {
      id: prefixedID("filespace"),
      teamID: team.id,
      workspaceID: workspace.id,
      name: input.name,
      caseSensitive: input.caseSensitive ?? false,
      encryptionMode,
      kmsKeyArn: input.kmsKeyArn ?? null,
      dekVersion: 1,
      storageClass: input.storageClass ?? "multi-zone",
      ...(input.region ? { region: input.region } : {}),
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    };
    this.state.fileSpaces.set(fileSpace.id, fileSpace);
    if (!existing) {
      if (encryptionMode === "managed_kms" && input.wrappedDek) {
        this.state.fileSpaceKeys.set(fileSpace.id, [{
          dekVersion: 1,
          wrappedDek: input.wrappedDek,
          kmsKeyArn: fileSpace.kmsKeyArn ?? null,
          createdAt: fileSpace.createdAt,
        }]);
      }
      this.grantWriteToTeamMembers(fileSpace.id, team.id, fileSpace.createdAt);
      this.ensureMainBranch(fileSpace.id, user.id, fileSpace.createdAt);
    }
    return {
      fileSpace,
      appConfig: buildAppConfig({
        user,
        team,
        workspace,
        fileSpace,
        deviceID: input.deviceID,
        storage: this.state.storageByTeam.get(team.id) ?? input.storage,
      }),
    };
  }

  async deleteFileSpace(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<void> {
    await this.storageGrantContext({ ...input, minAccess: "write" });
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!fileSpace) throw new Error("filespace not found");
    this.state.fileSpaces.set(input.fileSpaceID, { ...fileSpace, purgeAt: input.now.toISOString() });
    await this.purgeExpiredFileSpaces(input.now, input.storage);
  }

  async scheduleFileSpaceDeletion(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    confirmationPhrase: string;
    code?: string;
  }): Promise<{ purgeAt: string }> {
    if (input.confirmationPhrase !== fileSpaceDeletionPhrase) {
      throw new Error("Type delete space to confirm.");
    }
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    if (context.principalKind === "access_key") {
      const key = await this.resolveAccessKey(input);
      if (!key.isAdmin || key.fileSpaceID !== null) {
        throw new Error("forbidden");
      }
    } else {
      const codeUser = await this.consumeLoginCode({ email: context.user.email, code: input.code ?? "", now: input.now });
      if (codeUser.id !== context.user.id) {
        throw new Error("invalid sign-in code");
      }
    }
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!fileSpace) {
      throw new Error("filespace not found");
    }
    const purgeAt = new Date(input.now.getTime() + fileSpaceDeletionDelayDays * 24 * 60 * 60 * 1000).toISOString();
    this.state.fileSpaces.set(input.fileSpaceID, { ...fileSpace, purgeAt });
    return { purgeAt };
  }

  async cancelFileSpaceDeletion(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<void> {
    await this.storageGrantContext({ ...input, minAccess: "write" });
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!fileSpace?.purgeAt) {
      throw new Error("filespace not found");
    }
    const { purgeAt: _purgeAt, ...rest } = fileSpace;
    this.state.fileSpaces.set(input.fileSpaceID, rest);
  }

  async purgeExpiredFileSpaces(now: Date, fallbackStorage: StorageDefaults): Promise<void> {
    for (const [fileSpaceID, fileSpace] of this.state.fileSpaces) {
      if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= now.getTime()) {
        const garbageStorage = this.garbageStorageForFileSpace(fileSpaceID, fallbackStorage);
        if (!garbageStorage) continue;
        const items = [...this.fileSpaceItems.values()].filter((item) => item.fileSpaceID === fileSpaceID);
        for (const item of items) {
          const references = [
            ...(item.objectKey ? [{ objectKey: item.objectKey, objectVersionID: item.objectVersionID }] : []),
            ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [{ objectKey: chunk.key }] : []),
          ];
          for (const reference of references) this.enqueueGarbageCandidate({
            fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            ...reference,
            reason: "filespace_deleted",
            now,
          });
        }
        for (const version of this.fileVersions) {
          if (version.fileSpaceID !== fileSpaceID) continue;
          const references = [
            ...(version.objectKey ? [{ objectKey: version.objectKey, objectVersionID: version.objectVersionID }] : []),
            ...(version.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string" ? [{ objectKey: chunk.key }] : []),
          ];
          for (const reference of references) this.enqueueGarbageCandidate({
            fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            ...reference,
            reason: "filespace_deleted",
            now,
          });
        }
        for (const upload of this.fileSpaceUploads.values()) {
          if (upload.fileSpaceID !== fileSpaceID) continue;
          for (const objectKey of pendingUploadObjectKeys(upload)) {
            this.enqueueGarbageCandidate({
              fileSpaceID,
              teamID: garbageStorage.teamID,
              storage: garbageStorage.storage,
              storagePrefix: garbageStorage.storagePrefix,
              objectKey,
              reason: "filespace_deleted",
              now,
            });
          }
        }
        const basePrefix = garbageStorage.storagePrefix;
        for (const objectKey of [joinPrefix(basePrefix, "control.json"), joinPrefix(basePrefix, "priority.json")]) {
          this.enqueueGarbageCandidate({
            fileSpaceID,
            teamID: garbageStorage.teamID,
            storage: garbageStorage.storage,
            storagePrefix: garbageStorage.storagePrefix,
            objectKey,
            reason: "filespace_deleted",
            now,
          });
        }
        this.removeFileSpace(fileSpaceID);
      }
    }
  }

  private removeFileSpace(fileSpaceID: string): void {
    this.state.fileSpaces.delete(fileSpaceID);
    this.state.grants = this.state.grants.filter((grant) => grant.fileSpaceID !== fileSpaceID);
    this.state.folderGrants = this.state.folderGrants.filter((grant) => grant.fileSpaceID !== fileSpaceID);
    for (const [linkID, link] of this.itemLinks) {
      if (link.fileSpaceID === fileSpaceID) {
        this.itemLinks.delete(linkID);
      }
    }
    for (const [itemID, item] of this.fileSpaceItems) {
      if (item.fileSpaceID === fileSpaceID) {
        this.fileSpaceItems.delete(itemID);
      }
    }
    this.fileSpaceRevisions.delete(fileSpaceID);
    this.fileSpaceBootstrapped.delete(fileSpaceID);
    this.fileSpacePublishedRevisions.delete(fileSpaceID);
    this.fileSpaceChangeRecords.delete(fileSpaceID);
    this.priorityRequests.delete(fileSpaceID);
    const idempotencyPrefix = `${fileSpaceID}:`;
    for (const key of this.fileSpaceIdempotency.keys()) {
      if (key.startsWith(idempotencyPrefix)) {
        this.fileSpaceIdempotency.delete(key);
      }
    }
    for (const [uploadID, upload] of this.fileSpaceUploads) {
      if (upload.fileSpaceID === fileSpaceID) {
        this.fileSpaceUploads.delete(uploadID);
      }
    }
    for (const key of this.pushTokensBySpaceDevice.keys()) {
      if (key.startsWith(`${fileSpaceID}:`)) {
        this.pushTokensBySpaceDevice.delete(key);
      }
    }
    for (const [keyID, accessKey] of this.state.accessKeys) {
      if (accessKey.fileSpaceID === fileSpaceID) {
        this.state.accessKeys.delete(keyID);
      }
    }
    for (const key of this.blobs.keys()) {
      if (key.startsWith(`${fileSpaceID}\0`)) this.blobs.delete(key);
    }
    for (const key of this.branches.keys()) {
      if (key.startsWith(`${fileSpaceID}\0`)) this.branches.delete(key);
    }
    for (const key of this.branchTombstones.keys()) {
      if (key.startsWith(`${fileSpaceID}\0`)) this.branchTombstones.delete(key);
    }
    for (let i = this.fileVersions.length - 1; i >= 0; i -= 1) {
      if (this.fileVersions[i]!.fileSpaceID === fileSpaceID) this.fileVersions.splice(i, 1);
    }
  }

  async teamDirectory(input: { teamID: string; token: string; now: Date }): Promise<TeamDirectory> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    const team = this.state.teams.get(input.teamID);
    const currentUser = this.state.users.get(session.userID);
    if (!team || !currentUser) {
      throw new Error("team not found");
    }
    const fileSpaces = [...this.state.fileSpaces.values()].filter((fileSpace) => fileSpace.teamID === team.id);
    const members = this.state.memberships
      .filter((membership) => membership.teamID === team.id)
      .map((membership) => {
        const user = this.state.users.get(membership.userID);
        if (!user) {
          throw new Error("team not found");
        }
        return {
          userID: user.id,
          email: user.email,
          name: user.name,
          role: membership.role,
          createdAt: membership.createdAt ?? team.createdAt,
          access: fileSpaces.map((fileSpace) => ({
            fileSpaceID: fileSpace.id,
            fileSpaceName: fileSpace.name,
            access: memberFileSpaceAccess(
              membership.role,
              this.state.grants.find((grant) => grant.fileSpaceID === fileSpace.id && grant.userID === user.id),
            ),
          })),
        };
      });
    const invites = this.state.invites
      .filter((invite) => invite.teamID === team.id && !invite.acceptedAt)
      .map((invite) => this.toTeamInvite(invite, team.name, input.now));
    const usedBytes = this.usedBytesForTeam(team.id);
    const limits = planLimits(team.plan);
    return {
      team,
      currentUserID: currentUser.id,
      currentUserRole: role,
      usage: {
        plan: team.plan,
        planID: limits.id,
        planName: limits.name,
        memberCount: members.length,
        maxMembers: limits.maxMembers,
        usedBytes,
        includedBytes: includedStorageBytes(team.plan, members.length),
        quotaBytes: team.quotaBytes,
        maxBytes: limits.maxBytes,
      },
      members,
      invites,
    };
  }

  async createInvite(input: {
    teamID: string;
    email: string;
    defaultAccess: GrantedFileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<TeamInvite> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const team = this.state.teams.get(input.teamID);
    const inviter = this.state.users.get(session.userID);
    if (!team || !inviter) {
      throw new Error("team not found");
    }
    if (inviter.email === input.email) {
      throw new Error("cannot invite yourself");
    }
    const existingUserID = this.state.usersByEmail.get(input.email);
    if (existingUserID && this.isTeamMember(team.id, existingUserID)) {
      throw new Error("already a member");
    }
    const pending = this.state.invites.find((invite) =>
      invite.teamID === team.id && invite.email === input.email && inviteStatus(invite, input.now) === "pending",
    );
    if (pending) {
      throw new Error("invite already pending");
    }
    this.requireAvailableSeat(team, input.now, "invite");
    const createdAt = input.now.toISOString();
    const invite = {
      id: prefixedID("invite"),
      teamID: team.id,
      email: input.email,
      role: "member" as const,
      defaultAccess: defaultGrantAccess(input.defaultAccess),
      invitedByUserID: inviter.id,
      expiresAt: inviteExpiry(input.now),
      createdAt,
    };
    this.state.invites.push(invite);
    return this.toTeamInvite(invite, team.name, input.now);
  }

  async revokeInvite(input: { teamID: string; inviteID: string; token: string; now: Date }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const index = this.state.invites.findIndex((invite) => invite.id === input.inviteID && invite.teamID === input.teamID);
    if (index < 0) {
      throw new Error("invite not found");
    }
    this.state.invites.splice(index, 1);
  }

  async acceptInvite(input: {
    inviteID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse> {
    const session = this.requireLiveSession(input.token, input.now);
    const user = this.state.users.get(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    const invite = this.state.invites.find((candidate) => candidate.id === input.inviteID);
    if (!invite || inviteStatus(invite, input.now) !== "pending") {
      throw new Error("invite not found");
    }
    if (invite.email !== user.email) {
      throw new Error("forbidden");
    }
    const team = this.state.teams.get(invite.teamID);
    const workspace = [...this.state.workspaces.values()].find((candidate) => candidate.teamID === invite.teamID);
    if (!team || !workspace) {
      throw new Error("team not found");
    }
    if (this.isTeamMember(team.id, user.id)) {
      throw new Error("already a member");
    }
    this.requireAvailableSeat(team, input.now, "accept");
    invite.acceptedAt = input.now.toISOString();
    this.state.memberships.push({ teamID: team.id, userID: user.id, role: "member", createdAt: input.now.toISOString() });
    const memberCount = this.state.memberships.filter((membership) => membership.teamID === team.id).length;
    team.quotaBytes = quotaAfterMemberJoin(team.plan, team.quotaBytes, memberCount);
    for (const fileSpace of this.state.fileSpaces.values()) {
      if (fileSpace.teamID !== team.id) {
        continue;
      }
      this.upsertGrant(fileSpace.id, team.id, user.id, invite.defaultAccess, input.now.toISOString());
    }
    return {
      team,
      workspace,
      appConfig: buildAppConfig({
        user,
        team,
        workspace,
        deviceID: session.deviceID,
        storage: this.state.storageByTeam.get(team.id) ?? input.storage,
      }),
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
    };
  }

  async pendingInvites(input: { token: string; now: Date }): Promise<TeamInvite[]> {
    const session = this.requireLiveSession(input.token, input.now);
    const user = this.state.users.get(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    return this.state.invites
      .filter((invite) => invite.email === user.email && inviteStatus(invite, input.now) === "pending")
      .map((invite) => {
        const team = this.state.teams.get(invite.teamID);
        return this.toTeamInvite(invite, team?.name ?? "Workspace", input.now);
      });
  }

  async removeMember(input: { teamID: string; userID: string; token: string; now: Date }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    const role = this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    const removingSelf = session.userID === input.userID;
    if (!removingSelf && !canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const targetRole = this.teamRole(input.teamID, input.userID);
    if (!targetRole) {
      throw new Error("member not found");
    }
    if (targetRole === "owner") {
      throw new Error("transfer ownership before removing the owner");
    }
    this.state.memberships = this.state.memberships.filter((membership) =>
      !(membership.teamID === input.teamID && membership.userID === input.userID),
    );
    this.state.grants = this.state.grants.filter((grant) =>
      !(grant.teamID === input.teamID && grant.userID === input.userID),
    );
    const teamFileSpaceIDs = new Set([...this.state.fileSpaces.values()]
      .filter((fileSpace) => fileSpace.teamID === input.teamID)
      .map((fileSpace) => fileSpace.id));
    this.state.folderGrants = this.state.folderGrants.filter((grant) =>
      !(teamFileSpaceIDs.has(grant.fileSpaceID) && grant.userID === input.userID),
    );
  }

  async updateMemberRole(input: {
    teamID: string;
    userID: string;
    role: TeamRole;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    const actorRole = this.teamRole(input.teamID, session.userID);
    if (!actorRole) {
      throw new Error("team not found");
    }
    if (!canManageTeam(actorRole)) {
      throw new Error("forbidden");
    }
    const membership = this.state.memberships.find((candidate) =>
      candidate.teamID === input.teamID && candidate.userID === input.userID,
    );
    if (!membership) {
      throw new Error("member not found");
    }
    if (input.role === "member") {
      if (membership.role === "owner") {
        throw new Error("ownership must be transferred");
      }
      return;
    }
    if (membership.role === "owner") {
      return;
    }
    const actorMembership = this.state.memberships.find((candidate) =>
      candidate.teamID === input.teamID && candidate.userID === session.userID,
    )!;
    actorMembership.role = "member";
    membership.role = "owner";
  }

  async setFileSpaceGrant(input: {
    teamID: string;
    fileSpaceID: string;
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
    if (!fileSpace || fileSpace.teamID !== input.teamID) {
      throw new Error("filespace not found");
    }
    const targetRole = this.teamRole(input.teamID, input.userID);
    if (!targetRole) {
      throw new Error("member not found");
    }
    if (targetRole === "owner") {
      throw new Error("cannot change owner access");
    }
    if (input.access === "none") {
      this.state.grants = this.state.grants.filter((grant) =>
        !(grant.fileSpaceID === input.fileSpaceID && grant.userID === input.userID),
      );
      return;
    }
    this.upsertGrant(input.fileSpaceID, input.teamID, input.userID, input.access, input.now.toISOString());
  }

  async createAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    name: string;
    access: GrantedFileSpaceAccess;
    branchID?: string;
    expiresAt: string | null;
    token: string;
    now: Date;
  }): Promise<CreatedAccessKey> {
    const session = this.requireLiveSession(input.token, input.now);
    const workspace = this.state.workspaces.get(input.workspaceID);
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!this.canAccessFileSpace(session.userID, fileSpace.id, "write")) {
      throw new Error("forbidden");
    }
    return this.insertAccessKey({
      teamID: input.teamID,
      workspaceID: input.workspaceID,
      fileSpaceID: input.fileSpaceID,
      branchID: input.branchID ?? null,
      name: input.name,
      access: input.access,
      isAdmin: false,
      ownerType: "user",
      parentKeyID: null,
      createdBy: session.userID,
      expiresAt: input.expiresAt,
      now: input.now,
    });
  }

  async insertAccessKey(input: NewAccessKeyRecord): Promise<CreatedAccessKey> {
    const { secret, keyPrefix, keyHash } = generateAccessKeySecret();
    const record = {
      id: prefixedID("key"),
      teamID: input.teamID,
      workspaceID: input.workspaceID,
      fileSpaceID: input.fileSpaceID,
      branchID: input.branchID,
      name: input.name,
      keyPrefix,
      keyHash,
      access: input.isAdmin ? "admin" as const : input.access,
      ownerType: input.ownerType,
      parentKeyID: input.parentKeyID,
      createdBy: input.createdBy,
      createdAt: input.now.toISOString(),
      expiresAt: input.expiresAt,
      revokedAt: null,
      lastUsedAt: null,
    };
    this.state.accessKeys.set(record.id, record);
    const { keyHash: _keyHash, ...summary } = record;
    return { ...summary, secret };
  }

  async accessKeyByID(keyID: string): Promise<AccessKeySummary | null> {
    const key = this.state.accessKeys.get(keyID);
    if (!key) return null;
    const { keyHash: _keyHash, ...summary } = key;
    return summary;
  }

  async listAccessKeyRecords(filter: { teamID?: string; workspaceID?: string; createdBy?: string }): Promise<AccessKeySummary[]> {
    return [...this.state.accessKeys.values()]
      .filter((key) =>
        (filter.teamID === undefined || key.teamID === filter.teamID)
        && (filter.workspaceID === undefined || key.workspaceID === filter.workspaceID)
        && (filter.createdBy === undefined || key.createdBy === filter.createdBy))
      .sort((left, right) =>
        Date.parse(right.createdAt) - Date.parse(left.createdAt)
        || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .map(({ keyHash: _keyHash, ...summary }) => summary);
  }

  async revokeAccessKeyIDs(input: { keyIDs: string[]; now: Date }): Promise<void> {
    for (const keyID of input.keyIDs) {
      const key = this.state.accessKeys.get(keyID);
      if (key && !key.revokedAt) key.revokedAt = input.now.toISOString();
    }
  }

  async sessionUserID(input: { token: string; now: Date }): Promise<string> {
    if (isAccessKeyToken(input.token)) throw new Error("forbidden");
    return this.requireLiveSession(input.token, input.now).userID;
  }

  async memberRole(input: { teamID: string; userID: string }): Promise<TeamRole | null> {
    return this.teamRole(input.teamID, input.userID);
  }

  async workspaceByIDRecord(workspaceID: string): Promise<Workspace | null> {
    return this.state.workspaces.get(workspaceID) ?? null;
  }

  async workspaceFileSpaces(workspaceID: string): Promise<FileSpace[]> {
    return [...this.state.fileSpaces.values()]
      .filter((fileSpace) => fileSpace.workspaceID === workspaceID && !fileSpace.purgeAt)
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
  }

  async e2eeOwnerState(fileSpaceID: string): Promise<E2eeOwnerState> {
    return { ...(this.e2eeOwners.get(fileSpaceID) ?? { fileSpaceID, ownerFingerprint: null, signingPublicKey: null, signingGeneration: 1 }) };
  }

  async setE2eeOwner(input: { fileSpaceID: string; ownerFingerprint: string; signingPublicKey: string }): Promise<E2eeOwnerState> {
    const current = await this.e2eeOwnerState(input.fileSpaceID);
    const next = { ...current, ownerFingerprint: input.ownerFingerprint, signingPublicKey: input.signingPublicKey };
    this.e2eeOwners.set(input.fileSpaceID, next);
    return { ...next };
  }

  async rotateE2eeSigning(input: {
    fileSpaceID: string;
    signingPublicKey: string;
    rewrappedGrants: Array<{ deviceFingerprint: string; wrappedDriveKey: string }>;
    now: Date;
  }): Promise<E2eeOwnerState> {
    const current = await this.e2eeOwnerState(input.fileSpaceID);
    const next = { ...current, signingPublicKey: input.signingPublicKey, signingGeneration: current.signingGeneration + 1 };
    for (const grant of input.rewrappedGrants) {
      const device = this.e2eeDeviceRecords.get(`${input.fileSpaceID}\0${grant.deviceFingerprint}`);
      if (!device || device.status !== "granted") continue;
      Object.assign(device, { wrappedDriveKey: grant.wrappedDriveKey, signingGeneration: next.signingGeneration, updatedAt: input.now.toISOString() });
    }
    this.e2eeOwners.set(input.fileSpaceID, next);
    return { ...next };
  }

  async upsertE2eeDeviceRequest(input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    publicKeyBase64: string;
    access: GrantedFileSpaceAccess;
    requestedBy: string;
    now: Date;
  }): Promise<E2eeDeviceRecord> {
    const key = `${input.fileSpaceID}\0${input.deviceFingerprint}`;
    const existing = this.e2eeDeviceRecords.get(key);
    const timestamp = input.now.toISOString();
    const record: E2eeDeviceRecord = {
      fileSpaceID: input.fileSpaceID,
      deviceFingerprint: input.deviceFingerprint,
      publicKeyBase64: input.publicKeyBase64,
      wrappedDriveKey: null,
      status: "pending",
      access: input.access,
      signingGeneration: existing?.signingGeneration ?? 1,
      requestedBy: input.requestedBy,
      grantedBy: null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    this.e2eeDeviceRecords.set(key, record);
    return { ...record };
  }

  async e2eeDevices(input: { fileSpaceID: string; status?: E2eeDeviceStatus }): Promise<E2eeDeviceRecord[]> {
    return [...this.e2eeDeviceRecords.values()]
      .filter((device) => device.fileSpaceID === input.fileSpaceID && (input.status === undefined || device.status === input.status))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.deviceFingerprint.localeCompare(right.deviceFingerprint))
      .map((device) => ({ ...device }));
  }

  async e2eeDevice(input: { fileSpaceID: string; deviceFingerprint: string }): Promise<E2eeDeviceRecord | null> {
    const device = this.e2eeDeviceRecords.get(`${input.fileSpaceID}\0${input.deviceFingerprint}`);
    return device ? { ...device } : null;
  }

  async updateE2eeDevice(input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    status: E2eeDeviceStatus;
    wrappedDriveKey: string | null;
    access?: GrantedFileSpaceAccess;
    grantedBy?: string;
    now: Date;
  }): Promise<E2eeDeviceRecord | null> {
    const device = this.e2eeDeviceRecords.get(`${input.fileSpaceID}\0${input.deviceFingerprint}`);
    if (!device) return null;
    const owner = await this.e2eeOwnerState(input.fileSpaceID);
    Object.assign(device, {
      status: input.status,
      wrappedDriveKey: input.wrappedDriveKey,
      ...(input.access ? { access: input.access } : {}),
      ...(input.grantedBy ? { grantedBy: input.grantedBy } : {}),
      ...(input.status === "granted" ? { signingGeneration: owner.signingGeneration } : {}),
      updatedAt: input.now.toISOString(),
    });
    return { ...device };
  }

  async listAccessKeys(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  }): Promise<AccessKeySummary[]> {
    const session = this.requireLiveSession(input.token, input.now);
    const workspace = this.state.workspaces.get(input.workspaceID);
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!this.canAccessFileSpace(session.userID, fileSpace.id, "read")) {
      throw new Error("filespace not found");
    }
    return [...this.state.accessKeys.values()]
      .filter((key) =>
        key.teamID === input.teamID
        && key.workspaceID === input.workspaceID
        && key.fileSpaceID === input.fileSpaceID)
      .sort((left, right) =>
        Date.parse(right.createdAt) - Date.parse(left.createdAt)
        || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .map(({ keyHash: _keyHash, ...summary }) => summary);
  }

  async revokeAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    keyID: string;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = this.requireLiveSession(input.token, input.now);
    const workspace = this.state.workspaces.get(input.workspaceID);
    const fileSpace = this.state.fileSpaces.get(input.fileSpaceID);
    if (!this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!this.canAccessFileSpace(session.userID, fileSpace.id, "write")) {
      throw new Error("forbidden");
    }
    const key = this.state.accessKeys.get(input.keyID);
    if (!key || key.teamID !== input.teamID || key.workspaceID !== input.workspaceID || key.fileSpaceID !== input.fileSpaceID) {
      throw new Error("access key not found");
    }
    if (!key.revokedAt) {
      key.revokedAt = input.now.toISOString();
    }
  }

  async fileSpaceEncryption(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<FileSpaceEncryptionRecord> {
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const dekVersion = context.fileSpace.dekVersion ?? 1;
    const key = this.state.fileSpaceKeys.get(context.fileSpace.id)?.find((candidate) => candidate.dekVersion === dekVersion);
    return {
      fileSpaceID: context.fileSpace.id,
      encryptionMode: context.fileSpace.encryptionMode ?? "none",
      kmsKeyArn: context.fileSpace.kmsKeyArn ?? null,
      wrappedDek: key?.wrappedDek ?? null,
      dekVersion,
    };
  }

  async fileSpaceEncryptionKeyVersion(input: FileSpaceAuthScope & { dekVersion?: number }): Promise<FileSpaceEncryptionRecord> {
    const current = await this.fileSpaceEncryption(input);
    if (input.dekVersion === undefined || input.dekVersion === current.dekVersion) return current;
    const key = this.state.fileSpaceKeys.get(current.fileSpaceID)?.find((candidate) => candidate.dekVersion === input.dekVersion);
    if (!key) throw new Error("encryption key version not found");
    return { ...current, kmsKeyArn: key.kmsKeyArn, wrappedDek: key.wrappedDek, dekVersion: key.dekVersion };
  }

  async rotateFileSpaceEncryptionKey(input: FileSpaceAuthScope & {
    wrappedDek: string;
    kmsKeyArn?: string | null;
  }): Promise<RotatedFileSpaceEncryptionKey> {
    this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const context = await this.storageGrantContext({ ...input, minAccess: "read" });
    const fileSpace = this.state.fileSpaces.get(context.fileSpace.id)!;
    if (fileSpace.encryptionMode !== "managed_kms") {
      throw new Error("encryption key rotation requires a managed_kms filespace");
    }
    const dekVersion = (fileSpace.dekVersion ?? 1) + 1;
    const kmsKeyArn = input.kmsKeyArn === undefined ? (fileSpace.kmsKeyArn ?? null) : input.kmsKeyArn;
    const keys = this.state.fileSpaceKeys.get(fileSpace.id) ?? [];
    keys.push({ dekVersion, wrappedDek: input.wrappedDek, kmsKeyArn, createdAt: input.now.toISOString() });
    this.state.fileSpaceKeys.set(fileSpace.id, keys);
    this.state.fileSpaces.set(fileSpace.id, { ...fileSpace, dekVersion, kmsKeyArn });
    return { fileSpaceID: fileSpace.id, encryptionMode: "managed_kms", kmsKeyArn, dekVersion };
  }

  async acquireFileLock(input: FileLockScope & {
    ownerID: string;
    lockType: FileLockType;
    rangeStart: number;
    rangeEnd: number;
    ttlSeconds: number;
  }): Promise<AcquireFileLockResult> {
    await this.storageGrantContext(input);
    const conflict = findLockConflict(this.activeFileLocks(input), input);
    if (conflict) return { status: "conflict", conflict };
    const lock: FileLockRecord = {
      fileSpaceID: input.fileSpaceID,
      branchID: input.branchID,
      itemID: input.itemID,
      ownerID: input.ownerID,
      lockType: input.lockType,
      rangeStart: input.rangeStart,
      rangeEnd: input.rangeEnd,
      expiresAt: new Date(input.now.getTime() + input.ttlSeconds * 1_000).toISOString(),
      updatedAt: input.now.toISOString(),
    };
    this.fileLocks.set(fileLockKey(input, input.ownerID), lock);
    return { status: "acquired", lock };
  }

  async releaseFileLock(input: FileLockScope & { ownerID: string }): Promise<{ released: boolean }> {
    await this.storageGrantContext(input);
    this.activeFileLocks(input);
    return { released: this.fileLocks.delete(fileLockKey(input, input.ownerID)) };
  }

  async listFileLocks(input: FileLockScope): Promise<FileLockRecord[]> {
    await this.storageGrantContext(input);
    return this.activeFileLocks(input)
      .sort((a, b) => a.rangeStart - b.rangeStart || a.ownerID.localeCompare(b.ownerID));
  }

  private activeFileLocks(input: FileLockScope): FileLockRecord[] {
    const active: FileLockRecord[] = [];
    for (const [key, lock] of this.fileLocks) {
      if (Date.parse(lock.expiresAt) <= input.now.getTime()) {
        this.fileLocks.delete(key);
      } else if (lock.fileSpaceID === input.fileSpaceID && lock.branchID === input.branchID && lock.itemID === input.itemID) {
        active.push(lock);
      }
    }
    return active;
  }

  private requireTeamOwnerSession(teamID: string, token: string, now: Date): void {
    if (isAccessKeyToken(token)) {
      throw new Error("forbidden: access keys cannot manage storage configuration");
    }
    const session = this.requireLiveSession(token, now);
    const role = this.teamRole(teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
  }

  async teamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord> {
    this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const storage = this.state.storageByTeam.get(input.teamID) ?? input.storage;
    const auth = this.state.storageAuthByTeam.get(input.teamID);
    return {
      teamID: input.teamID,
      bucket: storage.bucket,
      region: storage.region,
      ...(storage.endpointURL ? { endpointURL: storage.endpointURL } : {}),
      prefix: storage.prefix,
      isCustom: auth?.isCustom ?? false,
      ...(auth?.accessKeyIDEnc ? { accessKeyIDEnc: auth.accessKeyIDEnc } : {}),
      ...(auth?.secretAccessKeyEnc ? { secretAccessKeyEnc: auth.secretAccessKeyEnc } : {}),
      ...(auth?.iamRoleArn ? { iamRoleArn: auth.iamRoleArn } : {}),
      ...(auth?.kmsKeyArn ? { kmsKeyArn: auth.kmsKeyArn } : {}),
      ...(auth?.updatedAt ? { updatedAt: auth.updatedAt } : {}),
    };
  }

  async setTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    bucket: string;
    region: string;
    endpointURL?: string;
    prefix: string;
    accessKeyIDEnc?: string;
    secretAccessKeyEnc?: string;
    iamRoleArn?: string;
    kmsKeyArn?: string;
  }): Promise<TeamStorageConfigRecord> {
    this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const updatedAt = input.now.toISOString();
    this.state.storageByTeam.set(input.teamID, {
      bucket: input.bucket,
      region: input.region,
      ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
      prefix: input.prefix,
    });
    const auth = {
      isCustom: true,
      ...(input.accessKeyIDEnc ? { accessKeyIDEnc: input.accessKeyIDEnc } : {}),
      ...(input.secretAccessKeyEnc ? { secretAccessKeyEnc: input.secretAccessKeyEnc } : {}),
      ...(input.iamRoleArn ? { iamRoleArn: input.iamRoleArn } : {}),
      ...(input.kmsKeyArn ? { kmsKeyArn: input.kmsKeyArn } : {}),
      updatedAt,
    };
    this.state.storageAuthByTeam.set(input.teamID, auth);
    return {
      teamID: input.teamID,
      bucket: input.bucket,
      region: input.region,
      ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
      prefix: input.prefix,
      ...auth,
    };
  }

  async deleteTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord> {
    this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const updatedAt = input.now.toISOString();
    this.state.storageByTeam.set(input.teamID, {
      bucket: input.storage.bucket,
      region: input.storage.region,
      ...(input.storage.endpointURL ? { endpointURL: input.storage.endpointURL } : {}),
      prefix: input.storage.prefix,
    });
    this.state.storageAuthByTeam.set(input.teamID, { isCustom: false, updatedAt });
    return {
      teamID: input.teamID,
      bucket: input.storage.bucket,
      region: input.storage.region,
      ...(input.storage.endpointURL ? { endpointURL: input.storage.endpointURL } : {}),
      prefix: input.storage.prefix,
      isCustom: false,
      updatedAt,
    };
  }
}

function fileLockKey(scope: FileLockScope, ownerID: string): string {
  return [scope.fileSpaceID, scope.branchID, scope.itemID, ownerID].join("\0");
}
