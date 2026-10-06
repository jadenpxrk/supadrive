import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

import { SessionStore, type StoredDesktopSession } from "./session-store";
import type { KeychainStore } from "./keychain-store";

class FakeKeychainStore implements KeychainStore {
  readonly values = new Map<string, string>();

  async get(service: string, account: string): Promise<string | null> {
    return this.values.get(`${service}:${account}`) ?? null;
  }

  async set(service: string, account: string, value: string): Promise<void> {
    this.values.set(`${service}:${account}`, value);
  }

  async delete(service: string, account: string): Promise<void> {
    this.values.delete(`${service}:${account}`);
  }
}

describe("SessionStore", () => {
  it("writes only redacted session state to disk", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);

    await store.save(session());

    const raw = await readFile(join(userData, "DesktopSession.json"), "utf8");
    expect(raw).not.toContain("SESSION_TOKEN");
    expect(raw).not.toContain("supadrive-control.json");
    expect(raw).not.toContain("supadrive-priority.json");
    expect(raw).not.toContain("supadrive-bucket");
    expect(JSON.parse(raw)).toMatchObject({
      accountEmail: "person@example.com",
      appConfig: {
        accountEmail: "person@example.com",
        workspace: "Workspace",
        fileSpace: "Projects",
      },
    });
    expect(keychain.values.get("com.supadrive.account-session:mac-supadrive.sessionToken")).toBe("SESSION_TOKEN");
    expect(keychain.values.get("com.supadrive.object-storage:device-1.controlKey")).toBe("supadrive-control.json");
  });

  it("migrates legacy JSON secrets into keychain and rewrites redacted JSON", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    await mkdir(userData, { recursive: true });
    await writeFile(join(userData, "DesktopSession.json"), JSON.stringify(session(), null, 2));

    const store = new SessionStore(userData, "mac-supadrive", keychain);
    const loaded = await store.load();

    expect(loaded.sessionToken).toBe("SESSION_TOKEN");
    expect(loaded.appConfig?.bucket).toBe("supadrive-bucket");
    expect(keychain.values.get("com.supadrive.account-session:mac-supadrive.sessionToken")).toBe("SESSION_TOKEN");
    expect(keychain.values.get("com.supadrive.object-storage:device-1.bucket")).toBe("supadrive-bucket");

    const raw = await readFile(join(userData, "DesktopSession.json"), "utf8");
    expect(raw).not.toContain("SESSION_TOKEN");
    expect(raw).not.toContain("supadrive-bucket");
  });

  it("keeps local filespace config when restored login only has workspace config", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save(session());

    await store.setLogin({
      user: { id: "user-1", email: "person@example.com" },
      sessionToken: "NEW_SESSION_TOKEN",
      sessionExpiresAt: "2026-06-10T00:00:00Z",
      teams: [{
        team: { id: "team-1", name: "Team" },
        workspace: { id: "workspace-1", teamID: "team-1", name: "Workspace" },
        appConfig: {
          accountEmail: "person@example.com",
          tenantID: "team-1",
          workspaceID: "workspace-1",
          workspace: "Workspace",
          deviceID: "new-device",
        },
      }],
    });

    expect(store.get().filespaceID).toBe("filespace-1");
    expect(store.get().appConfig?.fileSpaceID).toBe("filespace-1");
    expect(store.get().appConfig?.deviceID).toBe("new-device");
    expect(store.get().sessionToken).toBe("NEW_SESSION_TOKEN");
  });

  it("keeps local filespace config for the matching workspace after login restore", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save(session());

    await store.setLogin({
      user: { id: "user-1", email: "person@example.com" },
      sessionToken: "NEW_SESSION_TOKEN",
      sessionExpiresAt: "2026-06-10T00:00:00Z",
      teams: [
        {
          team: { id: "other-team", name: "Other" },
          workspace: { id: "other-workspace", teamID: "other-team", name: "Other" },
          appConfig: {
            accountEmail: "person@example.com",
            tenantID: "other-team",
            workspaceID: "other-workspace",
            workspace: "Other",
          },
        },
        {
          team: { id: "team-1", name: "Team" },
          workspace: { id: "workspace-1", teamID: "team-1", name: "Workspace" },
          appConfig: {
            accountEmail: "person@example.com",
            tenantID: "team-1",
            workspaceID: "workspace-1",
            workspace: "Workspace",
          },
        },
      ],
    });

    expect(store.get().teamID).toBe("team-1");
    expect(store.get().workspaceID).toBe("workspace-1");
    expect(store.get().filespaceID).toBe("filespace-1");
    expect(store.get().appConfig?.fileSpaceID).toBe("filespace-1");
  });

  it("updates the selected workspace when changing filespaces", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save(session());

    await store.setFilespace("filespace-2", {
      ...session().appConfig!,
      workspaceID: "workspace-2",
      workspace: "Other workspace",
      fileSpaceID: "filespace-2",
      fileSpace: "Other filespace",
    });

    expect(store.get()).toMatchObject({
      teamID: "team-1",
      workspaceID: "workspace-2",
      filespaceID: "filespace-2",
      appConfig: {
        workspace: "Other workspace",
        fileSpace: "Other filespace",
      },
    });
  });

  it("keeps every connected filespace when selection changes", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save(session());

    await store.setAutoConnectFilespace("filespace-1");
    await store.setAutoConnectFilespace("filespace-2");
    expect(store.get().autoConnectFilespaceIDs).toEqual(["filespace-1", "filespace-2"]);

    await store.setFilespace("filespace-2", {
      ...session().appConfig!,
      fileSpaceID: "filespace-2",
      fileSpace: "Other filespace",
    });
    expect(store.get().autoConnectFilespaceIDs).toEqual(["filespace-1", "filespace-2"]);

    await store.removeAutoConnectFilespace("filespace-1");
    expect(store.get().autoConnectFilespaceIDs).toEqual(["filespace-2"]);
  });

  it("clears the selected filespace after it is deleted", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const store = new SessionStore(userData, "mac-supadrive", new FakeKeychainStore());
    await store.save(session());
    await store.setAutoConnectFilespace("filespace-1");

    await store.clearFilespace("filespace-1");

    expect(store.get()).toMatchObject({
      filespaceID: null,
      autoConnectFilespaceIDs: [],
      appConfig: { fileSpaceID: undefined, fileSpace: undefined },
    });
  });

  it("does not restore auto-connect filespaces after a process restart", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save({
      ...session(),
      autoConnectFilespaceIDs: ["filespace-1", "filespace-2"],
    });

    const restored = new SessionStore(userData, "mac-supadrive", keychain);
    const loaded = await restored.load();

    expect(loaded.autoConnectFilespaceIDs).toEqual([]);
    expect(JSON.parse(await readFile(join(userData, "DesktopSession.json"), "utf8"))).toMatchObject({
      autoConnectFilespaceIDs: [],
    });
  });

  it("clears auto-connect filespaces", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const store = new SessionStore(userData, "mac-supadrive", new FakeKeychainStore());
    await store.save(session());
    await store.setAutoConnectFilespace("filespace-1");

    await store.clearAutoConnectFilespaces();

    expect(store.get().autoConnectFilespaceIDs).toEqual([]);
  });

  it("clears session state and stored secrets", async () => {
    const userData = await mkdtemp(join(tmpdir(), "supadrive-session-"));
    const keychain = new FakeKeychainStore();
    const store = new SessionStore(userData, "mac-supadrive", keychain);
    await store.save(session());

    await store.clear();

    expect(store.get().accountEmail).toBe("");
    expect(store.get().sessionToken).toBeNull();
    expect(store.get().appConfig).toBeNull();
    expect(keychain.values.size).toBe(0);
  });
});

function session(): StoredDesktopSession {
  return {
    accountEmail: "person@example.com",
    userID: "user-1",
    sessionToken: "SESSION_TOKEN",
    sessionExpiresAt: "2026-06-09T00:00:00Z",
    teamID: "team-1",
    workspaceID: "workspace-1",
    filespaceID: "filespace-1",
    autoConnectFilespaceIDs: [],
    firstLocalFileName: "clip.mov",
    appConfig: {
      accountEmail: "person@example.com",
      tenantID: "team-1",
      workspaceID: "workspace-1",
      workspace: "Workspace",
      fileSpaceID: "filespace-1",
      fileSpace: "Projects",
      deviceID: "device-1",
      bucket: "supadrive-bucket",
      region: "us-east-1",
      endpointURL: "https://storage.example.com",
      controlKey: "supadrive-control.json",
      priorityKey: "supadrive-priority.json",
      objectPrefix: "objects/workspace-1",
    },
  };
}
