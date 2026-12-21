import type { AccessKeySummary, CreatedAccessKey } from "../contracts/access-keys.js";
import type { E2eeDeviceRecord, E2eeDeviceStatus, E2eeOwnerState } from "../contracts/e2ee.js";
import type {
  CreateFileSpaceResponse,
  CreateTeamResponse,
  EncryptionMode,
  FileSpace,
  FileSpaceAccess,
  GrantedFileSpaceAccess,
  LoginResponse,
  StorageClass,
  TeamDirectory,
  TeamInvite,
  TeamRole,
  TeamState,
  User,
  Workspace,
} from "../contracts/account.js";
import { fileSpaceDeletionDelayDays, fileSpaceDeletionPhrase } from "../contracts/account.js";
import type { AcquireFileLockResult, FileLockRecord, FileLockType } from "../contracts/files-api.js";
import type { Queryable } from "../db/postgres.js";
import { isAccessKeyToken } from "../services/access-key.js";
import {
  buildAppConfig,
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
  fileSpaceColumns,
  fileSpaceFromRow,
  iso,
  teamFromRow,
  userFromRow,
  workspaceFromRow,
  type FileSpaceRow,
  type TeamRow,
  type UserRow,
  type WorkspaceRow,
} from "./postgres-account-rows.js";
import * as accessKeyStore from "./postgres-access-key-store.js";
import * as e2eeStore from "./postgres-e2ee-store.js";
import { activeFileLocks, ensureMainBranch } from "./postgres-item-storage.js";
import * as securityStore from "./postgres-account-security-store.js";
import * as teamStore from "./postgres-team-store.js";
import { PostgresFileSpaceItems } from "./postgres-file-space-items.js";
import { prefixedID } from "./store-helpers.js";
import { canManageTeam } from "./workspace-membership.js";

export class PostgresAccountStore extends PostgresFileSpaceItems implements AccountStore {
  private teamHost(): teamStore.TeamStoreHost {
    return {
      database: this.database,
      requireSession: (input) => this.requireSession(input),
      teamRole: (teamID, userID) => this.teamRole(teamID, userID),
      teamByID: (teamID) => this.teamByID(teamID),
      userByID: (userID) => this.userByID(userID),
      userByIDWith: (client, userID) => this.userByIDWith(client, userID),
      userByEmailWith: (client, email) => this.userByEmailWith(client, email),
      fileSpaceByID: (fileSpaceID) => this.fileSpaceByID(fileSpaceID),
      firstWorkspaceForTeamWith: (client, teamID) => this.firstWorkspaceForTeamWith(client, teamID),
      storageForTeam: (teamID, fallback) => this.storageForTeam(teamID, fallback),
      requireAvailableSeat: (team, now, mode, client) => this.requireAvailableSeat(team, now, mode, client),
      inviteFromRow: (row, teamName, now) => this.inviteFromRow(row, teamName, now),
    };
  }

  private accessKeyHost(): accessKeyStore.AccessKeyStoreHost {
    return {
      database: this.database,
      requireSession: (input) => this.requireSession(input),
      isTeamMember: (teamID, userID) => this.isTeamMember(teamID, userID),
      workspaceByID: (workspaceID) => this.workspaceByID(workspaceID),
      fileSpaceByID: (fileSpaceID) => this.fileSpaceByID(fileSpaceID),
      canAccessFileSpace: (userID, fileSpaceID, minAccess) => this.canAccessFileSpace(userID, fileSpaceID, minAccess),
    };
  }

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
      userID = (await this.requireSession({ token: input.token, now: input.now })).userID;
    }
    if (!await this.isTeamMember(input.teamID, userID)) {
      throw new Error("team not found");
    }
    const user = await this.userByID(userID);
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
          encryption_mode, kms_key_arn, wrapped_dek, dek_version, storage_class, region
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $12)
        RETURNING ${fileSpaceColumns}
      `, [
        prefixedID("filespace"), team.id, workspace.id, input.name, user.id, new Date().toISOString(),
        input.caseSensitive ?? false, encryptionMode, input.kmsKeyArn ?? null,
        encryptionMode === "managed_kms" ? (input.wrappedDek ?? null) : null,
        input.storageClass ?? "multi-zone", input.region ?? null,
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
    return teamStore.teamDirectory(this.teamHost(), input);
  }

  async createInvite(input: {
    teamID: string;
    email: string;
    defaultAccess: GrantedFileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<TeamInvite> {
    return teamStore.createInvite(this.teamHost(), input);
  }

  async revokeInvite(input: { teamID: string; inviteID: string; token: string; now: Date }): Promise<void> {
    return teamStore.revokeInvite(this.teamHost(), input);
  }

  async acceptInvite(input: {
    inviteID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse> {
    return teamStore.acceptInvite(this.teamHost(), input);
  }

  async pendingInvites(input: { token: string; now: Date }): Promise<TeamInvite[]> {
    return teamStore.pendingInvites(this.teamHost(), input);
  }

  async removeMember(input: { teamID: string; userID: string; token: string; now: Date }): Promise<void> {
    return teamStore.removeMember(this.teamHost(), input);
  }

  async updateMemberRole(input: {
    teamID: string;
    userID: string;
    role: TeamRole;
    token: string;
    now: Date;
  }): Promise<void> {
    return teamStore.updateMemberRole(this.teamHost(), input);
  }

  async setFileSpaceGrant(input: {
    teamID: string;
    fileSpaceID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void> {
    return teamStore.setFileSpaceGrant(this.teamHost(), input);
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
    return accessKeyStore.createAccessKey(this.accessKeyHost(), input);
  }

  async listAccessKeys(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  }): Promise<AccessKeySummary[]> {
    return accessKeyStore.listAccessKeys(this.accessKeyHost(), input);
  }

  async insertAccessKey(input: NewAccessKeyRecord): Promise<CreatedAccessKey> {
    return accessKeyStore.insertAccessKey(this.database, input);
  }

  async accessKeyByID(keyID: string): Promise<AccessKeySummary | null> {
    return accessKeyStore.accessKeyByID(this.database, keyID);
  }

  async listAccessKeyRecords(filter: { teamID?: string; workspaceID?: string; createdBy?: string }): Promise<AccessKeySummary[]> {
    return accessKeyStore.listAccessKeyRecords(this.database, filter);
  }

  async revokeAccessKeyIDs(input: { keyIDs: string[]; now: Date }): Promise<void> {
    return accessKeyStore.revokeAccessKeyIDs(this.database, input);
  }

  async revokeAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    keyID: string;
    token: string;
    now: Date;
  }): Promise<void> {
    return accessKeyStore.revokeAccessKey(this.accessKeyHost(), input);
  }

  async sessionUserID(input: { token: string; now: Date }): Promise<string> {
    if (isAccessKeyToken(input.token)) throw new Error("forbidden");
    return (await this.requireSession(input)).userID;
  }

  async memberRole(input: { teamID: string; userID: string }): Promise<TeamRole | null> {
    return await this.teamRole(input.teamID, input.userID);
  }

  async workspaceByIDRecord(workspaceID: string): Promise<Workspace | null> {
    return await this.workspaceByID(workspaceID);
  }

  async workspaceFileSpaces(workspaceID: string): Promise<FileSpace[]> {
    const rows = (await this.database.query<FileSpaceRow>(`
      SELECT ${fileSpaceColumns}
      FROM supadrive_file_spaces
      WHERE workspace_id = $1
      ORDER BY created_at ASC, id ASC
    `, [workspaceID])).rows;
    return rows.map(fileSpaceFromRow).filter((fileSpace) => !fileSpace.purgeAt);
  }

  async e2eeOwnerState(fileSpaceID: string): Promise<E2eeOwnerState> {
    return e2eeStore.e2eeOwnerState(this.database, fileSpaceID);
  }

  async setE2eeOwner(input: { fileSpaceID: string; ownerFingerprint: string; signingPublicKey: string }): Promise<E2eeOwnerState> {
    return e2eeStore.setE2eeOwner(this.database, input);
  }

  async rotateE2eeSigning(input: {
    fileSpaceID: string;
    signingPublicKey: string;
    rewrappedGrants: Array<{ deviceFingerprint: string; wrappedDriveKey: string }>;
    now: Date;
  }): Promise<E2eeOwnerState> {
    return e2eeStore.rotateE2eeSigning(this.database, input);
  }

  async upsertE2eeDeviceRequest(input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    publicKeyBase64: string;
    access: GrantedFileSpaceAccess;
    requestedBy: string;
    now: Date;
  }): Promise<E2eeDeviceRecord> {
    return e2eeStore.upsertE2eeDeviceRequest(this.database, input);
  }

  async e2eeDevices(input: { fileSpaceID: string; status?: E2eeDeviceStatus }): Promise<E2eeDeviceRecord[]> {
    return e2eeStore.e2eeDevices(this.database, input);
  }

  async e2eeDevice(input: { fileSpaceID: string; deviceFingerprint: string }): Promise<E2eeDeviceRecord | null> {
    return e2eeStore.e2eeDevice(this.database, input);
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
    return e2eeStore.updateE2eeDevice(this.database, input);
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
    return securityStore.fileSpaceEncryption(this.database, input);
  }

  async fileSpaceEncryptionKeyVersion(input: FileSpaceAuthScope & { dekVersion?: number }): Promise<FileSpaceEncryptionRecord> {
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return securityStore.fileSpaceEncryptionKeyVersion(this.database, input);
  }

  async rotateFileSpaceEncryptionKey(input: FileSpaceAuthScope & {
    wrappedDek: string;
    kmsKeyArn?: string | null;
  }): Promise<RotatedFileSpaceEncryptionKey> {
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    await this.storageGrantContext({ ...input, minAccess: "read" });
    return securityStore.rotateFileSpaceEncryptionKey(this.database, input);
  }

  async acquireFileLock(input: FileLockScope & {
    ownerID: string;
    lockType: FileLockType;
    rangeStart: number;
    rangeEnd: number;
    ttlSeconds: number;
  }): Promise<AcquireFileLockResult> {
    await this.storageGrantContext(input);
    return securityStore.acquireFileLock(this.database, input);
  }

  async releaseFileLock(input: FileLockScope & { ownerID: string }): Promise<{ released: boolean }> {
    await this.storageGrantContext(input);
    return securityStore.releaseFileLock(this.database, input);
  }

  async listFileLocks(input: FileLockScope): Promise<FileLockRecord[]> {
    await this.storageGrantContext(input);
    return activeFileLocks(this.database, input);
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
    return securityStore.setTeamStorageConfig(this.database, input);
  }

  async deleteTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord> {
    await this.requireTeamOwnerSession(input.teamID, input.token, input.now);
    return securityStore.deleteTeamStorageConfig(this.database, input);
  }
}
