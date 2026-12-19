import { createHash } from "node:crypto";

import type { AccessKeySummary, CreatedAccessKey } from "../contracts/access-keys.js";
import type {
  CreateFileSpaceResponse,
  CreateTeamResponse,
  EncryptionMode,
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
import type { Queryable } from "../db/postgres.js";
import type { AcquireFileLockResult, FileLockRecord, FileLockType } from "../contracts/files-api.js";
import { generateAccessKeySecret, isAccessKeyToken } from "../services/access-key.js";
import {
  buildAppConfig,
  type AccountStore,
  type FileLockScope,
  type FileSpaceAuthScope,
  type FileSpaceEncryptionRecord,
  type LoginCode,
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
import {
  accessKeyColumns,
  accessKeyFromRow,
  activeFileLocks,
  ensureMainBranch,
  fileLockColumns,
  fileLockFromRow,
  fileSpaceColumns,
  fileSpaceFromRow,
  iso,
  prefixedID,
  teamFromRow,
  userFromRow,
  workspaceFromRow,
  type AccessKeyRow,
  type FileLockRow,
  type FileSpaceRow,
  type InviteRow,
  type TeamRow,
  type UserRow,
  type WorkspaceRow,
} from "./postgres-account-rows.js";
import { findLockConflict } from "./file-locks.js";
import { PostgresFileSpaceItems } from "./postgres-file-space-items.js";

export class PostgresAccountStore extends PostgresFileSpaceItems implements AccountStore {
  async rebindHostedStorage(storage: StorageDefaults): Promise<void> {
    if (!storage.bucket || !storage.region || !storage.endpointURL) {
      return;
    }
    await this.database.query(`
      UPDATE supadrive_storage_locations
      SET bucket = $1, region = $2, endpoint_url = $3, prefix = $4
      WHERE is_custom = false
    `, [storage.bucket, storage.region, storage.endpointURL, storage.prefix]);
    await this.database.query(`
      UPDATE supadrive_file_space_garbage_candidates
      SET bucket = $1, region = $2, endpoint_url = $3
      WHERE bucket IS NULL OR region IS NULL
    `, [storage.bucket, storage.region, storage.endpointURL]);
  }

  async createUser(input: { email: string; name?: string }): Promise<User> {
    return await this.createUserWith(this.database, input);
  }

  private async createUserWith(client: Queryable, input: { email: string; name?: string }): Promise<User> {
    const result = await client.query<UserRow>(`
      INSERT INTO supadrive_users (id, email, name, created_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
      RETURNING id, email, name, created_at
    `, [prefixedID("user"), input.email, input.name ?? null, new Date().toISOString()]);
    return userFromRow(result.rows[0]);
  }

  async userByEmail(email: string): Promise<User | null> {
    const result = await this.database.query<UserRow>(`
      SELECT id, email, name, created_at
      FROM supadrive_users
      WHERE email = $1
    `, [email]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  async userByID(userID: string): Promise<User | null> {
    const result = await this.database.query<UserRow>(`
      SELECT id, email, name, created_at
      FROM supadrive_users
      WHERE id = $1
    `, [userID]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  async createLoginCode(input: { email: string; code: string; expiresAt: string }): Promise<LoginCode> {
    const result = await this.database.query<{ email: string; code: string; expires_at: Date | string }>(`
      INSERT INTO supadrive_login_codes (email, code, expires_at, created_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (email) DO UPDATE SET code = EXCLUDED.code, expires_at = EXCLUDED.expires_at, created_at = EXCLUDED.created_at
      RETURNING email, code, expires_at
    `, [input.email, input.code, input.expiresAt, new Date().toISOString()]);
    const row = result.rows[0];
    return { email: row.email, code: row.code, expiresAt: iso(row.expires_at) };
  }

  async consumeLoginCode(input: { email: string; code: string; now: Date }): Promise<User> {
    return await this.database.transaction(async (client) => {
      const deleted = await client.query<{ email: string }>(`
        DELETE FROM supadrive_login_codes
        WHERE email = $1 AND code = $2 AND expires_at > $3
        RETURNING email
      `, [input.email, input.code, input.now.toISOString()]);
      if (!deleted.rows[0]) {
        throw new Error("invalid sign-in code");
      }
      const user = await this.userByEmailWith(client, input.email);
      return user ?? await this.createUserWith(client, { email: input.email });
    });
  }

  async createSession(input: { userID: string; deviceID: string; expiresAt: string }): Promise<SessionRecord> {
    return await this.createSessionWith(this.database, input);
  }

  async restoreSession(input: { token: string; deviceID: string; now: Date; storage: StorageDefaults }): Promise<LoginResponse> {
    const session = await this.requireSession(input);
    const user = await this.userByID(session.userID);
    if (!user) {
      throw new Error("session user not found");
    }
    return await this.loginResponseFor(user, session, input.storage);
  }

  async revokeSession(input: { token: string; now: Date }): Promise<void> {
    const session = await this.requireSession(input);
    await this.revokeDeviceSessions({ ...input, deviceID: session.deviceID });
  }

  async revokeDeviceSessions(input: { token: string; deviceID: string; now: Date }): Promise<void> {
    const session = await this.requireSession(input);
    await this.database.query(`DELETE FROM supadrive_sessions WHERE user_id = $1 AND device_id = $2`, [session.userID, input.deviceID]);
  }

  async revokeAllSessions(input: { token: string; now: Date }): Promise<void> {
    const session = await this.requireSession(input);
    await this.database.query(`DELETE FROM supadrive_sessions WHERE user_id = $1`, [session.userID]);
  }

  async createTeam(input: {
    ownerUserID: string;
    name: string;
    workspaceName: string;
    deviceID: string;
    sessionExpiresAt: string;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse> {
    return await this.database.transaction(async (client) => {
      const user = await this.userByIDWith(client, input.ownerUserID);
      if (!user) {
        throw new Error("owner user not found");
      }

      const createdAt = new Date().toISOString();
      const team = teamFromRow((await client.query<TeamRow>(`
        INSERT INTO supadrive_teams (id, name, plan, quota_bytes, created_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, name, plan, quota_bytes, created_at
      `, [prefixedID("team"), input.name, "Supadrive Starter", 100 * 1_000_000_000, createdAt])).rows[0]);

      const workspace = workspaceFromRow((await client.query<WorkspaceRow>(`
        INSERT INTO supadrive_workspaces (id, team_id, name, created_at)
        VALUES ($1, $2, $3, $4)
        RETURNING id, team_id, name, created_at
      `, [prefixedID("workspace"), team.id, input.workspaceName, createdAt])).rows[0]);

      await client.query(`
        INSERT INTO supadrive_storage_locations (team_id, bucket, region, endpoint_url, prefix)
        VALUES ($1, $2, $3, $4, $5)
      `, [team.id, input.storage.bucket, input.storage.region, input.storage.endpointURL ?? null, input.storage.prefix]);

      await client.query(`
        INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at)
        VALUES ($1, $2, 'owner', $3)
      `, [team.id, user.id, createdAt]);

      const session = await this.createSessionWith(client, {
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
    });
  }

  async teamState(input: { teamID: string; token: string; now: Date; storage: StorageDefaults }): Promise<TeamState> {
    await this.purgeExpiredFileSpaces(input.now, input.storage);
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const team = await this.teamByID(input.teamID);
    if (!team) {
      throw new Error("team not found");
    }
    const user = await this.userByID(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    const workspaces = (await this.database.query<WorkspaceRow>(`
      SELECT id, team_id, name, created_at
      FROM supadrive_workspaces
      WHERE team_id = $1
      ORDER BY created_at ASC
    `, [input.teamID])).rows.map(workspaceFromRow);
    const storage = await this.storageForTeam(team.id, input.storage);
    const role = await this.teamRole(input.teamID, session.userID);
    const fileSpaceRows = role === "owner"
      ? (await this.database.query<FileSpaceRow>(`
          SELECT ${fileSpaceColumns}
          FROM supadrive_file_spaces
          WHERE team_id = $1
          ORDER BY created_at ASC
        `, [input.teamID])).rows
      : (await this.database.query<FileSpaceRow>(`
          SELECT ${fileSpaceColumns}
          FROM supadrive_file_spaces
          WHERE team_id = $1 AND id IN (
            SELECT file_space_id FROM supadrive_file_space_grants WHERE user_id = $2
            UNION
            SELECT file_space_id FROM supadrive_folder_grants WHERE user_id = $2
          )
          ORDER BY created_at ASC
        `, [input.teamID, session.userID])).rows;
    const fileSpaces = fileSpaceRows.map(fileSpaceFromRow).map((fileSpace) => {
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
  }): Promise<CreateFileSpaceResponse> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const user = await this.userByID(session.userID);
    const team = await this.teamByID(input.teamID);
    const workspace = await this.workspaceByID(input.workspaceID);
    if (!user || !team || !workspace || workspace.teamID !== team.id) {
      throw new Error("workspace not found");
    }

    const existing = (await this.database.query<FileSpaceRow>(`
      SELECT ${fileSpaceColumns}
      FROM supadrive_file_spaces
      WHERE workspace_id = $1 AND lower(trim(name)) = lower(trim($2))
      ORDER BY created_at ASC, id ASC
      LIMIT 1
    `, [workspace.id, input.name])).rows[0];

    const encryptionMode = input.encryptionMode ?? "none";
    const fileSpace = existing
      ? fileSpaceFromRow(existing)
      : fileSpaceFromRow((await this.database.query<FileSpaceRow>(`
        INSERT INTO supadrive_file_spaces (
          id, team_id, workspace_id, name, created_by, created_at, case_sensitive,
          encryption_mode, kms_key_arn, wrapped_dek, dek_version
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)
        RETURNING ${fileSpaceColumns}
      `, [
        prefixedID("filespace"), team.id, workspace.id, input.name, user.id, new Date().toISOString(),
        input.caseSensitive ?? false, encryptionMode, input.kmsKeyArn ?? null,
        encryptionMode === "managed_kms" ? (input.wrappedDek ?? null) : null,
      ])).rows[0]);

    await this.database.query(`
      INSERT INTO supadrive_file_space_revisions (file_space_id, revision)
      VALUES ($1, 0)
      ON CONFLICT (file_space_id) DO NOTHING
    `, [fileSpace.id]);

    await ensureMainBranch(this.database, fileSpace.id, fileSpace.createdBy, fileSpace.createdAt);

    if (!existing && encryptionMode === "managed_kms" && input.wrappedDek) {
      await this.database.query(`
        INSERT INTO supadrive_file_space_keys (file_space_id, dek_version, wrapped_dek, kms_key_arn, created_at)
        VALUES ($1, 1, $2, $3, $4)
        ON CONFLICT DO NOTHING
      `, [fileSpace.id, input.wrappedDek, fileSpace.kmsKeyArn ?? null, fileSpace.createdAt]);
    }

    if (!existing) {
      await this.database.query(`
        INSERT INTO supadrive_file_space_grants (file_space_id, team_id, user_id, access, created_at)
        SELECT $1, $2, user_id, 'write', $3::timestamptz
        FROM supadrive_team_memberships
        WHERE team_id = $2
        ON CONFLICT DO NOTHING
      `, [fileSpace.id, team.id, fileSpace.createdAt]);
    }

    return {
      fileSpace,
      appConfig: buildAppConfig({
        user,
        team,
        workspace,
        fileSpace,
        deviceID: input.deviceID,
        storage: await this.storageForTeam(team.id, input.storage),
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
    const scheduled = await this.database.query<{ id: string }>(`
      UPDATE supadrive_file_spaces SET purge_at = $4
      WHERE id = $1 AND team_id = $2 AND workspace_id = $3
      RETURNING id
    `, [input.fileSpaceID, input.teamID, input.workspaceID, input.now.toISOString()]);
    if (!scheduled.rows[0]) {
      throw new Error("filespace not found");
    }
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
    const purgeAt = new Date(input.now.getTime() + fileSpaceDeletionDelayDays * 24 * 60 * 60 * 1000).toISOString();
    const updated = await this.database.query<{ id: string }>(`
      UPDATE supadrive_file_spaces
      SET purge_at = $1
      WHERE id = $2 AND team_id = $3 AND workspace_id = $4
      RETURNING id
    `, [purgeAt, input.fileSpaceID, input.teamID, input.workspaceID]);
    if (!updated.rows[0]) {
      throw new Error("filespace not found");
    }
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
    const updated = await this.database.query<{ id: string }>(`
      UPDATE supadrive_file_spaces
      SET purge_at = NULL
      WHERE id = $1 AND team_id = $2 AND workspace_id = $3 AND purge_at IS NOT NULL
      RETURNING id
    `, [input.fileSpaceID, input.teamID, input.workspaceID]);
    if (!updated.rows[0]) {
      throw new Error("filespace not found");
    }
  }

  async teamDirectory(input: { teamID: string; token: string; now: Date }): Promise<TeamDirectory> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const role = await this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    const team = await this.teamByID(input.teamID);
    const currentUser = await this.userByID(session.userID);
    if (!team || !currentUser) {
      throw new Error("team not found");
    }
    const fileSpaces = (await this.database.query<FileSpaceRow>(`
      SELECT ${fileSpaceColumns}
      FROM supadrive_file_spaces WHERE team_id = $1 ORDER BY created_at ASC
    `, [team.id])).rows.map(fileSpaceFromRow);
    const memberships = (await this.database.query<{
      user_id: string; email: string; name: string | null; role: TeamRole; created_at: Date | string;
    }>(`
      SELECT m.user_id, u.email, u.name, m.role, m.created_at
      FROM supadrive_team_memberships m
      JOIN supadrive_users u ON u.id = m.user_id
      WHERE m.team_id = $1
      ORDER BY m.created_at ASC
    `, [team.id])).rows;
    const grants = (await this.database.query<{ file_space_id: string; user_id: string; access: "read" | "write" }>(`
      SELECT file_space_id, user_id, access FROM supadrive_file_space_grants WHERE team_id = $1
    `, [team.id])).rows;
    const members = memberships.map((membership) => ({
      userID: membership.user_id,
      email: membership.email,
      name: membership.name ?? undefined,
      role: membership.role,
      createdAt: iso(membership.created_at),
      access: fileSpaces.map((fileSpace) => ({
        fileSpaceID: fileSpace.id,
        fileSpaceName: fileSpace.name,
        access: memberFileSpaceAccess(
          membership.role,
          grants.find((grant) => grant.file_space_id === fileSpace.id && grant.user_id === membership.user_id)
            ? {
              fileSpaceID: fileSpace.id,
              teamID: team.id,
              userID: membership.user_id,
              access: grants.find((grant) => grant.file_space_id === fileSpace.id && grant.user_id === membership.user_id)!.access,
              createdAt: team.createdAt,
            }
            : undefined,
        ),
      })),
    }));
    const inviteRows = (await this.database.query<InviteRow>(`
      SELECT id, team_id, email, role, default_access, invited_by_user_id, expires_at, accepted_at, created_at
      FROM supadrive_team_invites
      WHERE team_id = $1 AND accepted_at IS NULL
      ORDER BY created_at ASC
    `, [team.id])).rows;
    const usedBytes = Number((await this.database.query<{ bytes: number | string }>(`
      SELECT coalesce(sum(i.size_bytes), 0) AS bytes
      FROM supadrive_file_space_items i
      JOIN supadrive_file_spaces f ON f.id = i.file_space_id
      WHERE f.team_id = $1 AND i.kind = 'file'
    `, [team.id])).rows[0]?.bytes ?? 0);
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
      invites: inviteRows.map((row) => this.inviteFromRow(row, team.name, input.now)),
    };
  }

  async createInvite(input: {
    teamID: string;
    email: string;
    defaultAccess: GrantedFileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<TeamInvite> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    return await this.database.transaction(async (client) => {
      const teamRow = (await client.query<TeamRow>(`
        SELECT id, name, plan, quota_bytes, created_at
        FROM supadrive_teams WHERE id = $1 FOR UPDATE
      `, [input.teamID])).rows[0];
      if (!teamRow) {
        throw new Error("team not found");
      }
      const team = teamFromRow(teamRow);
      const role = (await client.query<{ role: TeamRole }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
      `, [team.id, session.userID])).rows[0]?.role;
      if (!role) {
        throw new Error("team not found");
      }
      if (!canManageTeam(role)) {
        throw new Error("forbidden");
      }
      const inviter = await this.userByIDWith(client, session.userID);
      if (!inviter) {
        throw new Error("team not found");
      }
      if (inviter.email === input.email) {
        throw new Error("cannot invite yourself");
      }
      const existingUser = await this.userByEmailWith(client, input.email);
      if (existingUser) {
        const membership = (await client.query<{ exists: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
          ) AS exists
        `, [team.id, existingUser.id])).rows[0]?.exists;
        if (membership) {
          throw new Error("already a member");
        }
      }
      await client.query(`
        DELETE FROM supadrive_team_invites
        WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL AND expires_at <= $3
      `, [team.id, input.email, input.now.toISOString()]);
      const pending = (await client.query<{ id: string }>(`
        SELECT id FROM supadrive_team_invites
        WHERE team_id = $1 AND email = $2 AND accepted_at IS NULL
      `, [team.id, input.email])).rows[0];
      if (pending) {
        throw new Error("invite already pending");
      }
      await this.requireAvailableSeat(team, input.now, "invite", client);
      const row = (await client.query<InviteRow>(`
        INSERT INTO supadrive_team_invites (
          id, team_id, email, role, default_access, invited_by_user_id, expires_at, created_at
        ) VALUES ($1, $2, $3, 'member', $4, $5, $6, $7)
        RETURNING id, team_id, email, role, default_access, invited_by_user_id, expires_at, accepted_at, created_at
      `, [
        prefixedID("invite"), team.id, input.email, defaultGrantAccess(input.defaultAccess),
        inviter.id, inviteExpiry(input.now), input.now.toISOString(),
      ])).rows[0];
      return this.inviteFromRow(row, team.name, input.now);
    });
  }

  async revokeInvite(input: { teamID: string; inviteID: string; token: string; now: Date }): Promise<void> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const role = await this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const result = await this.database.query(`
      DELETE FROM supadrive_team_invites WHERE id = $1 AND team_id = $2
    `, [input.inviteID, input.teamID]);
    if (result.rowCount !== 1) {
      throw new Error("invite not found");
    }
  }

  async acceptInvite(input: {
    inviteID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const user = await this.userByID(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    return await this.database.transaction(async (client) => {
      const teamID = (await client.query<{ team_id: string }>(`
        SELECT team_id FROM supadrive_team_invites WHERE id = $1
      `, [input.inviteID])).rows[0]?.team_id;
      if (!teamID) throw new Error("invite not found");
      const teamRow = (await client.query<TeamRow>(`
        SELECT id, name, plan, quota_bytes, created_at FROM supadrive_teams WHERE id = $1 FOR UPDATE
      `, [teamID])).rows[0];
      if (!teamRow) throw new Error("team not found");
      const invite = (await client.query<InviteRow>(`
        SELECT id, team_id, email, role, default_access, invited_by_user_id, expires_at, accepted_at, created_at
        FROM supadrive_team_invites WHERE id = $1 FOR UPDATE
      `, [input.inviteID])).rows[0];
      if (!invite || inviteStatus({ acceptedAt: invite.accepted_at ? iso(invite.accepted_at) : undefined, expiresAt: iso(invite.expires_at) }, input.now) !== "pending") {
        throw new Error("invite not found");
      }
      if (invite.email !== user.email) {
        throw new Error("forbidden");
      }
      const team = teamFromRow(teamRow);
      const workspace = await this.firstWorkspaceForTeamWith(client, team.id);
      if (!workspace) {
        throw new Error("team not found");
      }
      const already = (await client.query<{ exists: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2) AS exists
      `, [team.id, user.id])).rows[0]?.exists;
      if (already) {
        throw new Error("already a member");
      }
      const memberCount = Number((await client.query<{ count: number | string }>(`
        SELECT count(*) AS count FROM supadrive_team_memberships WHERE team_id = $1
      `, [team.id])).rows[0]?.count ?? 0);
      if (memberCount >= planLimits(team.plan).maxMembers) {
        throw new Error("seat limit reached");
      }
      await client.query(`
        UPDATE supadrive_team_invites SET accepted_at = $2 WHERE id = $1
      `, [invite.id, input.now.toISOString()]);
      await client.query(`
        INSERT INTO supadrive_team_memberships (team_id, user_id, role, created_at)
        VALUES ($1, $2, $3, $4)
      `, [team.id, user.id, "member", input.now.toISOString()]);
      const nextQuota = quotaAfterMemberJoin(team.plan, team.quotaBytes, memberCount + 1);
      await client.query(`UPDATE supadrive_teams SET quota_bytes = $2 WHERE id = $1`, [team.id, nextQuota]);
      team.quotaBytes = nextQuota;
      await client.query(`
        INSERT INTO supadrive_file_space_grants (file_space_id, team_id, user_id, access, created_at)
        SELECT id, team_id, $2, $3, $4::timestamptz FROM supadrive_file_spaces WHERE team_id = $1
        ON CONFLICT DO NOTHING
      `, [team.id, user.id, invite.default_access, input.now.toISOString()]);
      const storage = await this.storageForTeam(team.id, input.storage);
      return {
        team,
        workspace,
        appConfig: buildAppConfig({ user, team, workspace, deviceID: session.deviceID, storage }),
        sessionToken: session.token,
        sessionExpiresAt: session.expiresAt,
      };
    });
  }

  async pendingInvites(input: { token: string; now: Date }): Promise<TeamInvite[]> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const user = await this.userByID(session.userID);
    if (!user) {
      throw new Error("session expired");
    }
    const rows = (await this.database.query<InviteRow & { team_name: string }>(`
      SELECT i.id, i.team_id, i.email, i.role, i.default_access, i.invited_by_user_id,
             i.expires_at, i.accepted_at, i.created_at, t.name AS team_name
      FROM supadrive_team_invites i
      JOIN supadrive_teams t ON t.id = i.team_id
      WHERE i.email = $1 AND i.accepted_at IS NULL AND i.expires_at > $2
      ORDER BY i.created_at ASC
    `, [user.email, input.now.toISOString()])).rows;
    return rows.map((row) => this.inviteFromRow(row, row.team_name, input.now));
  }

  async removeMember(input: { teamID: string; userID: string; token: string; now: Date }): Promise<void> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    await this.database.transaction(async (client) => {
      const team = (await client.query<{ id: string }>(`
        SELECT id FROM supadrive_teams WHERE id = $1 FOR UPDATE
      `, [input.teamID])).rows[0];
      if (!team) {
        throw new Error("team not found");
      }
      const actorRole = (await client.query<{ role: TeamRole }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, session.userID])).rows[0]?.role;
      if (!actorRole) {
        throw new Error("team not found");
      }
      const removingSelf = session.userID === input.userID;
      if (!removingSelf && !canManageTeam(actorRole)) {
        throw new Error("forbidden");
      }
      const targetRole = (await client.query<{ role: TeamRole }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, input.userID])).rows[0]?.role;
      if (!targetRole) {
        throw new Error("member not found");
      }
      if (targetRole === "owner") {
        throw new Error("transfer ownership before removing the owner");
      }
      await client.query(`DELETE FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2`, [input.teamID, input.userID]);
      await client.query(`DELETE FROM supadrive_file_space_grants WHERE team_id = $1 AND user_id = $2`, [input.teamID, input.userID]);
      await client.query(`
        DELETE FROM supadrive_folder_grants
        WHERE user_id = $2 AND file_space_id IN (SELECT id FROM supadrive_file_spaces WHERE team_id = $1)
      `, [input.teamID, input.userID]);
    });
  }

  async updateMemberRole(input: {
    teamID: string;
    userID: string;
    role: TeamRole;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    await this.database.transaction(async (client) => {
      const team = (await client.query<{ id: string }>(`
        SELECT id FROM supadrive_teams WHERE id = $1 FOR UPDATE
      `, [input.teamID])).rows[0];
      if (!team) {
        throw new Error("team not found");
      }
      const actorRole = (await client.query<{ role: TeamRole }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, session.userID])).rows[0]?.role;
      if (!actorRole) {
        throw new Error("team not found");
      }
      if (!canManageTeam(actorRole)) {
        throw new Error("forbidden");
      }
      const membership = (await client.query<{ role: TeamRole }>(`
        SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, input.userID])).rows[0];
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
      await client.query(`
        UPDATE supadrive_team_memberships SET role = 'member' WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, session.userID]);
      await client.query(`
        UPDATE supadrive_team_memberships SET role = 'owner' WHERE team_id = $1 AND user_id = $2
      `, [input.teamID, input.userID]);
    });
  }

  async setFileSpaceGrant(input: {
    teamID: string;
    fileSpaceID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    const role = await this.teamRole(input.teamID, session.userID);
    if (!role) {
      throw new Error("team not found");
    }
    if (!canManageTeam(role)) {
      throw new Error("forbidden");
    }
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!fileSpace || fileSpace.teamID !== input.teamID) {
      throw new Error("filespace not found");
    }
    const targetRole = await this.teamRole(input.teamID, input.userID);
    if (!targetRole) {
      throw new Error("member not found");
    }
    if (targetRole === "owner") {
      throw new Error("cannot change owner access");
    }
    if (input.access === "none") {
      await this.database.query(`
        DELETE FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
      `, [input.fileSpaceID, input.userID]);
      return;
    }
    await this.database.query(`
      INSERT INTO supadrive_file_space_grants (file_space_id, team_id, user_id, access, created_at)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (file_space_id, user_id) DO UPDATE SET access = EXCLUDED.access
    `, [input.fileSpaceID, input.teamID, input.userID, input.access, input.now.toISOString()]);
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
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const workspace = await this.workspaceByID(input.workspaceID);
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!await this.canAccessFileSpace(session.userID, fileSpace.id, "write")) {
      throw new Error("forbidden");
    }
    const { secret, keyPrefix, keyHash } = generateAccessKeySecret();
    const row = (await this.database.query<AccessKeyRow>(`
      INSERT INTO supadrive_access_keys (
        id, team_id, workspace_id, file_space_id, branch_id, name, key_prefix, key_hash,
        access, created_by, created_at, expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING ${accessKeyColumns}
    `, [
      prefixedID("key"),
      input.teamID,
      input.workspaceID,
      input.fileSpaceID,
      input.branchID ?? null,
      input.name,
      keyPrefix,
      keyHash,
      input.access,
      session.userID,
      input.now.toISOString(),
      input.expiresAt,
    ])).rows[0];
    return { ...accessKeyFromRow(row), secret };
  }

  async listAccessKeys(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  }): Promise<AccessKeySummary[]> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const workspace = await this.workspaceByID(input.workspaceID);
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!await this.canAccessFileSpace(session.userID, fileSpace.id, "read")) {
      throw new Error("filespace not found");
    }
    const rows = (await this.database.query<AccessKeyRow>(`
      SELECT ${accessKeyColumns}
      FROM supadrive_access_keys
      WHERE team_id = $1 AND workspace_id = $2 AND file_space_id = $3
      ORDER BY created_at DESC, id ASC
    `, [input.teamID, input.workspaceID, input.fileSpaceID])).rows;
    return rows.map(accessKeyFromRow);
  }

  async revokeAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    keyID: string;
    token: string;
    now: Date;
  }): Promise<void> {
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const workspace = await this.workspaceByID(input.workspaceID);
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!workspace || !fileSpace || workspace.teamID !== input.teamID || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    if (!await this.canAccessFileSpace(session.userID, fileSpace.id, "write")) {
      throw new Error("forbidden");
    }
    const result = await this.database.query(`
      UPDATE supadrive_access_keys
      SET revoked_at = COALESCE(revoked_at, $5)
      WHERE id = $1 AND team_id = $2 AND workspace_id = $3 AND file_space_id = $4
      RETURNING id
    `, [input.keyID, input.teamID, input.workspaceID, input.fileSpaceID, input.now.toISOString()]);
    if (result.rowCount !== 1) {
      throw new Error("access key not found");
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
    await this.storageGrantContext({ ...input, minAccess: "read" });
    const row = (await this.database.query<{
      id: string;
      encryption_mode: EncryptionMode;
      kms_key_arn: string | null;
      wrapped_dek: string | null;
      dek_version: number | string;
    }>(`
      SELECT id, encryption_mode, kms_key_arn, wrapped_dek, dek_version
      FROM supadrive_file_spaces
      WHERE id = $1 AND team_id = $2 AND workspace_id = $3
    `, [input.fileSpaceID, input.teamID, input.workspaceID])).rows[0];
    if (!row) {
      throw new Error("filespace not found");
    }
    return {
      fileSpaceID: row.id,
      encryptionMode: row.encryption_mode,
      kmsKeyArn: row.kms_key_arn,
      wrappedDek: row.wrapped_dek,
      dekVersion: Number(row.dek_version),
    };
  }

  async fileSpaceEncryptionKeyVersion(input: FileSpaceAuthScope & { dekVersion?: number }): Promise<FileSpaceEncryptionRecord> {
    const current = await this.fileSpaceEncryption(input);
    if (input.dekVersion === undefined || input.dekVersion === current.dekVersion) return current;
    const row = (await this.database.query<{ wrapped_dek: string; kms_key_arn: string | null; dek_version: number | string }>(`
      SELECT wrapped_dek, kms_key_arn, dek_version
      FROM supadrive_file_space_keys
      WHERE file_space_id = $1 AND dek_version = $2
    `, [current.fileSpaceID, input.dekVersion])).rows[0];
    if (!row) throw new Error("encryption key version not found");
    return { ...current, kmsKeyArn: row.kms_key_arn, wrappedDek: row.wrapped_dek, dekVersion: Number(row.dek_version) };
  }

  async rotateFileSpaceEncryptionKey(input: FileSpaceAuthScope & {
    wrappedDek: string;
    kmsKeyArn?: string | null;
  }): Promise<RotatedFileSpaceEncryptionKey> {
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return await this.database.transaction(async (client) => {
      const row = (await client.query<{ encryption_mode: EncryptionMode; kms_key_arn: string | null; dek_version: number | string }>(`
        SELECT encryption_mode, kms_key_arn, dek_version
        FROM supadrive_file_spaces
        WHERE id = $1 AND team_id = $2 AND workspace_id = $3
        FOR UPDATE
      `, [input.fileSpaceID, input.teamID, input.workspaceID])).rows[0];
      if (!row) throw new Error("filespace not found");
      if (row.encryption_mode !== "managed_kms") {
        throw new Error("encryption key rotation requires a managed_kms filespace");
      }
      const dekVersion = Number(row.dek_version) + 1;
      const kmsKeyArn = input.kmsKeyArn === undefined ? row.kms_key_arn : input.kmsKeyArn;
      await client.query(`
        INSERT INTO supadrive_file_space_keys (file_space_id, dek_version, wrapped_dek, kms_key_arn, created_at)
        VALUES ($1, $2, $3, $4, $5)
      `, [input.fileSpaceID, dekVersion, input.wrappedDek, kmsKeyArn, input.now.toISOString()]);
      await client.query(`
        UPDATE supadrive_file_spaces SET dek_version = $2, wrapped_dek = $3, kms_key_arn = $4 WHERE id = $1
      `, [input.fileSpaceID, dekVersion, input.wrappedDek, kmsKeyArn]);
      return { fileSpaceID: input.fileSpaceID, encryptionMode: "managed_kms" as const, kmsKeyArn, dekVersion };
    });
  }

  async acquireFileLock(input: FileLockScope & {
    ownerID: string;
    lockType: FileLockType;
    rangeStart: number;
    rangeEnd: number;
    ttlSeconds: number;
  }): Promise<AcquireFileLockResult> {
    await this.storageGrantContext(input);
    return await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
        advisoryLockKey(`${input.fileSpaceID}:${input.branchID}`),
        advisoryLockKey(input.itemID),
      ]);
      const conflict = findLockConflict(await activeFileLocks(client, input), input);
      if (conflict) return { status: "conflict" as const, conflict };
      const expiresAt = new Date(input.now.getTime() + input.ttlSeconds * 1_000).toISOString();
      const row = (await client.query<FileLockRow>(`
        INSERT INTO supadrive_file_locks
          (file_space_id, branch_id, item_id, owner_id, lock_type, range_start, range_end, expires_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (file_space_id, branch_id, item_id, owner_id) DO UPDATE SET
          lock_type = EXCLUDED.lock_type,
          range_start = EXCLUDED.range_start,
          range_end = EXCLUDED.range_end,
          expires_at = EXCLUDED.expires_at,
          updated_at = EXCLUDED.updated_at
        RETURNING ${fileLockColumns}
      `, [
        input.fileSpaceID, input.branchID, input.itemID, input.ownerID, input.lockType,
        input.rangeStart, input.rangeEnd, expiresAt, input.now.toISOString(),
      ])).rows[0]!;
      return { status: "acquired" as const, lock: fileLockFromRow(row) };
    });
  }

  async releaseFileLock(input: FileLockScope & { ownerID: string }): Promise<{ released: boolean }> {
    await this.storageGrantContext(input);
    const result = await this.database.query(`
      DELETE FROM supadrive_file_locks
      WHERE file_space_id = $1 AND branch_id = $2 AND item_id = $3 AND owner_id = $4 AND expires_at > $5
    `, [input.fileSpaceID, input.branchID, input.itemID, input.ownerID, input.now.toISOString()]);
    return { released: (result.rowCount ?? 0) > 0 };
  }

  async listFileLocks(input: FileLockScope): Promise<FileLockRecord[]> {
    await this.storageGrantContext(input);
    return await activeFileLocks(this.database, input);
  }

  private async requireTeamOwnerSession(teamID: string, token: string, now: Date): Promise<void> {
    if (isAccessKeyToken(token)) {
      throw new Error("forbidden: access keys cannot manage storage configuration");
    }
    const session = await this.requireSession({ token, now });
    const role = await this.teamRole(teamID, session.userID);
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
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    return await this.storageRecordForTeam(input.teamID, input.storage);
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
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const updatedAt = input.now.toISOString();
    await this.database.query(`
      INSERT INTO supadrive_storage_locations (
        team_id, bucket, region, endpoint_url, prefix,
        access_key_id_enc, secret_access_key_enc, iam_role_arn, kms_key_arn, is_custom, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10)
      ON CONFLICT (team_id) DO UPDATE SET
        bucket = EXCLUDED.bucket,
        region = EXCLUDED.region,
        endpoint_url = EXCLUDED.endpoint_url,
        prefix = EXCLUDED.prefix,
        access_key_id_enc = EXCLUDED.access_key_id_enc,
        secret_access_key_enc = EXCLUDED.secret_access_key_enc,
        iam_role_arn = EXCLUDED.iam_role_arn,
        kms_key_arn = EXCLUDED.kms_key_arn,
        is_custom = true,
        updated_at = EXCLUDED.updated_at
    `, [
      input.teamID,
      input.bucket,
      input.region,
      input.endpointURL ?? null,
      input.prefix,
      input.accessKeyIDEnc ?? null,
      input.secretAccessKeyEnc ?? null,
      input.iamRoleArn ?? null,
      input.kmsKeyArn ?? null,
      updatedAt,
    ]);
    return {
      teamID: input.teamID,
      bucket: input.bucket,
      region: input.region,
      ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
      prefix: input.prefix,
      isCustom: true,
      ...(input.accessKeyIDEnc ? { accessKeyIDEnc: input.accessKeyIDEnc } : {}),
      ...(input.secretAccessKeyEnc ? { secretAccessKeyEnc: input.secretAccessKeyEnc } : {}),
      ...(input.iamRoleArn ? { iamRoleArn: input.iamRoleArn } : {}),
      ...(input.kmsKeyArn ? { kmsKeyArn: input.kmsKeyArn } : {}),
      updatedAt,
    };
  }

  async deleteTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord> {
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    const updatedAt = input.now.toISOString();
    await this.database.query(`
      INSERT INTO supadrive_storage_locations (
        team_id, bucket, region, endpoint_url, prefix,
        access_key_id_enc, secret_access_key_enc, iam_role_arn, kms_key_arn, is_custom, updated_at
      ) VALUES ($1, $2, $3, $4, $5, NULL, NULL, NULL, NULL, false, $6)
      ON CONFLICT (team_id) DO UPDATE SET
        bucket = EXCLUDED.bucket,
        region = EXCLUDED.region,
        endpoint_url = EXCLUDED.endpoint_url,
        prefix = EXCLUDED.prefix,
        access_key_id_enc = NULL,
        secret_access_key_enc = NULL,
        iam_role_arn = NULL,
        kms_key_arn = NULL,
        is_custom = false,
        updated_at = EXCLUDED.updated_at
    `, [
      input.teamID,
      input.storage.bucket,
      input.storage.region,
      input.storage.endpointURL ?? null,
      input.storage.prefix,
      updatedAt,
    ]);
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

function advisoryLockKey(value: string): number {
  return createHash("sha256").update(value, "utf8").digest().readInt32BE(0);
}
