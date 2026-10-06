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
        deleteFilespace: vi.fn(),
        ensureStarted: vi.fn(),
        revokeSession: vi.fn(),
        restoreSession: vi.fn(),
        teamState: vi.fn(),
      },
      sessionStore: {
        get: vi.fn(() => ({
          teamID: "team", sessionToken: "test-session", filespaceID: null as string | null,
          appConfig: null, autoConnectFilespaceIDs: [] as string[],
        })),
        clear: vi.fn(),
        clearAutoConnectFilespaces: vi.fn(),
        clearFilespace: vi.fn(),
        removeAutoConnectFilespace: vi.fn(),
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
vi.mock("./ipc-helpers", () => ({
  registerHandle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler),
}));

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
});
