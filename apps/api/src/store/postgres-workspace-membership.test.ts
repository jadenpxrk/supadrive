import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { runMigrations } from "../db/migrations.js";
import { PostgresDatabase } from "../db/postgres.js";
import { PostgresAccountStore } from "./postgres-account-store.js";

const storage = {
  bucket: "supadrive-test",
  region: "us-east-1",
  prefix: "tenants",
};

describe("PostgresAccountStore workspace membership", () => {
  it("invites a member, applies grants, grows quota, and hides revoked spaces", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-01-01T00:00:00.000Z");
      const owner = await store.createUser({ email: "owner@example.com" });
      const created = await store.createTeam({
        ownerUserID: owner.id,
        name: "Studio",
        workspaceName: "Studio",
        deviceID: "mac-owner",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z",
        storage,
      });
      const ownerToken = created.sessionToken!;
      const fileSpace = await store.createFileSpace({
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        name: "Editorial",
        deviceID: "mac-owner",
        token: ownerToken,
        now,
        storage,
      });

      const editor = await store.createUser({ email: "editor@example.com" });
      const editorSession = await store.createSession({
        userID: editor.id,
        deviceID: "mac-editor",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });

      const invite = await store.createInvite({
        teamID: created.team.id,
        email: editor.email,
        defaultAccess: "write",
        token: ownerToken,
        now,
      });
      expect(invite.status).toBe("pending");
      await expect(store.pendingInvites({ token: editorSession.token, now })).resolves.toEqual([
        expect.objectContaining({ id: invite.id, email: editor.email }),
      ]);

      const accepted = await store.acceptInvite({
        inviteID: invite.id,
        token: editorSession.token,
        now,
        storage,
      });
      expect(accepted.team.quotaBytes).toBe(200_000_000_000);

      const directory = await store.teamDirectory({ teamID: created.team.id, token: editorSession.token, now });
      expect(directory.usage.memberCount).toBe(2);
      expect(directory.usage.quotaBytes).toBe(200_000_000_000);
      expect(directory.members.find((member) => member.userID === editor.id)?.access).toEqual([
        { fileSpaceID: fileSpace.fileSpace.id, fileSpaceName: "Editorial", access: "write" },
      ]);

      await store.setFileSpaceGrant({
        teamID: created.team.id,
        fileSpaceID: fileSpace.fileSpace.id,
        userID: editor.id,
        access: "none",
        token: ownerToken,
        now,
      });
      const hidden = await store.teamState({
        teamID: created.team.id,
        token: editorSession.token,
        now,
        storage,
      });
      expect(hidden.fileSpaces).toEqual([]);

      const archive = await store.createFileSpace({
        teamID: created.team.id,
        workspaceID: created.workspace.id,
        name: "Archive",
        deviceID: "mac-owner",
        token: ownerToken,
        now,
        storage,
      });
      const afterNewSpace = await store.teamDirectory({ teamID: created.team.id, token: editorSession.token, now });
      expect(afterNewSpace.members.find((member) => member.userID === editor.id)?.access).toEqual([
        { fileSpaceID: fileSpace.fileSpace.id, fileSpaceName: "Editorial", access: "none" },
        { fileSpaceID: archive.fileSpace.id, fileSpaceName: "Archive", access: "write" },
      ]);

      await store.removeMember({
        teamID: created.team.id,
        userID: editor.id,
        token: ownerToken,
        now,
      });
      const afterRemove = await store.teamDirectory({ teamID: created.team.id, token: ownerToken, now });
      expect(afterRemove.usage.memberCount).toBe(1);
      expect(afterRemove.usage.quotaBytes).toBe(200_000_000_000);
    } finally {
      await database.close();
    }
  });

  it("rejects an expired invite and a full seat list", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const invitedAt = new Date("2026-01-01T00:00:00.000Z");
      const owner = await store.createUser({ email: "owner@example.com" });
      const created = await store.createTeam({
        ownerUserID: owner.id,
        name: "Studio",
        workspaceName: "Studio",
        deviceID: "mac-owner",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z",
        storage,
      });
      const ownerToken = created.sessionToken!;
      const editor = await store.createUser({ email: "editor@example.com" });
      const editorSession = await store.createSession({
        userID: editor.id,
        deviceID: "mac-editor",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const invite = await store.createInvite({
        teamID: created.team.id,
        email: editor.email,
        defaultAccess: "read",
        token: ownerToken,
        now: invitedAt,
      });
      await expect(store.acceptInvite({
        inviteID: invite.id,
        token: editorSession.token,
        now: new Date("2026-01-16T00:00:00.000Z"),
        storage,
      })).rejects.toThrow("invite not found");

      await store.revokeInvite({
        teamID: created.team.id,
        inviteID: invite.id,
        token: ownerToken,
        now: invitedAt,
      });
      for (let index = 0; index < 9; index += 1) {
        await store.createInvite({
          teamID: created.team.id,
          email: `seat${index}@example.com`,
          defaultAccess: "write",
          token: ownerToken,
          now: invitedAt,
        });
      }
      await expect(store.createInvite({
        teamID: created.team.id,
        email: "overflow@example.com",
        defaultAccess: "write",
        token: ownerToken,
        now: invitedAt,
      })).rejects.toThrow("seat limit reached");
    } finally {
      await database.close();
    }
  });

  it("requires ownership to be transferred before the owner can leave", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-01-01T00:00:00.000Z");
      const owner = await store.createUser({ email: "owner@example.com" });
      const created = await store.createTeam({
        ownerUserID: owner.id,
        name: "Studio",
        workspaceName: "Studio",
        deviceID: "mac-owner",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z",
        storage,
      });
      await expect(store.removeMember({
        teamID: created.team.id,
        userID: owner.id,
        token: created.sessionToken!,
        now,
      })).rejects.toThrow("transfer ownership before removing the owner");
    } finally {
      await database.close();
    }
  });

  it("atomically transfers the only owner and lets the new owner remove the former owner", async () => {
    const database = testDatabase();
    try {
      await runMigrations(database);
      const store = new PostgresAccountStore(database);
      const now = new Date("2026-01-01T00:00:00.000Z");
      const owner = await store.createUser({ email: "owner@example.com" });
      const created = await store.createTeam({
        ownerUserID: owner.id, name: "Studio", workspaceName: "Studio", deviceID: "owner-device",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z", storage,
      });
      const member = await store.createUser({ email: "member@example.com" });
      const memberSession = await store.createSession({
        userID: member.id, deviceID: "member-device", expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const invite = await store.createInvite({
        teamID: created.team.id, email: member.email, defaultAccess: "write", token: created.sessionToken!, now,
      });
      await store.acceptInvite({ inviteID: invite.id, token: memberSession.token, now, storage });

      await expect(store.updateMemberRole({
        teamID: created.team.id, userID: member.id, role: "member", token: memberSession.token, now,
      })).rejects.toThrow("forbidden");
      await expect(store.updateMemberRole({
        teamID: created.team.id, userID: owner.id, role: "owner", token: memberSession.token, now,
      })).rejects.toThrow("forbidden");
      await store.updateMemberRole({
        teamID: created.team.id, userID: member.id, role: "owner", token: created.sessionToken!, now,
      });
      const directory = await store.teamDirectory({ teamID: created.team.id, token: memberSession.token, now });
      expect(directory.members.filter((candidate) => candidate.role === "owner")).toEqual([
        expect.objectContaining({ userID: member.id }),
      ]);
      await expect(database.query(`
        UPDATE supadrive_team_memberships SET role = 'owner' WHERE team_id = $1 AND user_id = $2
      `, [created.team.id, owner.id])).rejects.toThrow();

      await store.removeMember({
        teamID: created.team.id, userID: owner.id, token: memberSession.token, now,
      });
      await expect(store.teamState({
        teamID: created.team.id, token: created.sessionToken!, now, storage,
      })).rejects.toThrow("team not found");
    } finally {
      await database.close();
    }
  });
});

function testDatabase(): PostgresDatabase {
  const memory = newDb({ noAstCoverageCheck: true });
  const trimImpl = (value: string | null) => (value ?? "").trim();
  memory.public.registerFunction({
    name: "trim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "btrim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    implementation: () => 1,
  });
  const adapter = memory.adapters.createPg();
  return new PostgresDatabase(new adapter.Pool());
}
