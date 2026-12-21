import type {
  CreateTeamResponse,
  FileSpaceAccess,
  GrantedFileSpaceAccess,
  Team,
  TeamDirectory,
  TeamInvite,
  TeamRole,
  User,
  Workspace,
} from "../contracts/account.js";
import type { Database, Queryable } from "../db/postgres.js";
import { buildAppConfig, type SessionRecord, type StorageDefaults } from "./account-store.js";
import { prefixedID, teamUsageSummary } from "./store-helpers.js";
import {
  fileSpaceColumns,
  fileSpaceFromRow,
  iso,
  teamFromRow,
  type FileSpaceRow,
  type InviteRow,
  type TeamRow,
} from "./postgres-account-rows.js";
import { canManageTeam, defaultGrantAccess, inviteStatus, memberFileSpaceAccess } from "./workspace-membership.js";
import { inviteExpiry, planLimits, quotaAfterMemberJoin } from "./workspace-plan.js";

export type TeamStoreHost = {
  database: Database;
  requireSession(input: { token: string; now: Date }): Promise<SessionRecord>;
  teamRole(teamID: string, userID: string): Promise<TeamRole | null>;
  teamByID(teamID: string): Promise<Team | null>;
  userByID(userID: string): Promise<User | null>;
  userByIDWith(client: Queryable, userID: string): Promise<User | null>;
  userByEmailWith(client: Queryable, email: string): Promise<User | null>;
  fileSpaceByID(fileSpaceID: string): Promise<{ id: string; teamID: string } | null>;
  firstWorkspaceForTeamWith(client: Queryable, teamID: string): Promise<Workspace | null>;
  storageForTeam(teamID: string, fallback: StorageDefaults): Promise<StorageDefaults>;
  requireAvailableSeat(team: Team, now: Date, mode: "invite" | "accept", client?: Queryable): Promise<void>;
  inviteFromRow(row: InviteRow, teamName: string, now: Date): TeamInvite;
};

export async function teamDirectory(
  host: TeamStoreHost,
  input: { teamID: string; token: string; now: Date },
): Promise<TeamDirectory> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  const role = await host.teamRole(input.teamID, session.userID);
  if (!role) {
    throw new Error("team not found");
  }
  const team = await host.teamByID(input.teamID);
  const currentUser = await host.userByID(session.userID);
  if (!team || !currentUser) {
    throw new Error("team not found");
  }
  const fileSpaces = (await host.database.query<FileSpaceRow>(`
    SELECT ${fileSpaceColumns}
    FROM supadrive_file_spaces WHERE team_id = $1 ORDER BY created_at ASC
  `, [team.id])).rows.map(fileSpaceFromRow);
  const memberships = (await host.database.query<{
    user_id: string; email: string; name: string | null; role: TeamRole; created_at: Date | string;
  }>(`
    SELECT m.user_id, u.email, u.name, m.role, m.created_at
    FROM supadrive_team_memberships m
    JOIN supadrive_users u ON u.id = m.user_id
    WHERE m.team_id = $1
    ORDER BY m.created_at ASC
  `, [team.id])).rows;
  const grants = (await host.database.query<{ file_space_id: string; user_id: string; access: "read" | "write" }>(`
    SELECT file_space_id, user_id, access FROM supadrive_file_space_grants WHERE team_id = $1
  `, [team.id])).rows;
  const members = memberships.map((membership) => ({
    userID: membership.user_id,
    email: membership.email,
    name: membership.name ?? undefined,
    role: membership.role,
    createdAt: iso(membership.created_at),
    access: fileSpaces.map((fileSpace) => {
      const grant = grants.find((candidate) => candidate.file_space_id === fileSpace.id && candidate.user_id === membership.user_id);
      return {
        fileSpaceID: fileSpace.id,
        fileSpaceName: fileSpace.name,
        access: memberFileSpaceAccess(
          membership.role,
          grant
            ? {
              fileSpaceID: fileSpace.id,
              teamID: team.id,
              userID: membership.user_id,
              access: grant.access,
              createdAt: team.createdAt,
            }
            : undefined,
        ),
      };
    }),
  }));
  const inviteRows = (await host.database.query<InviteRow>(`
    SELECT id, team_id, email, role, default_access, invited_by_user_id, expires_at, accepted_at, created_at
    FROM supadrive_team_invites
    WHERE team_id = $1 AND accepted_at IS NULL
    ORDER BY created_at ASC
  `, [team.id])).rows;
  const usedBytes = Number((await host.database.query<{ bytes: number | string }>(`
    SELECT coalesce(sum(i.size_bytes), 0) AS bytes
    FROM supadrive_file_space_items i
    JOIN supadrive_file_spaces f ON f.id = i.file_space_id
    WHERE f.team_id = $1 AND i.kind = 'file'
  `, [team.id])).rows[0]?.bytes ?? 0);
  return {
    team,
    currentUserID: currentUser.id,
    currentUserRole: role,
    usage: teamUsageSummary(team, members.length, usedBytes),
    members,
    invites: inviteRows.map((row) => host.inviteFromRow(row, team.name, input.now)),
  };
}

export async function createInvite(
  host: TeamStoreHost,
  input: {
    teamID: string;
    email: string;
    defaultAccess: GrantedFileSpaceAccess;
    token: string;
    now: Date;
  },
): Promise<TeamInvite> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  return await host.database.transaction(async (client) => {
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
    const inviter = await host.userByIDWith(client, session.userID);
    if (!inviter) {
      throw new Error("team not found");
    }
    if (inviter.email === input.email) {
      throw new Error("cannot invite yourself");
    }
    const existingUser = await host.userByEmailWith(client, input.email);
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
    await host.requireAvailableSeat(team, input.now, "invite", client);
    const row = (await client.query<InviteRow>(`
      INSERT INTO supadrive_team_invites (
        id, team_id, email, role, default_access, invited_by_user_id, expires_at, created_at
      ) VALUES ($1, $2, $3, 'member', $4, $5, $6, $7)
      RETURNING id, team_id, email, role, default_access, invited_by_user_id, expires_at, accepted_at, created_at
    `, [
      prefixedID("invite"), team.id, input.email, defaultGrantAccess(input.defaultAccess),
      inviter.id, inviteExpiry(input.now), input.now.toISOString(),
    ])).rows[0];
    return host.inviteFromRow(row, team.name, input.now);
  });
}

export async function revokeInvite(
  host: TeamStoreHost,
  input: { teamID: string; inviteID: string; token: string; now: Date },
): Promise<void> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  const role = await host.teamRole(input.teamID, session.userID);
  if (!role) {
    throw new Error("team not found");
  }
  if (!canManageTeam(role)) {
    throw new Error("forbidden");
  }
  const result = await host.database.query(`
    DELETE FROM supadrive_team_invites WHERE id = $1 AND team_id = $2
  `, [input.inviteID, input.teamID]);
  if (result.rowCount !== 1) {
    throw new Error("invite not found");
  }
}

export async function acceptInvite(
  host: TeamStoreHost,
  input: {
    inviteID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  },
): Promise<CreateTeamResponse> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  const user = await host.userByID(session.userID);
  if (!user) {
    throw new Error("session expired");
  }
  return await host.database.transaction(async (client) => {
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
    const workspace = await host.firstWorkspaceForTeamWith(client, team.id);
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
    const storage = await host.storageForTeam(team.id, input.storage);
    return {
      team,
      workspace,
      appConfig: buildAppConfig({ user, team, workspace, deviceID: session.deviceID, storage }),
      sessionToken: session.token,
      sessionExpiresAt: session.expiresAt,
    };
  });
}

export async function pendingInvites(
  host: TeamStoreHost,
  input: { token: string; now: Date },
): Promise<TeamInvite[]> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  const user = await host.userByID(session.userID);
  if (!user) {
    throw new Error("session expired");
  }
  const rows = (await host.database.query<InviteRow & { team_name: string }>(`
    SELECT i.id, i.team_id, i.email, i.role, i.default_access, i.invited_by_user_id,
           i.expires_at, i.accepted_at, i.created_at, t.name AS team_name
    FROM supadrive_team_invites i
    JOIN supadrive_teams t ON t.id = i.team_id
    WHERE i.email = $1 AND i.accepted_at IS NULL AND i.expires_at > $2
    ORDER BY i.created_at ASC
  `, [user.email, input.now.toISOString()])).rows;
  return rows.map((row) => host.inviteFromRow(row, row.team_name, input.now));
}

export async function removeMember(
  host: TeamStoreHost,
  input: { teamID: string; userID: string; token: string; now: Date },
): Promise<void> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  await host.database.transaction(async (client) => {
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

export async function updateMemberRole(
  host: TeamStoreHost,
  input: {
    teamID: string;
    userID: string;
    role: TeamRole;
    token: string;
    now: Date;
  },
): Promise<void> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  await host.database.transaction(async (client) => {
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

export async function setFileSpaceGrant(
  host: TeamStoreHost,
  input: {
    teamID: string;
    fileSpaceID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  },
): Promise<void> {
  const session = await host.requireSession({ token: input.token, now: input.now });
  const role = await host.teamRole(input.teamID, session.userID);
  if (!role) {
    throw new Error("team not found");
  }
  if (!canManageTeam(role)) {
    throw new Error("forbidden");
  }
  const fileSpace = await host.fileSpaceByID(input.fileSpaceID);
  if (!fileSpace || fileSpace.teamID !== input.teamID) {
    throw new Error("filespace not found");
  }
  const targetRole = await host.teamRole(input.teamID, input.userID);
  if (!targetRole) {
    throw new Error("member not found");
  }
  if (targetRole === "owner") {
    throw new Error("cannot change owner access");
  }
  if (input.access === "none") {
    await host.database.query(`
      DELETE FROM supadrive_file_space_grants WHERE file_space_id = $1 AND user_id = $2
    `, [input.fileSpaceID, input.userID]);
    return;
  }
  await host.database.query(`
    INSERT INTO supadrive_file_space_grants (file_space_id, team_id, user_id, access, created_at)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (file_space_id, user_id) DO UPDATE SET access = EXCLUDED.access
  `, [input.fileSpaceID, input.teamID, input.userID, input.access, input.now.toISOString()]);
}
