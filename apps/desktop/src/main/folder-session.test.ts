import { beforeEach, describe, expect, it, vi } from "vitest";

const { folderService, folderServices, folderReconnectNeedsManualRepair, runtime } = vi.hoisted(() => ({
  folderService: {
    disconnect: vi.fn(),
    prepare: vi.fn(),
    status: vi.fn(),
  },
  folderServices: new Map<string, unknown>(),
  folderReconnectNeedsManualRepair: new Set<string>(),
  runtime: {
    accountService: { apiBaseURL: vi.fn(() => "https://api.supadrive.test"), teamState: vi.fn() },
    folderDataRoot: "/data",
    folderReconnectStopped: false,
    folderReconnectTimer: null as ReturnType<typeof setInterval> | null,
    legacyFolderService: null,
    prepareSupadriveFolderPromise: null as Promise<unknown> | null,
    preferencesStore: { get: vi.fn(() => ({ cacheSizeGiB: 1, cacheLocation: "", downloadLimitMbps: 0, uploadLimitMbps: 0 })) },
    sessionStore: {
      clearAutoConnectFilespaces: vi.fn(),
      get: vi.fn(() => ({
        autoConnectFilespaceIDs: ["space-1"],
        sessionToken: "session-token",
        teamID: "team-1",
        appConfig: null,
      })),
    },
  },
}));

vi.mock("./desktop-runtime", () => ({
  folderReconnectNeedsManualRepair,
  folderServices,
  repoRoot: "/repo",
  runtime,
}));
vi.mock("./folder-service", () => ({
  FolderService: function MockFolderService() {
    return folderService;
  },
}));

import {
  maintainConnectedFolders,
  stopConnectedFoldersForQuit,
} from "./folder-session";

describe("folder reconnect lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    folderServices.clear();
    folderReconnectNeedsManualRepair.clear();
    runtime.folderReconnectStopped = false;
    runtime.folderReconnectTimer = null;
    runtime.prepareSupadriveFolderPromise = null;
    runtime.sessionStore.get.mockReturnValue({
      autoConnectFilespaceIDs: ["space-1"],
      sessionToken: "session-token",
      teamID: "team-1",
      appConfig: null,
    });
  });

  it("does not prepare a folder after shutdown begins during status inspection", async () => {
    let releaseStatus!: (status: { state: "notPrepared" }) => void;
    folderService.status.mockImplementationOnce(() => new Promise((resolve) => {
      releaseStatus = resolve;
    }));

    const maintenance = maintainConnectedFolders();
    runtime.folderReconnectStopped = true;
    releaseStatus({ state: "notPrepared" });
    await maintenance;

    expect(folderService.prepare).not.toHaveBeenCalled();
  });

  it("skips a monitor tick while the previous one is still inspecting status", async () => {
    let releaseStatus!: (status: { state: "ready" }) => void;
    folderService.status.mockImplementationOnce(() => new Promise((resolve) => {
      releaseStatus = resolve;
    }));

    const first = maintainConnectedFolders();
    await maintainConnectedFolders();
    expect(folderService.status).toHaveBeenCalledTimes(1);

    releaseStatus({ state: "ready" });
    await first;
    expect(folderService.prepare).not.toHaveBeenCalled();
  });

  it("does not prepare a Space deleted while status was pending", async () => {
    let currentSession = {
      autoConnectFilespaceIDs: ["space-1"],
      sessionToken: "session-token",
      teamID: "team-1",
      appConfig: null,
    };
    runtime.sessionStore.get.mockImplementation(() => currentSession);
    let releaseStatus!: (status: { state: "notPrepared" }) => void;
    folderService.status.mockImplementationOnce(() => new Promise((resolve) => {
      releaseStatus = resolve;
    }));

    const maintenance = maintainConnectedFolders();
    await Promise.resolve();
    currentSession = { ...currentSession, autoConnectFilespaceIDs: [] };
    folderReconnectNeedsManualRepair.clear();
    releaseStatus({ state: "notPrepared" });
    await maintenance;

    expect(runtime.accountService.teamState).not.toHaveBeenCalled();
    expect(folderService.prepare).not.toHaveBeenCalled();
  });

  it("does not prepare with an old token after sign-out and sign-in while team state was pending", async () => {
    let currentSession = {
      autoConnectFilespaceIDs: ["space-1"],
      sessionToken: "session-token",
      teamID: "team-1",
      appConfig: null,
    };
    runtime.sessionStore.get.mockImplementation(() => currentSession);
    folderService.status.mockResolvedValueOnce({ state: "notPrepared" });
    let releaseTeamState!: (state: unknown) => void;
    runtime.accountService.teamState.mockImplementationOnce(() => new Promise((resolve) => {
      releaseTeamState = resolve;
    }));

    const maintenance = maintainConnectedFolders();
    await Promise.resolve();
    await Promise.resolve();
    currentSession = { ...currentSession, sessionToken: "new-session-token" };
    releaseTeamState({});
    await maintenance;

    expect(folderService.prepare).not.toHaveBeenCalled();
  });

  it("does not respawn a helper when its identity cannot be verified", async () => {
    folderService.status.mockResolvedValueOnce({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });

    await maintainConnectedFolders();

    expect(folderService.prepare).not.toHaveBeenCalled();
    expect(folderReconnectNeedsManualRepair.has("space-1")).toBe(true);
  });

  it("marks a resolved identity failure for manual repair", async () => {
    folderService.status.mockResolvedValueOnce({ state: "notPrepared" });
    runtime.accountService.teamState.mockResolvedValueOnce({
      fileSpaces: [{
        id: "space-1",
        appConfig: {
          fileSpaceID: "space-1",
          bucket: "bucket",
          region: "region",
          controlKey: "control",
          priorityKey: "priority",
        },
      }],
    });
    folderService.prepare.mockResolvedValueOnce({
      state: "error",
      message: "Supadrive for Windows could not verify its folder component identity.",
    });

    await maintainConnectedFolders();

    expect(folderService.prepare).toHaveBeenCalledOnce();
    expect(folderReconnectNeedsManualRepair.has("space-1")).toBe(true);
  });

  it("waits for an in-flight prepare before stopping helpers on quit", async () => {
    let releasePrepare!: () => void;
    runtime.prepareSupadriveFolderPromise = new Promise<void>((resolve) => {
      releasePrepare = resolve;
    });
    runtime.folderReconnectTimer = setInterval(() => undefined, 10_000);

    const stopping = stopConnectedFoldersForQuit();
    await Promise.resolve();
    expect(folderService.disconnect).not.toHaveBeenCalled();

    releasePrepare();
    await stopping;
    expect(folderService.disconnect).toHaveBeenCalledWith();
    expect(runtime.sessionStore.clearAutoConnectFilespaces).toHaveBeenCalledOnce();
  });
});
