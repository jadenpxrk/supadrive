import { randomBytes } from "node:crypto";

import type {
  CreateFileSpaceResponse,
  CreateTeamResponse,
  FileSpaceAccess,
  GrantedFileSpaceAccess,
  LoginResponse,
  TeamDirectory,
  TeamInvite,
  TeamRole,
  TeamState,
  User,
} from "../contracts/account.js";
import { fileSpaceDeletionDelayDays, fileSpaceDeletionPhrase } from "../contracts/account.js";
import {
  buildAppConfig,
  joinPrefix,
  type AccountStore,
  type LoginCode,
  type SessionRecord,
  type StorageDefaults,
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
export { importLegacyItems } from "./memory-legacy-items.js";

export class MemoryAccountStore extends MemoryFileSpaceItems implements AccountStore {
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
  }): Promise<CreateFileSpaceResponse> {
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
    if (!user || !team || !workspace || workspace.teamID !== input.teamID) {
      throw new Error("workspace not found");
    }
    const normalizedName = input.name.trim().toLowerCase();
    const existing = [...this.state.fileSpaces.values()].find((candidate) =>
      candidate.workspaceID === workspace.id && candidate.name.trim().toLowerCase() === normalizedName,
    );
    const fileSpace = existing ?? {
      id: prefixedID("filespace"),
      teamID: team.id,
      workspaceID: workspace.id,
      name: input.name,
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    };
    this.state.fileSpaces.set(fileSpace.id, fileSpace);
    if (!existing) {
      this.grantWriteToTeamMembers(fileSpace.id, team.id, fileSpace.createdAt);
    }
    return {
      fileSpace,
      appConfig: buildAppConfig({
        user,
        team,
        workspace,
        fileSpace,
        deviceID: input.deviceID,
        storage: input.storage,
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
    code: string;
  }): Promise<{ purgeAt: string }> {
    if (input.confirmationPhrase !== fileSpaceDeletionPhrase) {
      throw new Error("Type delete space to confirm.");
    }
    const context = await this.storageGrantContext({ ...input, minAccess: "write" });
    const codeUser = await this.consumeLoginCode({ email: context.user.email, code: input.code, now: input.now });
    if (codeUser.id !== context.user.id) {
      throw new Error("invalid sign-in code");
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
}
