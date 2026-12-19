import { randomBytes } from "crypto";

import type {
  FileSpace,
  FileSpaceAccess,
  LoginResponse,
  Team,
  TeamInvite,
  TeamRole,
  User,
  Workspace,
} from "../contracts/account.js";
import type { FileSpaceItem } from "../contracts/files.js";
import { pendingUploadObjectKeys, type PendingFileUpload } from "./file-space-store.js";
import type { Database, Queryable } from "../db/postgres.js";
import { hashAccessKeySecret, isAccessKeyToken } from "../services/access-key.js";
import { sessionTokenDigest } from "../services/session.js";
import {
  accessKeyCoversFileSpace,
  buildAppConfig,
  joinPrefix,
  type ResolvedAccessKey,
  type SessionRecord,
  type StorageDefaults,
  type StorageGrantContext,
  type TeamStorageAuth,
  type TeamStorageConfigRecord,
} from "./account-store.js";
import {
  canConnectToFileSpace,
  effectiveItemAccess,
  visibleSnapshotItems,
  type FolderGrantAccess,
} from "./folder-access.js";
import { planLimits } from "./workspace-plan.js";
import { accessSatisfies, inviteStatus } from "./workspace-membership.js";
import {
  fileSpaceColumns,
  fileSpaceFromRow,
  iso,
  recordGarbageObjectKeys,
  sessionFromRow,
  teamFromRow,
  userFromRow,
  workspaceFromRow,
  type AccessKeyRow,
  type FileSpaceRow,
  type InviteRow,
  type SessionRow,
  type StorageLocationRow,
  type TeamRow,
  type UserRow,
  type WorkspaceRow,
} from "./postgres-account-rows.js";
import { DEFAULT_BRANCH_ID } from "./file-space-store.js";

const RECENT_REVISION_TTL_MS = 2_000;
const RECENT_REVISION_MAX_ENTRIES = 10_000;
const ACCESS_KEY_TOUCH_INTERVAL_MS = 60_000;

type JoinedAccessKeyRow = AccessKeyRow & {
  team_name: string;
  team_plan: string;
  team_quota_bytes: number | string;
  team_created_at: Date | string;
  workspace_team_id: string;
  workspace_name: string;
  workspace_created_at: Date | string;
  user_email: string | null;
  user_name: string | null;
  user_created_at: Date | string | null;
  storage_bucket: string | null;
  storage_region: string | null;
  storage_endpoint_url: string | null;
  storage_prefix: string | null;
  storage_access_key_id_enc: string | null;
  storage_secret_access_key_enc: string | null;
  storage_iam_role_arn: string | null;
  storage_kms_key_arn: string | null;
  storage_is_custom: boolean | null;
  storage_updated_at: Date | string | null;
  fs_id: string | null;
  fs_team_id: string | null;
  fs_workspace_id: string | null;
  fs_name: string | null;
  fs_case_sensitive: boolean | null;
  fs_encryption_mode: FileSpaceRow["encryption_mode"] | null;
  fs_kms_key_arn: string | null;
  fs_dek_version: number | string | null;
  fs_storage_class: FileSpaceRow["storage_class"] | null;
  fs_region: string | null;
  fs_created_by: string | null;
  fs_created_at: Date | string | null;
  fs_purge_at: Date | string | null;
};

const joinedAccessKeySelect = `
  SELECT
    k.id, k.team_id, k.workspace_id, k.file_space_id, k.branch_id, k.name, k.key_prefix,
    k.access, k.is_admin, k.parent_key_id, k.owner_type, k.created_by, k.created_at, k.expires_at, k.revoked_at, k.last_used_at,
    t.name AS team_name, t.plan AS team_plan, t.quota_bytes AS team_quota_bytes, t.created_at AS team_created_at,
    w.team_id AS workspace_team_id, w.name AS workspace_name, w.created_at AS workspace_created_at,
    u.email AS user_email, u.name AS user_name, u.created_at AS user_created_at,
    s.bucket AS storage_bucket, s.region AS storage_region, s.endpoint_url AS storage_endpoint_url, s.prefix AS storage_prefix,
    s.access_key_id_enc AS storage_access_key_id_enc, s.secret_access_key_enc AS storage_secret_access_key_enc,
    s.iam_role_arn AS storage_iam_role_arn, s.kms_key_arn AS storage_kms_key_arn,
    s.is_custom AS storage_is_custom, s.updated_at AS storage_updated_at,
    f.id AS fs_id, f.team_id AS fs_team_id, f.workspace_id AS fs_workspace_id, f.name AS fs_name,
    f.case_sensitive AS fs_case_sensitive, f.encryption_mode AS fs_encryption_mode, f.kms_key_arn AS fs_kms_key_arn,
    f.dek_version AS fs_dek_version, f.storage_class AS fs_storage_class, f.region AS fs_region,
    f.created_by AS fs_created_by, f.created_at AS fs_created_at, f.purge_at AS fs_purge_at
  FROM supadrive_access_keys k
  JOIN supadrive_teams t ON t.id = k.team_id
  JOIN supadrive_workspaces w ON w.id = k.workspace_id
  LEFT JOIN supadrive_users u ON u.id = k.created_by
  LEFT JOIN supadrive_storage_locations s ON s.team_id = t.id
`;

function joinedFileSpace(row: JoinedAccessKeyRow): FileSpace | null {
  if (!row.fs_id || !row.fs_team_id || !row.fs_workspace_id || !row.fs_name || !row.fs_created_by || !row.fs_created_at) {
    return null;
  }
  return fileSpaceFromRow({
    id: row.fs_id,
    team_id: row.fs_team_id,
    workspace_id: row.fs_workspace_id,
    name: row.fs_name,
    case_sensitive: Boolean(row.fs_case_sensitive),
    encryption_mode: row.fs_encryption_mode ?? "none",
    kms_key_arn: row.fs_kms_key_arn,
    dek_version: row.fs_dek_version ?? 1,
    storage_class: row.fs_storage_class,
    region: row.fs_region,
    created_by: row.fs_created_by,
    created_at: row.fs_created_at,
    purge_at: row.fs_purge_at,
  });
}

function storageRecordFromRow(
  teamID: string,
  row: StorageLocationRow | null | undefined,
  fallback: StorageDefaults,
): TeamStorageConfigRecord {
  if (!row || !row.bucket || !row.region) {
    return {
      teamID,
      bucket: fallback.bucket,
      region: fallback.region,
      ...(fallback.endpointURL ? { endpointURL: fallback.endpointURL } : {}),
      prefix: fallback.prefix,
      isCustom: false,
    };
  }
  const auth: TeamStorageAuth = {
    isCustom: Boolean(row.is_custom),
    ...(row.access_key_id_enc ? { accessKeyIDEnc: row.access_key_id_enc } : {}),
    ...(row.secret_access_key_enc ? { secretAccessKeyEnc: row.secret_access_key_enc } : {}),
    ...(row.iam_role_arn ? { iamRoleArn: row.iam_role_arn } : {}),
    ...(row.kms_key_arn ? { kmsKeyArn: row.kms_key_arn } : {}),
  };
  return {
    teamID,
    bucket: row.bucket,
    region: row.region,
    ...(row.endpoint_url ? { endpointURL: row.endpoint_url } : {}),
    prefix: row.prefix,
    ...auth,
    ...(row.updated_at ? { updatedAt: iso(row.updated_at) } : {}),
  };
}

function hydrateJoinedAccessKey(row: JoinedAccessKeyRow, fallback: StorageDefaults) {
  const team = teamFromRow({
    id: row.team_id,
    name: row.team_name,
    plan: row.team_plan,
    quota_bytes: row.team_quota_bytes,
    created_at: row.team_created_at,
  });
  const workspace = workspaceFromRow({
    id: row.workspace_id,
    team_id: row.workspace_team_id,
    name: row.workspace_name,
    created_at: row.workspace_created_at,
  });
  const fileSpace = joinedFileSpace(row);
  const user: User = row.user_email !== null && row.user_created_at !== null
    ? userFromRow({ id: row.created_by, email: row.user_email, name: row.user_name, created_at: row.user_created_at })
    : { id: row.created_by, email: "key@local.supadrive", createdAt: iso(row.created_at) };
  const storageRecord = storageRecordFromRow(
    row.team_id,
    row.storage_bucket && row.storage_region
      ? {
        bucket: row.storage_bucket,
        region: row.storage_region,
        endpoint_url: row.storage_endpoint_url,
        prefix: row.storage_prefix ?? "",
        access_key_id_enc: row.storage_access_key_id_enc,
        secret_access_key_enc: row.storage_secret_access_key_enc,
        iam_role_arn: row.storage_iam_role_arn,
        kms_key_arn: row.storage_kms_key_arn,
        is_custom: Boolean(row.storage_is_custom),
        updated_at: row.storage_updated_at,
      }
      : null,
    fallback,
  );
  return { team, workspace, fileSpace, user, storageRecord };
}

export class PostgresAccountStoreCore {
  private readonly recentRevisions = new Map<string, { revision: number; recordedAtMs: number }>();

  constructor(protected readonly database: Database) {}

  protected recordLocalRevision(fileSpaceID: string, revision: number): void {
    const nowMs = Date.now();
    const existing = this.recentRevisions.get(fileSpaceID);
    if (existing && nowMs - existing.recordedAtMs < RECENT_REVISION_TTL_MS && existing.revision > revision) {
      return;
    }
    if (!existing && this.recentRevisions.size >= RECENT_REVISION_MAX_ENTRIES) {
      for (const [key, entry] of this.recentRevisions) {
        if (nowMs - entry.recordedAtMs >= RECENT_REVISION_TTL_MS) {
          this.recentRevisions.delete(key);
        }
      }
      if (this.recentRevisions.size >= RECENT_REVISION_MAX_ENTRIES) {
        const oldest = this.recentRevisions.keys().next().value;
        if (oldest !== undefined) this.recentRevisions.delete(oldest);
      }
    }
    this.recentRevisions.set(fileSpaceID, { revision, recordedAtMs: nowMs });
  }

  protected recentRevisionFor(fileSpaceID: string): number {
    const entry = this.recentRevisions.get(fileSpaceID);
    if (!entry) return 0;
    if (Date.now() - entry.recordedAtMs >= RECENT_REVISION_TTL_MS) {
      this.recentRevisions.delete(fileSpaceID);
      return 0;
    }
    return entry.revision;
  }

  protected async readWithRevisionFence<T extends { revision: number }>(
    fileSpaceID: string,
    run: (db: { query: Database["query"]; transaction: Database["transaction"] }) => Promise<T>,
    minRevision = 0,
  ): Promise<T> {
    if (!this.database.hasReadReplicas()) {
      return await run({
        query: this.database.query.bind(this.database),
        transaction: this.database.readTransaction.bind(this.database),
      });
    }
    const result = await run({
      query: this.database.readQuery.bind(this.database),
      transaction: this.database.readTransaction.bind(this.database),
    });
    const requiredRevision = Math.max(minRevision, this.recentRevisionFor(fileSpaceID));
    if (result.revision < requiredRevision) {
      return await run({
        query: this.database.query.bind(this.database),
        transaction: this.database.transaction.bind(this.database),
      });
    }
    return result;
  }

  private async touchAccessKeyIfStale(row: { id: string; last_used_at: Date | string | null }, now: Date): Promise<void> {
    if (row.last_used_at !== null && now.getTime() - Date.parse(iso(row.last_used_at)) < ACCESS_KEY_TOUCH_INTERVAL_MS) {
      return;
    }
    const staleBefore = new Date(now.getTime() - ACCESS_KEY_TOUCH_INTERVAL_MS).toISOString();
    await this.database.query(`
      UPDATE supadrive_access_keys SET last_used_at = $2
      WHERE id = $1 AND (last_used_at IS NULL OR last_used_at <= $3)
    `, [row.id, now.toISOString(), staleBefore]);
  }

  async resolveAccessKey(input: {
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedAccessKey> {
    const keyHash = hashAccessKeySecret(input.token);
    const row = (await this.database.query<JoinedAccessKeyRow>(`
      ${joinedAccessKeySelect}
      LEFT JOIN supadrive_file_spaces f ON f.id = k.file_space_id
      WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > $2)
    `, [keyHash, input.now.toISOString()])).rows[0];
    if (!row) {
      throw new Error("session expired");
    }
    const { team, workspace, fileSpace, user, storageRecord } = hydrateJoinedAccessKey(row, input.storage);
    if (workspace.teamID !== team.id || (row.file_space_id !== null && (!fileSpace || fileSpace.workspaceID !== workspace.id))) {
      throw new Error("session expired");
    }
    if (fileSpace?.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    await this.touchAccessKeyIfStale(row, input.now);
    const appConfig = buildAppConfig({
      user,
      team,
      workspace,
      ...(fileSpace ? { fileSpace } : {}),
      deviceID: `key:${row.id}`,
      storage: storageRecord,
    });
    return {
      id: row.id,
      teamID: row.team_id,
      workspaceID: row.workspace_id,
      fileSpaceID: row.file_space_id,
      branchID: row.branch_id,
      name: row.name,
      access: row.access,
      isAdmin: Boolean(row.is_admin),
      ownerType: row.owner_type ?? "user",
      parentKeyID: row.parent_key_id ?? null,
      createdBy: row.created_by,
      expiresAt: row.expires_at ? iso(row.expires_at) : null,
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
      const keyHash = hashAccessKeySecret(input.token);
      const row = (await this.database.query<JoinedAccessKeyRow>(`
        ${joinedAccessKeySelect}
        LEFT JOIN supadrive_file_spaces f ON f.id = $3
        WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > $2)
      `, [keyHash, input.now.toISOString(), input.fileSpaceID])).rows[0];
      if (!row) {
        throw new Error("session expired");
      }
      const { team, workspace, fileSpace, user: resolvedUser, storageRecord } = hydrateJoinedAccessKey(row, input.storage);
      if (workspace.teamID !== team.id) {
        throw new Error("session expired");
      }
      if (!accessKeyCoversFileSpace({ teamID: row.team_id, workspaceID: row.workspace_id, fileSpaceID: row.file_space_id }, input)) {
        throw new Error("forbidden");
      }
      if (input.branchID !== undefined && row.branch_id !== null && input.branchID !== row.branch_id) {
        throw new Error("forbidden");
      }
      if (!accessSatisfies(row.access, minAccess)) {
        throw new Error("forbidden");
      }
      if (!fileSpace || fileSpace.workspaceID !== workspace.id) {
        throw new Error("filespace not found");
      }
      if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
        await this.purgeExpiredFileSpaces(input.now, input.storage);
        throw new Error("filespace not found");
      }
      await this.touchAccessKeyIfStale(row, input.now);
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
          deviceID: `key:${row.id}`,
          storage: storageRecord,
        }),
        storageAuth: storageRecord,
        fullSpaceAccess: true,
        principalKind: "access_key",
        accessKeyID: row.id,
        accessKeyAccess: row.access,
        ...(row.branch_id ? { accessKeyBranchID: row.branch_id } : {}),
        verifiedMinAccess: row.access,
      };
    }
    const session = await this.requireSession({ token: input.token, now: input.now });
    if (!await this.isTeamMember(input.teamID, session.userID)) {
      throw new Error("team not found");
    }
    const user = await this.userByIDWith(this.database, session.userID);
    const team = await this.teamByID(input.teamID);
    const workspace = await this.workspaceByID(input.workspaceID);
    const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
    if (!user || !team || !workspace || !fileSpace || workspace.teamID !== team.id || fileSpace.workspaceID !== workspace.id) {
      throw new Error("filespace not found");
    }
    if (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      await this.purgeExpiredFileSpaces(input.now, input.storage);
      throw new Error("filespace not found");
    }
    if (!await this.canAccessFileSpace(session.userID, fileSpace.id, minAccess)) {
      throw new Error(minAccess === "write" ? "forbidden" : "filespace not found");
    }
    const storageRecord = await this.storageRecordForTeam(team.id, input.storage);
    const role = await this.teamRole(team.id, session.userID);
    const spaceGrant = (await this.database.query<{ access: FileSpaceAccess }>(`
      SELECT access FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpace.id, session.userID])).rows[0];
    return {
      user,
      team,
      workspace,
      fileSpace,
      appConfig: buildAppConfig({ user, team, workspace, fileSpace, deviceID: session.deviceID, storage: storageRecord }),
      storageAuth: storageRecord,
      fullSpaceAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "read"),
      principalKind: "session",
      verifiedMinAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "write") ? "write" : minAccess,
    };
  }

  protected async loginResponseFor(user: User, session: SessionRecord, fallbackStorage: StorageDefaults): Promise<LoginResponse> {
    const teams = (await this.database.query<TeamRow>(`
      SELECT t.id, t.name, t.plan, t.quota_bytes, t.created_at
      FROM supadrive_team_memberships m
      JOIN supadrive_teams t ON t.id = m.team_id
      WHERE m.user_id = $1
      ORDER BY t.created_at ASC
    `, [user.id])).rows.map(teamFromRow);

    const teamResponses = [];
    for (const team of teams) {
      const workspace = await this.firstWorkspaceForTeam(team.id);
      if (!workspace) {
        continue;
      }
      teamResponses.push({
        team,
        workspace,
        appConfig: buildAppConfig({
          user,
          team,
          workspace,
          deviceID: session.deviceID,
          storage: await this.storageForTeam(team.id, fallbackStorage),
        }),
      });
    }

    return {
      user,
      teams: teamResponses,
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
    };
  }

  protected async createSessionWith(client: Queryable, input: { userID: string; deviceID: string; expiresAt: string }): Promise<SessionRecord> {
    const token = `bw_${randomBytes(32).toString("base64url")}`;
    const result = await client.query<SessionRow>(`
      INSERT INTO supadrive_sessions (token, user_id, device_id, expires_at, created_at)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING token, user_id, device_id, expires_at
    `, [sessionTokenDigest(token), input.userID, input.deviceID, input.expiresAt, new Date().toISOString()]);
    return { ...sessionFromRow(result.rows[0]), token };
  }

  protected async requireSession(input: { token: string; deviceID?: string; now: Date }): Promise<SessionRecord> {
    const digest = sessionTokenDigest(input.token);
    const params = input.deviceID
      ? [digest, input.deviceID, input.now.toISOString()]
      : [digest, input.now.toISOString()];
    const where = input.deviceID
      ? "token = $1 AND device_id = $2 AND expires_at > $3"
      : "token = $1 AND expires_at > $2";
    const result = await this.database.query<SessionRow>(`
      SELECT token, user_id, device_id, expires_at
      FROM supadrive_sessions
      WHERE ${where}
    `, params);
    if (result.rows[0]) {
      return { ...sessionFromRow(result.rows[0]), token: input.token };
    }

    throw new Error("session expired");
  }

  protected async isTeamMember(teamID: string, userID: string): Promise<boolean> {
    return (await this.teamRole(teamID, userID)) !== null;
  }

  protected async teamRole(teamID: string, userID: string): Promise<TeamRole | null> {
    const result = await this.database.query<{ role: TeamRole }>(`
      SELECT role FROM supadrive_team_memberships WHERE team_id = $1 AND user_id = $2
    `, [teamID, userID]);
    return result.rows[0]?.role ?? null;
  }

  protected async canAccessFileSpace(userID: string, fileSpaceID: string, minAccess: "read" | "write"): Promise<boolean> {
    const fileSpace = await this.fileSpaceByID(fileSpaceID);
    if (!fileSpace) {
      return false;
    }
    const role = await this.teamRole(fileSpace.teamID, userID);
    if (!role) {
      return false;
    }
    const grant = (await this.database.query<{ access: "read" | "write" }>(`
      SELECT access FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpaceID, userID])).rows[0];
    const hasFolderGrant = minAccess === "read" && Boolean((await this.database.query(`
      SELECT 1 FROM supadrive_folder_grants WHERE file_space_id = $1 AND user_id = $2 LIMIT 1
    `, [fileSpaceID, userID])).rows[0]);
    return canConnectToFileSpace(role, grant ? {
      fileSpaceID, teamID: fileSpace.teamID, userID, access: grant.access, createdAt: "",
    } : undefined, hasFolderGrant, minAccess);
  }

  protected async folderGrantsFor(fileSpaceID: string, userID: string): Promise<Map<string, FolderGrantAccess>> {
    const rows = (await this.database.query<{ folder_item_id: string; access: FolderGrantAccess }>(`
      SELECT folder_item_id, access FROM supadrive_folder_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpaceID, userID])).rows;
    return new Map(rows.map((row) => [row.folder_item_id, row.access]));
  }

  protected async itemAncestorChainFor(fileSpaceID: string, startItemID: string | null): Promise<string[]> {
    const chain: string[] = [];
    let current = startItemID;
    while (current && !chain.includes(current)) {
      chain.push(current);
      const row = (await this.database.query<{ parent_item_id: string | null }>(`
        SELECT parent_item_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
      `, [current, fileSpaceID])).rows[0];
      current = row?.parent_item_id ?? null;
    }
    return chain;
  }

  protected async effectiveAccessFor(userID: string, teamID: string, fileSpaceID: string, startItemID: string | null): Promise<FileSpaceAccess> {
    const role = await this.teamRole(teamID, userID);
    if (!role) {
      return "none";
    }
    if (role === "owner") {
      return "write";
    }
    const grant = (await this.database.query<{ access: "read" | "write" }>(`
      SELECT access FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpaceID, userID])).rows[0];
    return effectiveItemAccess(
      role,
      grant ? { fileSpaceID, teamID, userID, access: grant.access, createdAt: "" } : undefined,
      await this.itemAncestorChainFor(fileSpaceID, startItemID),
      await this.folderGrantsFor(fileSpaceID, userID),
    );
  }

  protected async requireItemWrite(userID: string, teamID: string, fileSpaceID: string, startItemID: string | null): Promise<void> {
    if (!accessSatisfies(await this.effectiveAccessFor(userID, teamID, fileSpaceID, startItemID), "write")) {
      throw new Error("forbidden");
    }
  }

  protected async requireWriteForContext(context: StorageGrantContext, teamID: string, fileSpaceID: string, startItemID: string | null): Promise<void> {
    if (context.principalKind === "access_key") {
      if (!accessSatisfies(context.accessKeyAccess ?? "read", "write")) {
        throw new Error("forbidden");
      }
      if (context.accessKeyBranchID && startItemID) {
        const row = (await this.database.query<{ branch_id: string }>(`
          SELECT branch_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
        `, [startItemID, fileSpaceID])).rows[0];
        if (row && (row.branch_id ?? DEFAULT_BRANCH_ID) !== context.accessKeyBranchID) {
          throw new Error("forbidden");
        }
      }
      return;
    }
    await this.requireItemWrite(context.user.id, teamID, fileSpaceID, startItemID);
  }

  protected requireBranchForContext(context: StorageGrantContext, branchID: string | undefined): void {
    if (context.principalKind === "access_key" && context.accessKeyBranchID && branchID !== undefined && branchID !== context.accessKeyBranchID) {
      throw new Error("forbidden");
    }
  }

  protected async visibleItemsFor(userID: string, teamID: string, fileSpaceID: string, items: FileSpaceItem[]): Promise<FileSpaceItem[]> {
    const role = await this.teamRole(teamID, userID);
    if (!role) {
      return [];
    }
    if (role === "owner") {
      return items;
    }
    const grant = (await this.database.query<{ access: "read" | "write" }>(`
      SELECT access FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpaceID, userID])).rows[0];
    const spaceGrant = grant ? { fileSpaceID, teamID, userID, access: grant.access, createdAt: "" } : undefined;
    const folderGrants = await this.folderGrantsFor(fileSpaceID, userID);
    return visibleSnapshotItems(items, (chain) =>
      accessSatisfies(effectiveItemAccess(role, spaceGrant, chain, folderGrants), "read"));
  }

  protected async itemSpacePathFor(fileSpaceID: string, startItemID: string): Promise<string> {
    const parts: string[] = [];
    let current: string | null = startItemID;
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      const row = await this.itemNameAndParent(fileSpaceID, current);
      if (!row) {
        break;
      }
      parts.unshift(row.name);
      current = row.parentItemID;
    }
    return `/${parts.join("/")}`;
  }

  protected async itemNameAndParent(
    fileSpaceID: string,
    itemID: string,
  ): Promise<{ name: string; parentItemID: string | null } | null> {
    const result = await this.database.query<{ name: string; parent_item_id: string | null }>(`
      SELECT name, parent_item_id FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [itemID, fileSpaceID]);
    const row = result.rows[0];
    return row ? { name: row.name, parentItemID: row.parent_item_id } : null;
  }

  protected async requireAvailableSeat(
    team: Team,
    now: Date,
    mode: "invite" | "accept",
    client: Queryable = this.database,
  ): Promise<void> {
    const limits = planLimits(team.plan);
    const memberCount = Number((await client.query<{ count: number | string }>(`
      SELECT count(*) AS count FROM supadrive_team_memberships WHERE team_id = $1
    `, [team.id])).rows[0]?.count ?? 0);
    const pendingCount = Number((await client.query<{ count: number | string }>(`
      SELECT count(*) AS count FROM supadrive_team_invites
      WHERE team_id = $1 AND accepted_at IS NULL AND expires_at > $2
    `, [team.id, now.toISOString()])).rows[0]?.count ?? 0);
    const used = mode === "invite" ? memberCount + pendingCount : memberCount;
    if (used >= limits.maxMembers) {
      throw new Error("seat limit reached");
    }
  }

  protected inviteFromRow(row: InviteRow, teamName: string, now: Date): TeamInvite {
    const invite = {
      acceptedAt: row.accepted_at ? iso(row.accepted_at) : undefined,
      expiresAt: iso(row.expires_at),
    };
    return {
      id: row.id,
      teamID: row.team_id,
      teamName,
      email: row.email,
      role: row.role,
      defaultAccess: row.default_access,
      invitedByUserID: row.invited_by_user_id,
      expiresAt: invite.expiresAt,
      acceptedAt: invite.acceptedAt,
      createdAt: iso(row.created_at),
      status: inviteStatus(invite, now),
    };
  }

  protected async userByEmailWith(client: Queryable, email: string): Promise<User | null> {
    const result = await client.query<UserRow>(`
      SELECT id, email, name, created_at
      FROM supadrive_users
      WHERE email = $1
    `, [email]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  protected async userByIDWith(client: Queryable, userID: string): Promise<User | null> {
    const result = await client.query<UserRow>(`
      SELECT id, email, name, created_at
      FROM supadrive_users
      WHERE id = $1
    `, [userID]);
    return result.rows[0] ? userFromRow(result.rows[0]) : null;
  }

  protected async teamByID(teamID: string): Promise<Team | null> {
    const result = await this.database.query<TeamRow>(`
      SELECT id, name, plan, quota_bytes, created_at
      FROM supadrive_teams
      WHERE id = $1
    `, [teamID]);
    return result.rows[0] ? teamFromRow(result.rows[0]) : null;
  }

  protected async workspaceByID(workspaceID: string): Promise<Workspace | null> {
    const result = await this.database.query<WorkspaceRow>(`
      SELECT id, team_id, name, created_at
      FROM supadrive_workspaces
      WHERE id = $1
    `, [workspaceID]);
    return result.rows[0] ? workspaceFromRow(result.rows[0]) : null;
  }

  async purgeExpiredFileSpaces(now: Date, fallbackStorage: StorageDefaults): Promise<void> {
    await this.database.transaction(async (client) => {
      const spaces = (await client.query<{
        id: string;
        team_id: string;
        workspace_id: string;
        purge_at: Date | string;
      }>(`
        SELECT f.id, f.team_id, f.workspace_id, f.purge_at
        FROM supadrive_file_spaces f
        WHERE f.purge_at IS NOT NULL
        ORDER BY f.purge_at ASC, f.id ASC
        LIMIT 100
      `)).rows;
      for (const candidate of spaces) {
        const space = (await client.query<{
          id: string;
          team_id: string;
          workspace_id: string;
          purge_at: Date | string | null;
        }>(`
          SELECT id, team_id, workspace_id, purge_at
          FROM supadrive_file_spaces WHERE id = $1
          FOR UPDATE
        `, [candidate.id])).rows[0];
        if (!space || !space.purge_at || new Date(space.purge_at).getTime() > now.getTime()) continue;
        const location = (await client.query<{
          bucket: string | null;
          region: string | null;
          endpoint_url: string | null;
          prefix: string | null;
        }>(`
          SELECT bucket, region, endpoint_url, prefix
          FROM supadrive_storage_locations WHERE team_id = $1
        `, [space.team_id])).rows[0];
        const storage = {
          bucket: location?.bucket || fallbackStorage.bucket,
          region: location?.region || fallbackStorage.region,
          endpointURL: location?.endpoint_url ?? fallbackStorage.endpointURL,
          prefix: location?.prefix ?? fallbackStorage.prefix,
        };
        const items = (await client.query<{
          object_key: string | null;
          object_version_id: string | null;
          bucket: string | null;
          region: string | null;
          endpoint: string | null;
          chunks: Array<{ key?: unknown }> | null;
        }>(`
          SELECT object_key, object_version_id, bucket, region, endpoint, chunks
          FROM supadrive_file_space_items WHERE file_space_id = $1
        `, [space.id])).rows;
        const references = items.flatMap((item) => [
          ...(item.object_key ? [{ key: item.object_key, versionID: item.object_version_id ?? "" }] : []),
          ...(item.chunks ?? []).flatMap((chunk) => typeof chunk.key === "string"
            ? [{ key: chunk.key, versionID: "" }]
            : []),
        ]);
        const versionRows = (await client.query<{
          object_key: string | null;
          object_version_id: string | null;
          chunks: Array<{ key?: unknown }> | null;
        }>(`
          SELECT object_key, object_version_id, chunks
          FROM supadrive_file_versions WHERE file_space_id = $1
        `, [space.id])).rows;
        for (const v of versionRows) {
          if (v.object_key) references.push({ key: v.object_key, versionID: v.object_version_id ?? "" });
          for (const chunk of v.chunks ?? []) {
            if (typeof chunk.key === "string") references.push({ key: chunk.key, versionID: "" });
          }
        }
        const uploads = (await client.query<{ upload: PendingFileUpload }>(`
          SELECT upload FROM supadrive_file_space_uploads WHERE file_space_id = $1
        `, [space.id])).rows;
        for (const { upload } of uploads) {
          for (const key of pendingUploadObjectKeys(upload)) references.push({ key, versionID: "" });
        }
        const basePrefix = joinPrefix(storage.prefix, space.team_id, space.workspace_id, space.id);
        references.push(
          { key: joinPrefix(basePrefix, "control.json"), versionID: "" },
          { key: joinPrefix(basePrefix, "priority.json"), versionID: "" },
        );
        const deleted = await client.query(`DELETE FROM supadrive_file_spaces WHERE id = $1 RETURNING id`, [space.id]);
        if (deleted.rowCount !== 1) continue;
        await recordGarbageObjectKeys(client, {
          fileSpaceID: space.id,
          teamID: space.team_id,
          storagePrefix: basePrefix,
          references,
          reason: "filespace_deleted",
          now,
          storage,
        });
      }
    });
  }

  protected async fileSpaceByID(fileSpaceID: string): Promise<FileSpace | null> {
    const result = await this.database.query<FileSpaceRow>(`
      SELECT ${fileSpaceColumns}
      FROM supadrive_file_spaces
      WHERE id = $1
    `, [fileSpaceID]);
    return result.rows[0] ? fileSpaceFromRow(result.rows[0]) : null;
  }

  protected async firstWorkspaceForTeam(teamID: string): Promise<Workspace | null> {
    return this.firstWorkspaceForTeamWith(this.database, teamID);
  }

  protected async firstWorkspaceForTeamWith(client: Queryable, teamID: string): Promise<Workspace | null> {
    const result = await client.query<WorkspaceRow>(`
      SELECT id, team_id, name, created_at
      FROM supadrive_workspaces
      WHERE team_id = $1
      ORDER BY created_at ASC
      LIMIT 1
    `, [teamID]);
    return result.rows[0] ? workspaceFromRow(result.rows[0]) : null;
  }

  protected async storageForTeam(teamID: string, fallback: StorageDefaults): Promise<StorageDefaults> {
    const record = await this.storageRecordForTeam(teamID, fallback);
    return {
      bucket: record.bucket,
      region: record.region,
      ...(record.endpointURL ? { endpointURL: record.endpointURL } : {}),
      prefix: record.prefix,
    };
  }

  protected async storageRecordForTeam(teamID: string, fallback: StorageDefaults): Promise<TeamStorageConfigRecord> {
    const result = await this.database.query<StorageLocationRow>(`
      SELECT bucket, region, endpoint_url, prefix,
             access_key_id_enc, secret_access_key_enc, iam_role_arn, kms_key_arn, is_custom, updated_at
      FROM supadrive_storage_locations
      WHERE team_id = $1
    `, [teamID]);
    return storageRecordFromRow(teamID, result.rows[0], fallback);
  }
}
