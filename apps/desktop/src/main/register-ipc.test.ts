import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  folderService,
  folderServiceFor,
  handlers,
  resumeFolderConnectionMonitor,
  runtime,
  stopFolderConnectionMonitor,
  waitForFolderPrepare,
} = vi.hoisted(() => {
  const folderService = { disconnect: vi.fn(), status: vi.fn() };
  return {
    folderService,
    folderServiceFor: vi.fn(() => folderService),
    handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
    resumeFolderConnectionMonitor: vi.fn(),
    stopFolderConnectionMonitor: vi.fn(),
    waitForFolderPrepare: vi.fn(),
    runtime: {
      deviceID: "test-device",
      accountService: {
        createAccessKey: vi.fn(),
        createBranch: vi.fn(),
        createFilespace: vi.fn(),
        deleteBranch: vi.fn(),
        deleteFilespace: vi.fn(),
        ensureStarted: vi.fn(),
        fileSpaceItems: vi.fn(),
        getTeamStorage: vi.fn(),
        landBranch: vi.fn(),
        listAccessKeys: vi.fn(),
        listBranches: vi.fn(),
        listFileVersions: vi.fn(),
        resetTeamStorage: vi.fn(),
        revokeAccessKey: vi.fn(),
        revokeSession: vi.fn(),
        restoreSession: vi.fn(),
        revertFileVersion: vi.fn(),
        rotateFileSpaceEncryptionKey: vi.fn(),
        teamState: vi.fn(),
        updateTeamStorage: vi.fn(),
      },
      sessionStore: {
        get: vi.fn((): {
          teamID: string;
          sessionToken: string;
          workspaceID?: string | null;
          filespaceID: string | null;
          appConfig: { workspaceID?: string } | null;
          autoConnectFilespaceIDs: string[];
        } => ({
          teamID: "team", sessionToken: "test-session", workspaceID: null, filespaceID: null,
          appConfig: null, autoConnectFilespaceIDs: [],
        })),
        clear: vi.fn(),
        clearAutoConnectFilespaces: vi.fn(),
        clearFilespace: vi.fn(),
        removeAutoConnectFilespace: vi.fn(),
        setFilespace: vi.fn(),
        setLogin: vi.fn(),
        setAutoConnectFilespace: vi.fn(),
      },
    },
  };
});

vi.mock("./desktop-runtime", () => ({ folderReconnectNeedsManualRepair: new Set<string>(), folderServices: new Map(), runtime }));
vi.mock("./folder-session", () => ({
  folderServiceFor,
  removeLocalFileCopies: vi.fn(async () => undefined),
  resumeFolderConnectionMonitor,
  stopFolderConnectionMonitor,
  waitForFolderPrepare,
}));
vi.mock("./ipc-folder", () => ({ registerFolderIpc: vi.fn() }));
vi.mock("./ipc-prefs", () => ({ registerPrefsIpc: vi.fn() }));
vi.mock("./ipc-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ipc-helpers")>();
  return {
    ...actual,
    registerHandle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler),
  };
});

import { AccountServiceRequestError } from "./account-service";
import { registerIpc } from "./register-ipc";

describe("account loading failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runtime.accountService.revokeSession.mockResolvedValue(undefined);
    registerIpc();
  });

  it.each(["supadrive:getSession", "supadrive:listWorkspaces", "supadrive:listFilespaces"])(
    "%s preserves the session and reports a temporary failure",
    async (channel) => {
      const error = new AccountServiceRequestError("temporarily unavailable", 503);
      runtime.accountService.restoreSession.mockRejectedValue(error);
      runtime.accountService.teamState.mockRejectedValue(error);
      await expect(handlers.get(channel)!()).rejects.toBe(error);
      expect(runtime.sessionStore.clear).not.toHaveBeenCalled();
      expect(runtime.sessionStore.setLogin).not.toHaveBeenCalled();
    },
  );

  it.each(["supadrive:getSession", "supadrive:listWorkspaces", "supadrive:listFilespaces"])(
    "%s reports expiration instead of replacing loaded data with an empty account",
    async (channel) => {
      const error = new AccountServiceRequestError("authentication failed", 401);
      runtime.accountService.restoreSession.mockRejectedValue(error);
      runtime.accountService.teamState.mockRejectedValue(error);
      await expect(handlers.get(channel)!()).rejects.toThrow("Supadrive account request failed (401)");
      expect(runtime.sessionStore.clear).not.toHaveBeenCalled();
    },
  );

  it("disconnects and forgets a Space after deletion is scheduled", async () => {
    runtime.accountService.teamState
      .mockResolvedValueOnce({ fileSpaces: [{ id: "space-1", workspaceID: "workspace-1" }] })
      .mockResolvedValueOnce({ fileSpaces: [] });
    runtime.sessionStore.get.mockReturnValue({
      teamID: "team", sessionToken: "test-session", filespaceID: "space-1", appConfig: null,
      autoConnectFilespaceIDs: ["space-1"],
    });
    folderService.disconnect.mockResolvedValue({ state: "disconnected" });

    await handlers.get("supadrive:deleteFilespace")!(undefined, {
      filespaceID: "space-1", confirmationPhrase: "delete space", code: "123456",
    });

    expect(runtime.accountService.deleteFilespace).toHaveBeenCalledWith(
      "team", "workspace-1", "space-1", "test-session",
      { confirmationPhrase: "delete space", code: "123456" },
    );
    expect(runtime.sessionStore.removeAutoConnectFilespace).toHaveBeenCalledWith("space-1");
    expect(runtime.sessionStore.removeAutoConnectFilespace.mock.invocationCallOrder[0])
      .toBeLessThan(runtime.accountService.deleteFilespace.mock.invocationCallOrder[0]);
    expect(folderService.disconnect).toHaveBeenCalledOnce();
    expect(runtime.sessionStore.clearFilespace).toHaveBeenCalledWith("space-1");
  });

  it("revokes the server session and disconnects folders on sign out", async () => {
    runtime.sessionStore.get.mockReturnValue({
      teamID: "team", sessionToken: "test-session", filespaceID: null, appConfig: null,
      autoConnectFilespaceIDs: ["space-1"],
    });
    folderService.disconnect.mockResolvedValue({ state: "disconnected" });

    await handlers.get("supadrive:signOut")!();

    expect(folderServiceFor).toHaveBeenCalledWith("space-1");
    expect(folderService.disconnect).toHaveBeenCalledOnce();
    expect(runtime.accountService.revokeSession).toHaveBeenCalledWith("test-session");
    expect(runtime.sessionStore.clear).toHaveBeenCalledOnce();
    expect(runtime.sessionStore.clear.mock.invocationCallOrder[0])
      .toBeLessThan(runtime.accountService.revokeSession.mock.invocationCallOrder[0]);
  });

  it("waits for a prepare to finish before clearing reconnect state on sign out", async () => {
    runtime.sessionStore.get.mockReturnValue({
      teamID: "team", sessionToken: "test-session", filespaceID: null, appConfig: null,
      autoConnectFilespaceIDs: ["space-1"],
    });
    folderService.disconnect.mockResolvedValue({ state: "disconnected" });
    let releasePrepare!: () => void;
    waitForFolderPrepare.mockImplementationOnce(() => new Promise<void>((resolve) => {
      releasePrepare = resolve;
    }));

    const signOut = handlers.get("supadrive:signOut")!();
    await Promise.resolve();
    expect(stopFolderConnectionMonitor).toHaveBeenCalledOnce();
    expect(runtime.sessionStore.clearAutoConnectFilespaces).not.toHaveBeenCalled();
    expect(folderService.disconnect).not.toHaveBeenCalled();

    releasePrepare();
    await signOut;
    expect(runtime.sessionStore.clearAutoConnectFilespaces).toHaveBeenCalledOnce();
    expect(folderService.disconnect).toHaveBeenCalledOnce();
    expect(runtime.sessionStore.clearAutoConnectFilespaces.mock.invocationCallOrder[0])
      .toBeLessThan(folderService.disconnect.mock.invocationCallOrder[0]);
  });

  it("forwards access key, branch, version, encryption, and storage IPC handlers", async () => {
    runtime.sessionStore.get.mockReturnValue({
      teamID: "team-1",
      sessionToken: "tok",
      workspaceID: "ws-1",
      filespaceID: "sp-1",
      appConfig: { workspaceID: "ws-1" },
      autoConnectFilespaceIDs: [],
    });
    runtime.accountService.listAccessKeys.mockResolvedValue({ keys: [{ id: "key-1" }] });
    runtime.accountService.createAccessKey.mockResolvedValue({ id: "key-1", secret: "sk_live_123" });
    runtime.accountService.listBranches.mockResolvedValue({ branches: [{ id: "main" }] });
    runtime.accountService.createBranch.mockResolvedValue({ id: "feat" });
    runtime.accountService.landBranch.mockResolvedValue({ landed: true, revision: 5, appliedCount: 1, targetBranchID: "main", sourceBranchID: "feat" });
    runtime.accountService.fileSpaceItems.mockResolvedValue({
      revision: 3,
      items: [
        { id: "dir-1", parentItemID: null, kind: "folder", name: "docs" },
        { id: "item-uuid", parentItemID: "dir-1", kind: "file", name: "spec.md", version: 2 },
      ],
    });
    runtime.accountService.listFileVersions.mockResolvedValue({
      itemID: "item-uuid",
      branchID: "main",
      versions: [{ id: "v1", fileSpaceID: "sp-1", branchID: "main", itemID: "item-uuid", version: 1, revision: 1, name: "spec.md", parentItemID: "dir-1", kind: "file", sizeBytes: 10, createdAt: "2026-01-01T00:00:00Z" }],
    });
    runtime.accountService.revertFileVersion.mockResolvedValue({
      status: "committed",
      revision: 4,
      item: { id: "item-uuid", version: 3 },
    });
    runtime.accountService.rotateFileSpaceEncryptionKey.mockResolvedValue({
      fileSpaceID: "sp-1",
      encryptionMode: "managed_kms",
      kmsKeyArn: null,
      dekVersion: 2,
    });
    runtime.accountService.getTeamStorage.mockResolvedValue({ teamID: "team-1", isCustom: false });
    runtime.accountService.updateTeamStorage.mockResolvedValue({ teamID: "team-1", isCustom: true });
    runtime.accountService.resetTeamStorage.mockResolvedValue({ teamID: "team-1", isCustom: false });

    await expect(handlers.get("supadrive:listAccessKeys")!(undefined, "sp-1")).resolves.toEqual([{ id: "key-1" }]);
    await expect(handlers.get("supadrive:createAccessKey")!(undefined, { filespaceID: "sp-1", name: " ci ", access: "write" }))
      .resolves.toEqual({ id: "key-1", secret: "sk_live_123" });
    await handlers.get("supadrive:revokeAccessKey")!(undefined, "sp-1", "key-1");
    expect(runtime.accountService.revokeAccessKey).toHaveBeenCalledWith("team-1", "ws-1", "sp-1", "key-1", "tok");

    await expect(handlers.get("supadrive:listBranches")!(undefined, "sp-1")).resolves.toEqual([{ id: "main" }]);
    await expect(handlers.get("supadrive:createBranch")!(undefined, { filespaceID: "sp-1", name: "feat", fromBranch: "main" }))
      .resolves.toEqual({ id: "feat" });
    await expect(handlers.get("supadrive:landBranch")!(undefined, { filespaceID: "sp-1", branchID: "feat", strategy: "fail" }))
      .resolves.toMatchObject({ landed: true });
    await handlers.get("supadrive:deleteBranch")!(undefined, "sp-1", "feat");
    expect(runtime.accountService.deleteBranch).toHaveBeenCalledWith("team-1", "ws-1", "sp-1", "feat", "tok");

    const versions = await handlers.get("supadrive:listFileVersions")!(undefined, { filespaceID: "sp-1", itemID: "/docs/spec.md" });
    expect(runtime.accountService.listFileVersions).toHaveBeenCalledWith("team-1", "ws-1", "sp-1", "item-uuid", "tok", {});
    expect(versions).toMatchObject({ itemID: "item-uuid", branchID: "main" });

    const reverted = await handlers.get("supadrive:revertFileVersion")!(undefined, { filespaceID: "sp-1", itemID: "/docs/spec.md", version: 1 });
    expect(runtime.accountService.revertFileVersion).toHaveBeenCalledWith("team-1", "ws-1", "sp-1", "item-uuid", { version: 1 }, "tok");
    expect(reverted).toEqual({ status: "committed", revision: 4, itemID: "item-uuid", version: 3 });

    await expect(handlers.get("supadrive:rotate-encryption-key")!(undefined, "sp-1"))
      .resolves.toEqual({ fileSpaceID: "sp-1", encryptionMode: "managed_kms", kmsKeyArn: null, dekVersion: 2 });
    expect(runtime.accountService.rotateFileSpaceEncryptionKey).toHaveBeenCalledWith("team-1", "ws-1", "sp-1", "tok");

    await expect(handlers.get("supadrive:getTeamStorage")!(undefined)).resolves.toEqual({ teamID: "team-1", isCustom: false });
    await expect(handlers.get("supadrive:updateTeamStorage")!(undefined, { bucket: "b", region: "us-east-1", iamRoleArn: "arn:aws:iam::1:role/r" }))
      .resolves.toEqual({ teamID: "team-1", isCustom: true });
    await expect(handlers.get("supadrive:resetTeamStorage")!(undefined)).resolves.toEqual({ teamID: "team-1", isCustom: false });
  });
});
