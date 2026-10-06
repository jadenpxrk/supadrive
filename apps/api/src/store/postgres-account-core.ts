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
import { sessionTokenDigest } from "../services/session.js";
import {
  buildAppConfig,
  joinPrefix,
  type SessionRecord,
  type StorageDefaults,
  type StorageGrantContext,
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
  type FileSpaceRow,
  type InviteRow,
  type SessionRow,
  type StorageLocationRow,
  type TeamRow,
  type UserRow,
  type WorkspaceRow,
} from "./postgres-account-rows.js";

export class PostgresAccountStoreCore {
  constructor(protected readonly database: Database) {}

  async storageGrantContext(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    minAccess?: "read" | "write";
  }): Promise<StorageGrantContext> {
    await this.purgeExpiredFileSpaces(input.now, input.storage);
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
    const storage = await this.storageForTeam(team.id, input.storage);
    const role = await this.teamRole(team.id, session.userID);
    const spaceGrant = (await this.database.query<{ access: FileSpaceAccess }>(`
      SELECT access FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [fileSpace.id, session.userID])).rows[0];
    return {
      user,
      team,
      workspace,
      fileSpace,
      appConfig: buildAppConfig({ user, team, workspace, fileSpace, deviceID: session.deviceID, storage }),
      fullSpaceAccess: role === "owner" || accessSatisfies(spaceGrant?.access ?? "none", "read"),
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
    const result = await this.database.query<StorageLocationRow>(`
      SELECT bucket, region, endpoint_url, prefix
      FROM supadrive_storage_locations
      WHERE team_id = $1
    `, [teamID]);
    const row = result.rows[0];
    if (!row || !row.bucket || !row.region) {
      return fallback;
    }
    return {
      bucket: row.bucket,
      region: row.region,
      endpointURL: row.endpoint_url ?? undefined,
      prefix: row.prefix,
    };
  }
}
