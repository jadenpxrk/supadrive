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
  accessKeyColumns,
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

export class PostgresAccountStoreCore {
  constructor(protected readonly database: Database) {}

  async resolveAccessKey(input: {
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedAccessKey> {
    const keyHash = hashAccessKeySecret(input.token);
    const row = (await this.database.query<AccessKeyRow>(`
      SELECT ${accessKeyColumns}
      FROM supadrive_access_keys
      WHERE key_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $2)
    `, [keyHash, input.now.toISOString()])).rows[0];
    if (!row) {
      throw new Error("session expired");
    }
    const team = await this.teamByID(row.team_id);
    const workspace = await this.workspaceByID(row.workspace_id);
    const fileSpace = row.file_space_id === null ? null : await this.fileSpaceByID(row.file_space_id);
    if (!team || !workspace || workspace.teamID !== team.id || (row.file_space_id !== null && (!fileSpace || fileSpace.workspaceID !== workspace.id))) {
      throw new Error("session expired");
    }
    if (fileSpace?.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime()) {
      throw new Error("filespace not found");
    }
    await this.database.query(`
      UPDATE supadrive_access_keys SET last_used_at = $2 WHERE id = $1
    `, [row.id, input.now.toISOString()]);
    const user = await this.userByIDWith(this.database, row.created_by);
    const storage = await this.storageForTeam(team.id, input.storage);
    const appConfig = buildAppConfig({
      user: user ?? { id: row.created_by, email: "key@local.supadrive", createdAt: iso(row.created_at) },
      team,
      workspace,
      ...(fileSpace ? { fileSpace } : {}),
      deviceID: `key:${row.id}`,
      storage,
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
  }): Promise<StorageGrantContext> {
    await this.purgeExpiredFileSpaces(input.now, input.storage);
    if (isAccessKeyToken(input.token)) {
      const key = await this.resolveAccessKey(input);
      if (!accessKeyCoversFileSpace(key, input)) {
        throw new Error("forbidden");
      }
      if (input.branchID !== undefined && key.branchID !== null && input.branchID !== key.branchID) {
        throw new Error("forbidden");
      }
      const minAccess = input.minAccess ?? "write";
      if (!accessSatisfies(key.access, minAccess)) {
        throw new Error("forbidden");
      }
      const user = await this.userByIDWith(this.database, key.createdBy);
      const team = await this.teamByID(key.teamID);
      const workspace = await this.workspaceByID(key.workspaceID);
      const fileSpace = await this.fileSpaceByID(input.fileSpaceID);
      if (!team || !workspace || !fileSpace || fileSpace.workspaceID !== workspace.id || (fileSpace.purgeAt && Date.parse(fileSpace.purgeAt) <= input.now.getTime())) {
        throw new Error("filespace not found");
      }
      const resolvedUser = user ?? { id: key.createdBy, email: "key@local.supadrive", createdAt: new Date().toISOString() };
      const storageRecord = await this.storageRecordForTeam(team.id, input.storage);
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
          storage: storageRecord,
        }),
        storageAuth: storageRecord,
        fullSpaceAccess: true,
        principalKind: "access_key",
        accessKeyID: key.id,
        accessKeyAccess: key.access,
        ...(key.branchID ? { accessKeyBranchID: key.branchID } : {}),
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
    const minAccess = input.minAccess ?? "write";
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
    const row = result.rows[0];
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
}
