import type {
  AccessKeySummary,
  BranchSummary,
  CreateAccessKeyInput,
  CreateBranchInput,
  CreateFilespaceInput,
  CreatedAccessKey,
  CancelFilespaceDeletionInput,
  DeleteFilespaceInput,
  CreateWorkspaceInput,
  EncryptionKeyRotation,
  FileVersionsResult,
  InviteMemberInput,
  LandBranchInput,
  LandBranchResult,
  ListFileVersionsInput,
  LoginCodeResult,
  ProductFeatureFlags,
  ProductFilespace,
  ProductFilespaceList,
  ProductSession,
  ProductWorkspace,
  RevertFileVersionInput,
  RevertFileVersionResult,
  SelectFilespaceInput,
  SetMemberAccessInput,
  TeamStorageConfig,
  UpdateTeamStorageInput,
  WorkspaceDirectory,
  WorkspaceInvite,
  WorkspaceRole,
} from "../shared/product-types";
import {
  appConfigForFilespace,
  appConfigIDs,
  mapCreatedFilespace,
  mapCreatedWorkspace,
  mapFilespacesForCurrentConfig,
  mapSessionFromLogin,
  mapTeamState,
  mapWorkspaceDirectory,
  mapWorkspaceInvite,
} from "../shared/product-mappers";
import { emptyWorkspaceDirectory } from "../shared/workspace-directory";
import { folderReconnectNeedsManualRepair, folderServices, runtime } from "./desktop-runtime";
import {
  folderServiceFor,
  removeLocalFileCopies,
  resumeFolderConnectionMonitor,
  stopFolderConnectionMonitor,
  waitForFolderPrepare,
} from "./folder-session";
import { registerHandle, requireSignedInTeam, resolveSpaceItemID } from "./ipc-helpers";
import { registerFolderIpc } from "./ipc-folder";
import { registerPrefsIpc } from "./ipc-prefs";

export function registerIpc(): void {
  registerHandle("supadrive:getFeatureFlags", (): ProductFeatureFlags => ({
    canSignInWithGoogle: runtime.googleAuthService.isConfigured() && runtime.accountService.supportsHostedAuth(),
    showAdvancedSettings: process.env.SUPADRIVE_SHOW_ADVANCED_SETTINGS === "1",
  }));

  registerHandle("supadrive:getSession", async (): Promise<ProductSession> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.sessionToken) {
      return {
        account: stored.accountEmail ? { email: stored.accountEmail } : null,
        signedIn: false,
        canCreateWorkspace: Boolean(stored.userID && !stored.teamID),
      };
    }
    const restored = await runtime.accountService.restoreSession(stored.sessionToken, runtime.deviceID);
    await runtime.sessionStore.setLogin(restored);
    return mapSessionFromLogin(restored);
  });

  registerHandle("supadrive:requestLoginCode", async (_event, email: string): Promise<LoginCodeResult> => {
    await runtime.accountService.ensureStarted();
    const normalized = email.trim().toLowerCase();
    const result = await runtime.accountService.requestLoginCode(normalized);
    return { email: result.email, next: "verifyCode", expiresAt: result.expiresAt };
  });

  registerHandle("supadrive:verifyLoginCode", async (_event, email: string, code: string): Promise<ProductSession> => {
    await runtime.accountService.ensureStarted();
    const login = await runtime.accountService.verifyLoginCode(email.trim().toLowerCase(), code.trim(), runtime.deviceID);
    await runtime.sessionStore.setLogin(login);
    resumeFolderConnectionMonitor();
    return mapSessionFromLogin(login);
  });

  registerHandle("supadrive:signInWithGoogle", async (): Promise<ProductSession> => {
    await runtime.accountService.ensureStarted();
    if (!runtime.accountService.supportsHostedAuth()) {
      throw new Error("Google sign-in requires the hosted Supadrive API.");
    }
    const idToken = await runtime.googleAuthService.signIn();
    const login = await runtime.accountService.signInWithGoogle(idToken, runtime.deviceID);
    await runtime.sessionStore.setLogin(login);
    resumeFolderConnectionMonitor();
    return mapSessionFromLogin(login);
  });

  registerHandle("supadrive:signOut", async (): Promise<ProductSession> => {
    const stored = runtime.sessionStore.get();
    const sessionToken = stored.sessionToken;
    const filespaceIDs = [...new Set([...stored.autoConnectFilespaceIDs, ...folderServices.keys()])];
    stopFolderConnectionMonitor();
    for (const filespaceID of filespaceIDs) {
      folderReconnectNeedsManualRepair.add(filespaceID);
    }
    await waitForFolderPrepare();
    await runtime.sessionStore.clearAutoConnectFilespaces();
    await Promise.all(filespaceIDs.map(async (filespaceID) => {
      try {
        await folderServiceFor(filespaceID).disconnect();
      } catch (error) {
        console.error(`[folder-signout-stop-failed] filespace=${filespaceID}`, error);
      }
    }));
    folderReconnectNeedsManualRepair.clear();
    await removeLocalFileCopies().catch((error) => console.error("[signout-cache-cleanup-failed]", error));
    await runtime.sessionStore.clear();
    if (sessionToken) {
      try {
        await withTimeout(runtime.accountService.revokeSession(sessionToken), sessionRevokeTimeoutMs);
      } catch (error) {
        console.error("[session-revoke-failed]", error);
      }
    }
    return { account: null, signedIn: false };
  });

  registerHandle("supadrive:createWorkspace", async (_event, input: CreateWorkspaceInput): Promise<ProductWorkspace> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.userID || !stored.sessionToken) {
      throw new Error("Create an account before creating a workspace.");
    }
    const created = await runtime.accountService.createWorkspace(input.name.trim(), runtime.deviceID, stored.sessionToken);
    await runtime.sessionStore.setCreatedWorkspace(stored.userID, created);
    return mapCreatedWorkspace(created);
  });

  registerHandle("supadrive:listWorkspaces", async (): Promise<{ workspaces: ProductWorkspace[]; currentWorkspaceID: string | null }> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      return { workspaces: [], currentWorkspaceID: stored.workspaceID };
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const mapped = mapTeamState(state);
    return { workspaces: mapped.workspaces, currentWorkspaceID: stored.workspaceID };
  });

  registerHandle("supadrive:createFilespace", async (_event, input: CreateFilespaceInput): Promise<ProductFilespace> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      throw new Error("Create a workspace before creating a filespace.");
    }
    const trimmedKmsKeyArn = input.kmsKeyArn?.trim();
    const created = await runtime.accountService.createFilespace(
      stored.teamID,
      input.workspaceID,
      input.name.trim(),
      stored.sessionToken,
      runtime.deviceID,
      {
        ...(input.caseSensitive === undefined ? {} : { caseSensitive: input.caseSensitive }),
        ...(input.encryptionMode === undefined ? {} : { encryptionMode: input.encryptionMode }),
        ...(trimmedKmsKeyArn ? { kmsKeyArn: trimmedKmsKeyArn } : {}),
      },
    );
    const ids = appConfigIDs(created.appConfig);
    await runtime.sessionStore.setFilespace(ids.filespaceID ?? created.fileSpace.id, created.appConfig);
    return mapCreatedFilespace(created);
  });

  registerHandle("supadrive:deleteFilespace", async (_event, input: DeleteFilespaceInput): Promise<ProductFilespaceList> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      throw new Error("Sign in before deleting a Space.");
    }
    if (!input?.filespaceID || typeof input.filespaceID !== "string") {
      throw new Error("Choose a Space to delete.");
    }
    if (typeof input.confirmationPhrase !== "string" || typeof input.code !== "string") {
      throw new Error("Confirm this deletion before continuing.");
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const filespace = state.fileSpaces.find((candidate) => candidate.id === input.filespaceID);
    if (!filespace) {
      throw new Error("This Space is no longer available.");
    }
    const wasAutoConnected = stored.autoConnectFilespaceIDs.includes(input.filespaceID);
    folderReconnectNeedsManualRepair.add(input.filespaceID);
    try {
      if (wasAutoConnected) {
        await runtime.sessionStore.removeAutoConnectFilespace(input.filespaceID);
      }
      await runtime.accountService.deleteFilespace(
        stored.teamID,
        filespace.workspaceID,
        input.filespaceID,
        stored.sessionToken,
        { confirmationPhrase: input.confirmationPhrase, code: input.code },
      );
    } catch (error) {
      folderReconnectNeedsManualRepair.delete(input.filespaceID);
      if (wasAutoConnected) {
        await runtime.sessionStore.setAutoConnectFilespace(input.filespaceID);
      }
      throw error;
    }
    await waitForFolderPrepare();
    let disconnectError: unknown;
    try {
      const service = folderServiceFor(input.filespaceID);
      let localStatus: Awaited<ReturnType<typeof service.status>> | null = null;
      try {
        localStatus = await service.status();
      } catch (error) {
        console.warn(`[folder-delete-status-failed] filespace=${input.filespaceID}`, error);
      }
      if (!localStatus || localStatus.state !== "notPrepared") {
        await service.disconnect();
      }
    } catch (error) {
      disconnectError = error;
    } finally {
      folderReconnectNeedsManualRepair.delete(input.filespaceID);
      await runtime.sessionStore.clearFilespace(input.filespaceID);
    }
    if (disconnectError) {
      throw new Error("The Space is scheduled for deletion, but its local folder could not be disconnected. Quit Supadrive to unmount it.", {
        cause: disconnectError,
      });
    }
    folderServices.delete(input.filespaceID);
    const nextState = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const latest = runtime.sessionStore.get();
    const mapped = mapFilespacesForCurrentConfig(nextState, latest.filespaceID, latest.appConfig);
    const knownFilespaceIDs = new Set(mapped.filespaces.map((candidate) => candidate.id));
    const connectedFilespaceIDs: string[] = [];
    for (const filespaceID of latest.autoConnectFilespaceIDs) {
      if (!knownFilespaceIDs.has(filespaceID)) {
        continue;
      }
      const status = await folderServiceFor(filespaceID).status();
      if (status.state === "ready") {
        connectedFilespaceIDs.push(filespaceID);
      }
    }
    return { ...mapped, connectedFilespaceIDs };
  });

  registerHandle("supadrive:cancelFilespaceDeletion", async (_event, input: CancelFilespaceDeletionInput): Promise<ProductFilespaceList> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      throw new Error("Sign in before keeping a Space.");
    }
    if (!input?.filespaceID || typeof input.filespaceID !== "string") {
      throw new Error("Choose a Space to keep.");
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const filespace = state.fileSpaces.find((candidate) => candidate.id === input.filespaceID);
    if (!filespace) {
      throw new Error("This Space is no longer available.");
    }
    await runtime.accountService.cancelFilespaceDeletion(
      stored.teamID,
      filespace.workspaceID,
      input.filespaceID,
      stored.sessionToken,
    );
    const nextState = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const latest = runtime.sessionStore.get();
    const mapped = mapFilespacesForCurrentConfig(nextState, latest.filespaceID, latest.appConfig);
    const knownFilespaceIDs = new Set(mapped.filespaces.map((candidate) => candidate.id));
    const connectedFilespaceIDs: string[] = [];
    for (const filespaceID of latest.autoConnectFilespaceIDs) {
      if (!knownFilespaceIDs.has(filespaceID)) {
        continue;
      }
      const status = await folderServiceFor(filespaceID).status();
      if (status.state === "ready") {
        connectedFilespaceIDs.push(filespaceID);
      }
    }
    return { ...mapped, connectedFilespaceIDs };
  });

  registerHandle("supadrive:selectFilespace", async (_event, input: SelectFilespaceInput): Promise<{ currentFilespaceID: string | null }> => {
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      throw new Error("Sign in before choosing a filespace.");
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const appConfig = appConfigForFilespace(state, input.filespaceID, stored.appConfig);
    if (!appConfig?.fileSpaceID) {
      throw new Error("Supadrive could not load this filespace. Try again.");
    }
    await runtime.sessionStore.setFilespace(appConfig.fileSpaceID, appConfig);
    return { currentFilespaceID: appConfig.fileSpaceID };
  });

  registerHandle("supadrive:listFilespaces", async (): Promise<ProductFilespaceList> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      return { filespaces: [], currentFilespaceID: stored.filespaceID, connectedFilespaceIDs: [] };
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const mapped = mapFilespacesForCurrentConfig(state, stored.filespaceID, stored.appConfig);
    const knownFilespaceIDs = new Set(mapped.filespaces.map((filespace) => filespace.id));
    const connectedFilespaceIDs: string[] = [];
    for (const filespaceID of stored.autoConnectFilespaceIDs) {
      if (!knownFilespaceIDs.has(filespaceID)) {
        continue;
      }
      const status = await folderServiceFor(filespaceID).status();
      if (status.state === "ready") {
        connectedFilespaceIDs.push(filespaceID);
      }
    }
    return { ...mapped, connectedFilespaceIDs };
  });

  registerHandle("supadrive:getWorkspaceDirectory", async (): Promise<WorkspaceDirectory> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      return emptyWorkspaceDirectory;
    }
    const directory = await runtime.accountService.teamDirectory(stored.teamID, stored.sessionToken);
    return mapWorkspaceDirectory(directory);
  });

  registerHandle("supadrive:listPendingInvites", async (): Promise<WorkspaceInvite[]> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.sessionToken) {
      return [];
    }
    const result = await runtime.accountService.pendingInvites(stored.sessionToken);
    return result.invites.map(mapWorkspaceInvite);
  });

  registerHandle("supadrive:inviteMember", async (_event, input: InviteMemberInput): Promise<WorkspaceInvite> => {
    await runtime.accountService.ensureStarted();
    const stored = requireSignedInTeam();
    const invite = await runtime.accountService.createInvite(stored.teamID, input.email.trim(), stored.sessionToken, input.defaultAccess ?? "write");
    return mapWorkspaceInvite(invite);
  });

  registerHandle("supadrive:revokeInvite", async (_event, inviteID: string): Promise<void> => {
    const stored = requireSignedInTeam();
    await runtime.accountService.revokeInvite(stored.teamID, inviteID, stored.sessionToken);
  });

  registerHandle("supadrive:acceptInvite", async (_event, inviteID: string): Promise<ProductWorkspace> => {
    await runtime.accountService.ensureStarted();
    const stored = runtime.sessionStore.get();
    if (!stored.userID || !stored.sessionToken) {
      throw new Error("Sign in before accepting an invite.");
    }
    const accepted = await runtime.accountService.acceptInvite(inviteID, stored.sessionToken);
    await runtime.sessionStore.setCreatedWorkspace(stored.userID, accepted);
    return mapCreatedWorkspace(accepted);
  });

  registerHandle("supadrive:removeMember", async (_event, userID: string): Promise<void> => {
    const stored = requireSignedInTeam();
    await runtime.accountService.removeMember(stored.teamID, userID, stored.sessionToken);
  });

  registerHandle("supadrive:updateMemberRole", async (_event, userID: string, role: WorkspaceRole): Promise<void> => {
    const stored = requireSignedInTeam();
    await runtime.accountService.updateMemberRole(stored.teamID, userID, role, stored.sessionToken);
  });

  registerHandle("supadrive:setMemberAccess", async (_event, input: SetMemberAccessInput): Promise<void> => {
    const stored = requireSignedInTeam();
    await runtime.accountService.setFileSpaceGrant(stored.teamID, input.fileSpaceID, input.userID, input.access, stored.sessionToken);
  });

  async function resolveFilespaceScope(filespaceID: string): Promise<{
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    sessionToken: string;
  }> {
    if (!filespaceID || typeof filespaceID !== "string") {
      throw new Error("Choose a Space first.");
    }
    const stored = runtime.sessionStore.get();
    if (!stored.teamID || !stored.sessionToken) {
      throw new Error("Sign in before managing this Space.");
    }
    if (stored.filespaceID === filespaceID && (stored.appConfig?.workspaceID ?? stored.workspaceID)) {
      return {
        teamID: stored.teamID,
        workspaceID: (stored.appConfig?.workspaceID ?? stored.workspaceID)!,
        fileSpaceID: filespaceID,
        sessionToken: stored.sessionToken,
      };
    }
    const state = await runtime.accountService.teamState(stored.teamID, stored.sessionToken);
    const filespace = state.fileSpaces.find((candidate) => candidate.id === filespaceID);
    if (!filespace) {
      throw new Error("This Space is no longer available.");
    }
    return {
      teamID: stored.teamID,
      workspaceID: filespace.workspaceID,
      fileSpaceID: filespace.id,
      sessionToken: stored.sessionToken,
    };
  }

  registerHandle("supadrive:listAccessKeys", async (_event, filespaceID: string): Promise<AccessKeySummary[]> => {
    const scope = await resolveFilespaceScope(filespaceID);
    const result = await runtime.accountService.listAccessKeys(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      scope.sessionToken,
    );
    return result.keys;
  });

  registerHandle("supadrive:createAccessKey", async (_event, input: CreateAccessKeyInput): Promise<CreatedAccessKey> => {
    const name = input?.name?.trim();
    if (!name) {
      throw new Error("Enter a name for the access key.");
    }
    const scope = await resolveFilespaceScope(input.filespaceID);
    const branchID = input.branchID?.trim();
    return runtime.accountService.createAccessKey(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      {
        name,
        access: input.access,
        ...(branchID ? { branchID } : {}),
        ...(input.expiresInSeconds === undefined ? {} : { expiresInSeconds: input.expiresInSeconds }),
      },
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:revokeAccessKey", async (_event, filespaceID: string, keyID: string): Promise<void> => {
    if (!keyID || typeof keyID !== "string") {
      throw new Error("Choose an access key to revoke.");
    }
    const scope = await resolveFilespaceScope(filespaceID);
    await runtime.accountService.revokeAccessKey(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      keyID,
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:listBranches", async (_event, filespaceID: string): Promise<BranchSummary[]> => {
    const scope = await resolveFilespaceScope(filespaceID);
    const result = await runtime.accountService.listBranches(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      scope.sessionToken,
    );
    return result.branches;
  });

  registerHandle("supadrive:createBranch", async (_event, input: CreateBranchInput): Promise<BranchSummary> => {
    const name = input?.name?.trim();
    if (!name) {
      throw new Error("Enter a branch name.");
    }
    const scope = await resolveFilespaceScope(input.filespaceID);
    const fromBranch = input.fromBranch?.trim();
    return runtime.accountService.createBranch(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      { name, ...(fromBranch ? { fromBranch } : {}) },
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:landBranch", async (_event, input: LandBranchInput): Promise<LandBranchResult> => {
    if (!input?.branchID || typeof input.branchID !== "string") {
      throw new Error("Choose a branch to land.");
    }
    const scope = await resolveFilespaceScope(input.filespaceID);
    const targetBranch = input.targetBranch?.trim();
    return runtime.accountService.landBranch(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      input.branchID,
      {
        ...(targetBranch ? { targetBranch } : {}),
        ...(input.strategy ? { strategy: input.strategy } : {}),
      },
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:deleteBranch", async (_event, filespaceID: string, branchID: string): Promise<void> => {
    if (!branchID || typeof branchID !== "string") {
      throw new Error("Choose a branch to delete.");
    }
    const scope = await resolveFilespaceScope(filespaceID);
    await runtime.accountService.deleteBranch(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      branchID,
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:listFileVersions", async (_event, input: ListFileVersionsInput): Promise<FileVersionsResult> => {
    if (!input?.itemID || typeof input.itemID !== "string") {
      throw new Error("Choose a file to inspect.");
    }
    const scope = await resolveFilespaceScope(input.filespaceID);
    const itemID = input.itemID.startsWith("/") ? await resolveSpaceItemID(scope, input.itemID) : input.itemID;
    const branch = input.branch?.trim();
    const response = await runtime.accountService.listFileVersions(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      itemID,
      scope.sessionToken,
      {
        ...(branch ? { branch } : {}),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      },
    );
    return {
      itemID: response.itemID,
      branchID: response.branchID,
      versions: response.versions.map(({ parentItemID: _parentItemID, ...entry }) => entry),
    };
  });

  registerHandle("supadrive:revertFileVersion", async (_event, input: RevertFileVersionInput): Promise<RevertFileVersionResult> => {
    if (!input?.itemID || typeof input.itemID !== "string") {
      throw new Error("Choose a file to revert.");
    }
    if (!Number.isInteger(input.version) || input.version < 1) {
      throw new Error("Choose a valid version number.");
    }
    const scope = await resolveFilespaceScope(input.filespaceID);
    const itemID = input.itemID.startsWith("/") ? await resolveSpaceItemID(scope, input.itemID) : input.itemID;
    const branch = input.branch?.trim();
    const result = await runtime.accountService.revertFileVersion(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      itemID,
      { version: input.version, ...(branch ? { branch } : {}) },
      scope.sessionToken,
    );
    return {
      status: result.status,
      revision: result.revision,
      itemID: result.item.id,
      ...(result.item.version === undefined ? {} : { version: result.item.version }),
    };
  });

  registerHandle("supadrive:rotate-encryption-key", async (_event, filespaceID: string): Promise<EncryptionKeyRotation> => {
    const scope = await resolveFilespaceScope(filespaceID);
    return runtime.accountService.rotateFileSpaceEncryptionKey(
      scope.teamID,
      scope.workspaceID,
      scope.fileSpaceID,
      scope.sessionToken,
    );
  });

  registerHandle("supadrive:getTeamStorage", async (): Promise<TeamStorageConfig> => {
    const stored = requireSignedInTeam("Sign in before viewing storage settings.");
    return runtime.accountService.getTeamStorage(stored.teamID, stored.sessionToken);
  });

  registerHandle("supadrive:updateTeamStorage", async (_event, input: UpdateTeamStorageInput): Promise<TeamStorageConfig> => {
    const stored = requireSignedInTeam("Sign in before updating storage settings.");
    const bucket = input?.bucket?.trim();
    const region = input?.region?.trim();
    if (!bucket || !region) {
      throw new Error("Bucket and region are required.");
    }
    const endpointURL = input.endpointURL?.trim();
    const prefix = input.prefix?.trim();
    const accessKeyID = input.accessKeyID?.trim();
    const secretAccessKey = input.secretAccessKey?.trim();
    const iamRoleArn = input.iamRoleArn?.trim();
    const kmsKeyArn = input.kmsKeyArn?.trim();
    return runtime.accountService.updateTeamStorage(
      stored.teamID,
      {
        bucket,
        region,
        ...(endpointURL ? { endpointURL } : {}),
        ...(prefix !== undefined ? { prefix: prefix || "tenants" } : {}),
        ...(accessKeyID ? { accessKeyID } : {}),
        ...(secretAccessKey ? { secretAccessKey } : {}),
        ...(iamRoleArn ? { iamRoleArn } : {}),
        ...(kmsKeyArn ? { kmsKeyArn } : {}),
      },
      stored.sessionToken,
    );
  });

  registerHandle("supadrive:resetTeamStorage", async (): Promise<TeamStorageConfig> => {
    const stored = requireSignedInTeam("Sign in before resetting storage settings.");
    return runtime.accountService.resetTeamStorage(stored.teamID, stored.sessionToken);
  });
  registerFolderIpc();
  registerPrefsIpc();
}

const sessionRevokeTimeoutMs = 5_000;

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Session revocation timed out.")), timeoutMs);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
