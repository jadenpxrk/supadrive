import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import type { ApiConfig } from "./config.js";

const testConfig: ApiConfig = {
  nodeEnv: "test",
  port: 0,
  allowedLoginEmails: [],
  returnLoginCodes: true,
  sessionTTLSeconds: 60 * 60,
  allowLegacyStorageUploads: false,
  email: {
    provider: "console",
  },
  google: {},
  storage: {
    bucket: "supadrive-test",
    region: "us-east-1",
    prefix: "tenants",
  },
  fileProviderPush: {},
};

type CreatedTeam = {
  team: { id: string };
  workspace: { id: string };
  sessionToken: string;
};

type Directory = {
  currentUserID: string;
  currentUserRole: string;
  usage: { memberCount: number; quotaBytes: number; maxMembers: number };
  members: Array<{
    userID: string;
    email: string;
    role: string;
    access: Array<{ fileSpaceID: string; fileSpaceName: string; access: string }>;
  }>;
  invites: Array<{ id: string; email: string; status: string }>;
};

describe("workspace membership API", () => {
  it("invites a member, emails them, and grants write access", async () => {
    const sent: Array<{ email: string; teamName: string }> = [];
    const { app, ownerToken, teamID, fileSpaceID } = await createWorkspace({
      emailSender: {
        async sendLoginCode() {},
        async sendWorkspaceInvite(input) {
          sent.push({ email: input.email, teamName: input.teamName });
        },
      },
    });

    const inviteResponse = await postJSON(app, `/v1/teams/${teamID}/invites`, {
      email: "editor@example.com",
      defaultAccess: "write",
    }, ownerToken);
    expect(inviteResponse.status).toBe(200);
    const invite = await inviteResponse.json() as { id: string; email: string; status: string };
    expect(invite).toMatchObject({ email: "editor@example.com", status: "pending" });
    expect(sent).toEqual([{ email: "editor@example.com", teamName: "Studio" }]);

    const member = await signIn(app, "editor@example.com", "mac-editor");
    const pending = await getJSON(app, "/v1/invites", member.sessionToken);
    expect(pending.status).toBe(200);
    await expect(pending.json()).resolves.toMatchObject({ invites: [{ id: invite.id }] });

    const accept = await postJSON(app, `/v1/invites/${invite.id}/accept`, {}, member.sessionToken);
    expect(accept.status).toBe(200);

    const directory = await readDirectory(app, teamID, member.sessionToken);
    expect(directory.currentUserRole).toBe("member");
    expect(directory.usage.memberCount).toBe(2);
    expect(directory.usage.quotaBytes).toBe(200_000_000_000);
    expect(directory.members.map((entry) => entry.email).sort()).toEqual(["editor@example.com", "owner@example.com"]);
    expect(directory.members.find((entry) => entry.email === "editor@example.com")?.access).toEqual([
      { fileSpaceID, fileSpaceName: "Editorial", access: "write" },
    ]);

    const listed = await getJSON(app, `/v1/teams/${teamID}`, member.sessionToken);
    await expect(listed.json()).resolves.toMatchObject({ fileSpaces: [{ id: fileSpaceID }] });
  });

  it("rejects a second invite to the same email", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const first = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    expect(first.status).toBe(200);
    const duplicate = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toEqual({ error: "invite already pending", code: "already_member", effect: "None" });
  });

  it("rejects inviting an existing member", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const again = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    expect(again.status).toBe(409);
    await expect(again.json()).resolves.toEqual({ error: "already a member", code: "already_member", effect: "None" });
  });

  it("rejects inviting yourself", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const response = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "owner@example.com" }, ownerToken);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "cannot invite yourself", code: "forbidden", effect: "None" });
  });

  it("lets only owners invite", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const response = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "other@example.com" }, member.sessionToken);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "forbidden", code: "forbidden", effect: "None" });
  });

  it("revokes a pending invite", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const inviteResponse = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    const invite = await inviteResponse.json() as { id: string };
    const revoked = await requestJSON(app, "DELETE", `/v1/teams/${teamID}/invites/${invite.id}`, undefined, ownerToken);
    expect(revoked.status).toBe(200);
    const member = await signIn(app, "editor@example.com", "mac-editor");
    const pending = await getJSON(app, "/v1/invites", member.sessionToken);
    await expect(pending.json()).resolves.toEqual({ invites: [] });
  });

  it("rejects an expired invite", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const { app, ownerToken, teamID } = await createWorkspace({ now: () => now });
    const inviteResponse = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    const invite = await inviteResponse.json() as { id: string };
    now = new Date("2026-01-16T00:00:00.000Z");
    const member = await signIn(app, "editor@example.com", "mac-editor");
    const accept = await postJSON(app, `/v1/invites/${invite.id}/accept`, {}, member.sessionToken);
    expect(accept.status).toBe(404);
  });

  it("rejects accepting an invite from a different account", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const inviteResponse = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "editor@example.com" }, ownerToken);
    const invite = await inviteResponse.json() as { id: string };
    const other = await signIn(app, "other@example.com", "mac-other");
    const accept = await postJSON(app, `/v1/invites/${invite.id}/accept`, {}, other.sessionToken);
    expect(accept.status).toBe(403);
  });

  it("blocks invites when pending seats fill the plan", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    for (let index = 0; index < 9; index += 1) {
      const invite = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: `seat${index}@example.com` }, ownerToken);
      expect(invite.status).toBe(200);
    }
    const overflow = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "overflow@example.com" }, ownerToken);
    expect(overflow.status).toBe(409);
    await expect(overflow.json()).resolves.toEqual({ error: "workspace seat limit reached", code: "seat_limit", effect: "None" });
  });

  it("lets a member leave and keeps quota after removal", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const before = await readDirectory(app, teamID, ownerToken);
    expect(before.usage.quotaBytes).toBe(200_000_000_000);

    const leave = await requestJSON(app, "DELETE", `/v1/teams/${teamID}/members/${member.userID}`, undefined, member.sessionToken);
    expect(leave.status).toBe(200);
    const hidden = await getJSON(app, `/v1/teams/${teamID}`, member.sessionToken);
    expect(hidden.status).toBe(404);

    const after = await readDirectory(app, teamID, ownerToken);
    expect(after.usage.memberCount).toBe(1);
    expect(after.usage.quotaBytes).toBe(200_000_000_000);
  });

  it("requires ownership to be transferred before the owner can leave", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const ownerID = (await readDirectory(app, teamID, ownerToken)).currentUserID;
    const remove = await requestJSON(app, "DELETE", `/v1/teams/${teamID}/members/${ownerID}`, undefined, ownerToken);
    expect(remove.status).toBe(403);
    await expect(remove.json()).resolves.toEqual({ error: "transfer ownership before removing the owner", code: "forbidden", effect: "None" });
    const demote = await requestJSON(app, "PATCH", `/v1/teams/${teamID}/members/${ownerID}`, { role: "member" }, ownerToken);
    expect(demote.status).toBe(403);
    await expect(demote.json()).resolves.toEqual({ error: "ownership must be transferred", code: "forbidden", effect: "None" });
  });

  it("transfers ownership and lets the new owner remove the former owner", async () => {
    const { app, ownerToken, teamID } = await createWorkspace();
    const ownerID = (await readDirectory(app, teamID, ownerToken)).currentUserID;
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const promoted = await requestJSON(app, "PATCH", `/v1/teams/${teamID}/members/${member.userID}`, { role: "owner" }, ownerToken);
    expect(promoted.status).toBe(200);
    const directory = await readDirectory(app, teamID, member.sessionToken);
    expect(directory.currentUserRole).toBe("owner");
    expect(directory.members.filter((candidate) => candidate.role === "owner")).toEqual([
      expect.objectContaining({ userID: member.userID }),
    ]);
    const removeFormerOwner = await requestJSON(app, "DELETE", `/v1/teams/${teamID}/members/${ownerID}`, undefined, member.sessionToken);
    expect(removeFormerOwner.status).toBe(200);
    const formerOwnerView = await getJSON(app, `/v1/teams/${teamID}`, ownerToken);
    expect(formerOwnerView.status).toBe(404);
    const invite = await postJSON(app, `/v1/teams/${teamID}/invites`, { email: "next@example.com" }, member.sessionToken);
    expect(invite.status).toBe(200);
  });

  it("hides a space after write access is revoked and forbids owner grant changes", async () => {
    const { app, ownerToken, teamID, fileSpaceID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const ownerID = (await readDirectory(app, teamID, ownerToken)).currentUserID;
    const ownerGrant = await requestJSON(app, "PUT", `/v1/teams/${teamID}/file-spaces/${fileSpaceID}/grants`, {
      userID: ownerID,
      access: "none",
    }, ownerToken);
    expect(ownerGrant.status).toBe(403);

    const revoked = await requestJSON(app, "PUT", `/v1/teams/${teamID}/file-spaces/${fileSpaceID}/grants`, {
      userID: member.userID,
      access: "none",
    }, ownerToken);
    expect(revoked.status).toBe(200);
    const hidden = await getJSON(app, `/v1/teams/${teamID}`, member.sessionToken);
    await expect(hidden.json()).resolves.toMatchObject({ fileSpaces: [] });
  });

  it("lets a read grant see the space but not mutate it", async () => {
    const { app, ownerToken, teamID, workspaceID, fileSpaceID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const readOnly = await requestJSON(app, "PUT", `/v1/teams/${teamID}/file-spaces/${fileSpaceID}/grants`, {
      userID: member.userID,
      access: "read",
    }, ownerToken);
    expect(readOnly.status).toBe(200);

    const listed = await getJSON(app, `/v1/teams/${teamID}`, member.sessionToken);
    await expect(listed.json()).resolves.toMatchObject({ fileSpaces: [{ id: fileSpaceID }] });

    const write = await postJSON(
      app,
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces/${fileSpaceID}/items`,
      {
        deviceID: "mac-editor",
        idempotencyKey: "read-denied",
        baseRevision: 0,
        kind: "folder",
        name: "Denied",
      },
      member.sessionToken,
    );
    expect(write.status).toBe(403);

    const deleted = await requestJSON(
      app,
      "DELETE",
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces/${fileSpaceID}`,
      { confirmationPhrase: "delete space", code: "123456" },
      member.sessionToken,
    );
    expect(deleted.status).toBe(403);
  });

  it("grants write on a new space to existing members", async () => {
    const { app, ownerToken, teamID, workspaceID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const created = await postJSON(
      app,
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces`,
      { name: "Archive", deviceID: "mac-owner" },
      ownerToken,
    );
    expect(created.status).toBe(200);
    const fileSpace = await created.json() as { fileSpace: { id: string } };
    const directory = await readDirectory(app, teamID, member.sessionToken);
    const access = directory.members
      .find((entry) => entry.userID === member.userID)
      ?.access.find((entry) => entry.fileSpaceID === fileSpace.fileSpace.id);
    expect(access).toEqual({
      fileSpaceID: fileSpace.fileSpace.id,
      fileSpaceName: "Archive",
      access: "write",
    });
  });

  it("schedules a space for deletion after the confirmation phrase and sign-in code", async () => {
    const { app, ownerToken, teamID, workspaceID, fileSpaceID } = await createWorkspace();
    const member = await inviteAndAccept(app, ownerToken, teamID, "editor@example.com", "mac-editor");
    const denied = await requestJSON(
      app,
      "DELETE",
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces/${fileSpaceID}`,
      { confirmationPhrase: "delete space", code: "000000" },
      member.sessionToken,
    );
    expect(denied.status).toBe(401);

    const loginCodeResponse = await postJSON(app, "/v1/login/code", { email: "editor@example.com" });
    const loginCode = await loginCodeResponse.json() as { devCode: string };
    const scheduled = await requestJSON(
      app,
      "DELETE",
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces/${fileSpaceID}`,
      { confirmationPhrase: "delete space", code: loginCode.devCode },
      member.sessionToken,
    );
    expect(scheduled.status).toBe(200);
    const payload = await scheduled.json() as { ok: boolean; purgeAt: string };
    expect(payload.ok).toBe(true);
    expect(Date.parse(payload.purgeAt)).toBeGreaterThan(Date.now());

    const listed = await getJSON(app, `/v1/teams/${teamID}`, ownerToken);
    await expect(listed.json()).resolves.toMatchObject({
      fileSpaces: [{ id: fileSpaceID, purgeAt: payload.purgeAt }],
    });

    const cancelled = await requestJSON(
      app,
      "POST",
      `/v1/teams/${teamID}/workspaces/${workspaceID}/file-spaces/${fileSpaceID}/cancel-deletion`,
      {},
      member.sessionToken,
    );
    expect(cancelled.status).toBe(200);

    const restored = await getJSON(app, `/v1/teams/${teamID}`, ownerToken);
    const restoredBody = await restored.json() as { fileSpaces: Array<{ id: string; purgeAt?: string }> };
    expect(restoredBody.fileSpaces).toEqual([
      expect.objectContaining({ id: fileSpaceID }),
    ]);
    expect(restoredBody.fileSpaces[0]?.purgeAt).toBeUndefined();
  });
});

async function createWorkspace(deps: { emailSender?: Parameters<typeof createApp>[0]["emailSender"]; now?: () => Date } = {}) {
  const app = createApp({ config: testConfig, emailSender: deps.emailSender, now: deps.now });
  const owner = await signIn(app, "owner@example.com", "mac-owner");
  const teamResponse = await postJSON(app, "/v1/teams", {
    name: "Studio",
    workspace: "Studio",
    deviceID: "mac-owner",
  }, owner.sessionToken);
  expect(teamResponse.status).toBe(200);
  const created = await teamResponse.json() as CreatedTeam;
  const fileSpaceResponse = await postJSON(
    app,
    `/v1/teams/${created.team.id}/workspaces/${created.workspace.id}/file-spaces`,
    { name: "Editorial", deviceID: "mac-owner" },
    created.sessionToken,
  );
  expect(fileSpaceResponse.status).toBe(200);
  const fileSpace = await fileSpaceResponse.json() as { fileSpace: { id: string } };
  return {
    app,
    ownerToken: created.sessionToken,
    teamID: created.team.id,
    workspaceID: created.workspace.id,
    fileSpaceID: fileSpace.fileSpace.id,
  };
}

async function inviteAndAccept(
  app: ReturnType<typeof createApp>,
  ownerToken: string,
  teamID: string,
  email: string,
  deviceID: string,
): Promise<{ sessionToken: string; userID: string }> {
  const inviteResponse = await postJSON(app, `/v1/teams/${teamID}/invites`, { email, defaultAccess: "write" }, ownerToken);
  expect(inviteResponse.status).toBe(200);
  const invite = await inviteResponse.json() as { id: string };
  const member = await signIn(app, email, deviceID);
  const accept = await postJSON(app, `/v1/invites/${invite.id}/accept`, {}, member.sessionToken);
  expect(accept.status).toBe(200);
  const directory = await readDirectory(app, teamID, member.sessionToken);
  return { sessionToken: member.sessionToken, userID: directory.currentUserID };
}

async function readDirectory(app: ReturnType<typeof createApp>, teamID: string, token: string): Promise<Directory> {
  const response = await getJSON(app, `/v1/teams/${teamID}/members`, token);
  expect(response.status).toBe(200);
  return await response.json() as Directory;
}

async function signIn(app: ReturnType<typeof createApp>, email: string, deviceID: string): Promise<{ sessionToken: string }> {
  const loginCodeResponse = await postJSON(app, "/v1/login/code", { email });
  const loginCode = await loginCodeResponse.json() as { devCode: string };
  const loginResponse = await postJSON(app, "/v1/login/verify", { email, code: loginCode.devCode, deviceID });
  expect(loginResponse.status).toBe(200);
  return await loginResponse.json() as { sessionToken: string };
}

async function getJSON(app: ReturnType<typeof createApp>, path: string, token?: string): Promise<Response> {
  return await app.request(path, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
}

async function requestJSON(app: ReturnType<typeof createApp>, method: string, path: string, body: unknown, token?: string): Promise<Response> {
  return await app.request(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function postJSON(app: ReturnType<typeof createApp>, path: string, body: unknown, token?: string): Promise<Response> {
  return await requestJSON(app, "POST", path, body, token);
}
