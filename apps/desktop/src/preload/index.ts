import { contextBridge, ipcRenderer, webUtils } from "electron";

import type {
  AccessKeySummary,
  BranchSummary,
  SupadriveFolderStatus,
  CancelFilespaceDeletionInput,
  CreateAccessKeyInput,
  CreateBranchInput,
  CreateFilespaceInput,
  CreatedAccessKey,
  CreateSpaceFolderInput,
  DeleteFilespaceInput,
  EncryptionKeyRotation,
  DeleteSpaceItemInput,
  CreateWorkspaceInput,
  FileVersionsResult,
  InviteMemberInput,
  LandBranchInput,
  LandBranchResult,
  ListFileVersionsInput,
  ListSpaceDirectoryInput,
  LoginCodeResult,
  PrepareSupadriveFolderInput,
  ProductFeatureFlags,
  ProductFilespace,
  ProductFilespaceList,
  ProductSession,
  ProductWorkspace,
  RevertFileVersionInput,
  RevertFileVersionResult,
  SelectFilespaceInput,
  SetMemberAccessInput,
  SetSpaceItemGrantInput,
  SpaceAISearch,
  SpaceDirectory,
  SpaceFiles,
  SpaceItemGrants,
  SpaceItemLink,
  SpaceTrash,
  TeamStorageConfig,
  UpdateTeamStorageInput,
  UploadStatus,
  WorkspaceDirectory,
  WorkspaceInvite,
  WorkspaceRole,
} from "../shared/product-types";
import type { DesktopPreferences, ShortcutActionId } from "../shared/preferences";
import type { SpotlightAction } from "../shared/spotlight";
import type { ThemeMode, ThemePreference } from "../shared/theme";

export type ShortcutRegistrationResult = {
  ok: boolean;
  failures: Array<{ action: ShortcutActionId; accelerator: string }>;
};

export type ShortcutUpdateResult = {
  preferences: DesktopPreferences;
  registration: ShortcutRegistrationResult;
};

export type SupadrivePreloadAPI = {
  getFeatureFlags: () => Promise<ProductFeatureFlags>;
  getSession: () => Promise<ProductSession>;
  requestLoginCode: (email: string) => Promise<LoginCodeResult>;
  verifyLoginCode: (email: string, code: string) => Promise<ProductSession>;
  signInWithGoogle: () => Promise<ProductSession>;
  signOut: () => Promise<ProductSession>;
  createWorkspace: (input: CreateWorkspaceInput) => Promise<ProductWorkspace>;
  listWorkspaces: () => Promise<{ workspaces: ProductWorkspace[]; currentWorkspaceID: string | null }>;
  createFilespace: (input: CreateFilespaceInput) => Promise<ProductFilespace>;
  deleteFilespace: (input: DeleteFilespaceInput) => Promise<ProductFilespaceList>;
  cancelFilespaceDeletion: (input: CancelFilespaceDeletionInput) => Promise<ProductFilespaceList>;
  selectFilespace: (input: SelectFilespaceInput) => Promise<{ currentFilespaceID: string | null }>;
  listFilespaces: () => Promise<ProductFilespaceList>;
  getWorkspaceDirectory: () => Promise<WorkspaceDirectory>;
  listPendingInvites: () => Promise<WorkspaceInvite[]>;
  inviteMember: (input: InviteMemberInput) => Promise<WorkspaceInvite>;
  revokeInvite: (inviteID: string) => Promise<void>;
  acceptInvite: (inviteID: string) => Promise<ProductWorkspace>;
  removeMember: (userID: string) => Promise<void>;
  updateMemberRole: (userID: string, role: WorkspaceRole) => Promise<void>;
  setMemberAccess: (input: SetMemberAccessInput) => Promise<void>;
  prepareSupadriveFolder: (input: PrepareSupadriveFolderInput) => Promise<SupadriveFolderStatus>;
  disconnectSupadriveFolder: (input: PrepareSupadriveFolderInput) => Promise<SupadriveFolderStatus>;
  getSupadriveFolderStatus: () => Promise<SupadriveFolderStatus>;
  openSupadriveFolder: (spacePath?: string) => Promise<void>;
  openFilespaceFolder: (filespaceID: string) => Promise<void>;
  openSpaceFile: (spacePath: string) => Promise<void>;
  openFileSystemExtensions: () => Promise<void>;
  chooseFiles: (destinationPath?: string) => Promise<UploadStatus>;
  importFiles: (files: File[], destinationPath?: string) => Promise<UploadStatus>;
  getUploadStatus: () => Promise<UploadStatus>;
  listSpaceFiles: () => Promise<SpaceFiles>;
  listSpaceDirectory: (input?: ListSpaceDirectoryInput) => Promise<SpaceDirectory>;
  searchSpace: (query: string) => Promise<SpaceAISearch>;
  getSpaceThumbnail: (spacePath: string, sharedOnly?: boolean) => Promise<string | null>;
  onSpaceChange: (handler: () => void) => () => void;
  createSpaceFolder: (input: CreateSpaceFolderInput) => Promise<SpaceDirectory>;
  deleteSpaceItem: (input: DeleteSpaceItemInput) => Promise<SpaceDirectory>;
  listSpaceTrash: () => Promise<SpaceTrash>;
  restoreSpaceTrashItem: (itemID: string) => Promise<SpaceTrash>;
  emptySpaceTrash: () => Promise<SpaceTrash>;
  getSpaceItemGrants: (path: string) => Promise<SpaceItemGrants>;
  setSpaceItemGrant: (input: SetSpaceItemGrantInput) => Promise<void>;
  copySpaceItemLink: (path: string) => Promise<SpaceItemLink>;
  getPinnedSpacePaths: () => Promise<{ paths: string[] }>;
  unpinAllSpacePaths: () => Promise<{ paths: string[] }>;
  dropSpaceCache: () => Promise<void>;
  listAccessKeys: (filespaceID: string) => Promise<AccessKeySummary[]>;
  createAccessKey: (input: CreateAccessKeyInput) => Promise<CreatedAccessKey>;
  revokeAccessKey: (filespaceID: string, keyID: string) => Promise<void>;
  listBranches: (filespaceID: string) => Promise<BranchSummary[]>;
  createBranch: (input: CreateBranchInput) => Promise<BranchSummary>;
  landBranch: (input: LandBranchInput) => Promise<LandBranchResult>;
  deleteBranch: (filespaceID: string, branchID: string) => Promise<void>;
  listFileVersions: (input: ListFileVersionsInput) => Promise<FileVersionsResult>;
  revertFileVersion: (input: RevertFileVersionInput) => Promise<RevertFileVersionResult>;
  rotateFileSpaceEncryptionKey: (filespaceID: string) => Promise<EncryptionKeyRotation>;
  getTeamStorage: () => Promise<TeamStorageConfig>;
  updateTeamStorage: (input: UpdateTeamStorageInput) => Promise<TeamStorageConfig>;
  resetTeamStorage: () => Promise<TeamStorageConfig>;
  getPreferences: () => Promise<DesktopPreferences>;
  getTheme: () => Promise<ThemeMode>;
  setTheme: (theme: ThemePreference) => Promise<DesktopPreferences>;
  setCacheSizeGiB: (value: number) => Promise<DesktopPreferences>;
  setBandwidthLimitMbps: (direction: "download" | "upload", value: number) => Promise<DesktopPreferences>;
  setCacheLocation: (path: string) => Promise<DesktopPreferences>;
  chooseCacheLocation: () => Promise<DesktopPreferences | null>;
  setShortcut: (action: ShortcutActionId, accelerator: string) => Promise<ShortcutUpdateResult>;
  setShortcutEnabled: (action: ShortcutActionId, enabled: boolean) => Promise<ShortcutUpdateResult>;
  resetShortcut: (action: ShortcutActionId) => Promise<ShortcutUpdateResult>;
  beginShortcutCapture: () => Promise<void>;
  endShortcutCapture: () => Promise<ShortcutRegistrationResult>;
  showSpotlight: () => Promise<void>;
  hideSpotlight: () => Promise<void>;
  resizeSpotlight: (height: number) => Promise<void>;
  spotlightAction: (action: SpotlightAction) => Promise<void>;
  onNavigate: (handler: (target: string) => void) => () => void;
  onSpotlightOpen: (handler: () => void) => () => void;
  onSpotlightClose: (handler: () => void) => () => void;
  onThemeChange: (handler: (mode: ThemeMode) => void) => () => void;
};

const api: SupadrivePreloadAPI = {
  getFeatureFlags: () => ipcRenderer.invoke("supadrive:getFeatureFlags"),
  getSession: () => ipcRenderer.invoke("supadrive:getSession"),
  requestLoginCode: (email) => ipcRenderer.invoke("supadrive:requestLoginCode", email),
  verifyLoginCode: (email, code) => ipcRenderer.invoke("supadrive:verifyLoginCode", email, code),
  signInWithGoogle: () => ipcRenderer.invoke("supadrive:signInWithGoogle"),
  signOut: () => ipcRenderer.invoke("supadrive:signOut"),
  createWorkspace: (input) => ipcRenderer.invoke("supadrive:createWorkspace", input),
  listWorkspaces: () => ipcRenderer.invoke("supadrive:listWorkspaces"),
  createFilespace: (input) => ipcRenderer.invoke("supadrive:createFilespace", input),
  deleteFilespace: (input) => ipcRenderer.invoke("supadrive:deleteFilespace", input),
  cancelFilespaceDeletion: (input) => ipcRenderer.invoke("supadrive:cancelFilespaceDeletion", input),
  selectFilespace: (input) => ipcRenderer.invoke("supadrive:selectFilespace", input),
  listFilespaces: () => ipcRenderer.invoke("supadrive:listFilespaces"),
  getWorkspaceDirectory: () => ipcRenderer.invoke("supadrive:getWorkspaceDirectory"),
  listPendingInvites: () => ipcRenderer.invoke("supadrive:listPendingInvites"),
  inviteMember: (input) => ipcRenderer.invoke("supadrive:inviteMember", input),
  revokeInvite: (inviteID) => ipcRenderer.invoke("supadrive:revokeInvite", inviteID),
  acceptInvite: (inviteID) => ipcRenderer.invoke("supadrive:acceptInvite", inviteID),
  removeMember: (userID) => ipcRenderer.invoke("supadrive:removeMember", userID),
  updateMemberRole: (userID, role) => ipcRenderer.invoke("supadrive:updateMemberRole", userID, role),
  setMemberAccess: (input) => ipcRenderer.invoke("supadrive:setMemberAccess", input),
  prepareSupadriveFolder: (input) => ipcRenderer.invoke("supadrive:prepareSupadriveFolder", input),
  disconnectSupadriveFolder: (input) => ipcRenderer.invoke("supadrive:disconnectSupadriveFolder", input),
  getSupadriveFolderStatus: () => ipcRenderer.invoke("supadrive:getSupadriveFolderStatus"),
  openSupadriveFolder: (spacePath) => ipcRenderer.invoke("supadrive:openSupadriveFolder", spacePath),
  openFilespaceFolder: (filespaceID) => ipcRenderer.invoke("supadrive:openFilespaceFolder", filespaceID),
  openSpaceFile: (spacePath) => ipcRenderer.invoke("supadrive:openSpaceFile", spacePath),
  openFileSystemExtensions: () => ipcRenderer.invoke("supadrive:openFileSystemExtensions"),
  chooseFiles: (destinationPath) => ipcRenderer.invoke("supadrive:chooseFiles", destinationPath),
  // Resolve paths here so page script can only import files the user dropped,
  // never an arbitrary path such as ~/.ssh.
  importFiles: (files, destinationPath) => {
    const paths = Array.from(files, (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return "";
      }
    }).filter(Boolean);
    return ipcRenderer.invoke("supadrive:importFiles", paths, destinationPath);
  },
  getUploadStatus: () => ipcRenderer.invoke("supadrive:getUploadStatus"),
  listSpaceFiles: () => ipcRenderer.invoke("supadrive:listSpaceFiles"),
  listSpaceDirectory: (input) => ipcRenderer.invoke("supadrive:listSpaceDirectory", input),
  searchSpace: (query) => ipcRenderer.invoke("supadrive:searchSpace", query),
  getSpaceThumbnail: (spacePath, sharedOnly) => ipcRenderer.invoke("supadrive:getSpaceThumbnail", spacePath, sharedOnly),
  onSpaceChange: (handler) => {
    const subscriptionID = crypto.randomUUID();
    const listener = (_event: Electron.IpcRendererEvent, receivedID: string) => {
      if (receivedID === subscriptionID) handler();
    };
    ipcRenderer.on("supadrive:spaceChanged", listener);
    void ipcRenderer.invoke("supadrive:watchSpaceChanges", subscriptionID, true);
    return () => {
      ipcRenderer.removeListener("supadrive:spaceChanged", listener);
      void ipcRenderer.invoke("supadrive:watchSpaceChanges", subscriptionID, false);
    };
  },
  createSpaceFolder: (input) => ipcRenderer.invoke("supadrive:createSpaceFolder", input),
  deleteSpaceItem: (input) => ipcRenderer.invoke("supadrive:deleteSpaceItem", input),
  listSpaceTrash: () => ipcRenderer.invoke("supadrive:listSpaceTrash"),
  restoreSpaceTrashItem: (itemID) => ipcRenderer.invoke("supadrive:restoreSpaceTrashItem", itemID),
  emptySpaceTrash: () => ipcRenderer.invoke("supadrive:emptySpaceTrash"),
  getSpaceItemGrants: (path) => ipcRenderer.invoke("supadrive:getSpaceItemGrants", path),
  setSpaceItemGrant: (input) => ipcRenderer.invoke("supadrive:setSpaceItemGrant", input),
  copySpaceItemLink: (path) => ipcRenderer.invoke("supadrive:copySpaceItemLink", path),
  getPinnedSpacePaths: () => ipcRenderer.invoke("supadrive:getPinnedSpacePaths"),
  unpinAllSpacePaths: () => ipcRenderer.invoke("supadrive:unpinAllSpacePaths"),
  dropSpaceCache: () => ipcRenderer.invoke("supadrive:dropSpaceCache"),
  listAccessKeys: (filespaceID) => ipcRenderer.invoke("supadrive:listAccessKeys", filespaceID),
  createAccessKey: (input) => ipcRenderer.invoke("supadrive:createAccessKey", input),
  revokeAccessKey: (filespaceID, keyID) => ipcRenderer.invoke("supadrive:revokeAccessKey", filespaceID, keyID),
  listBranches: (filespaceID) => ipcRenderer.invoke("supadrive:listBranches", filespaceID),
  createBranch: (input) => ipcRenderer.invoke("supadrive:createBranch", input),
  landBranch: (input) => ipcRenderer.invoke("supadrive:landBranch", input),
  deleteBranch: (filespaceID, branchID) => ipcRenderer.invoke("supadrive:deleteBranch", filespaceID, branchID),
  listFileVersions: (input) => ipcRenderer.invoke("supadrive:listFileVersions", input),
  revertFileVersion: (input) => ipcRenderer.invoke("supadrive:revertFileVersion", input),
  rotateFileSpaceEncryptionKey: (filespaceID) => ipcRenderer.invoke("supadrive:rotate-encryption-key", filespaceID),
  getTeamStorage: () => ipcRenderer.invoke("supadrive:getTeamStorage"),
  updateTeamStorage: (input) => ipcRenderer.invoke("supadrive:updateTeamStorage", input),
  resetTeamStorage: () => ipcRenderer.invoke("supadrive:resetTeamStorage"),
  getPreferences: () => ipcRenderer.invoke("supadrive:getPreferences"),
  getTheme: () => ipcRenderer.invoke("supadrive:getTheme"),
  setTheme: (theme) => ipcRenderer.invoke("supadrive:setTheme", theme),
  setCacheSizeGiB: (value) => ipcRenderer.invoke("supadrive:setCacheSizeGiB", value),
  setBandwidthLimitMbps: (direction, value) => ipcRenderer.invoke("supadrive:setBandwidthLimitMbps", direction, value),
  setCacheLocation: (path) => ipcRenderer.invoke("supadrive:setCacheLocation", path),
  chooseCacheLocation: () => ipcRenderer.invoke("supadrive:chooseCacheLocation"),
  setShortcut: (action, accelerator) => ipcRenderer.invoke("supadrive:setShortcut", action, accelerator),
  setShortcutEnabled: (action, enabled) => ipcRenderer.invoke("supadrive:setShortcutEnabled", action, enabled),
  resetShortcut: (action) => ipcRenderer.invoke("supadrive:resetShortcut", action),
  beginShortcutCapture: () => ipcRenderer.invoke("supadrive:beginShortcutCapture"),
  endShortcutCapture: () => ipcRenderer.invoke("supadrive:endShortcutCapture"),
  showSpotlight: () => ipcRenderer.invoke("supadrive:showSpotlight"),
  hideSpotlight: () => ipcRenderer.invoke("supadrive:hideSpotlight"),
  resizeSpotlight: (height) => ipcRenderer.invoke("supadrive:resizeSpotlight", height),
  spotlightAction: (action) => ipcRenderer.invoke("supadrive:spotlightAction", action),
  onNavigate: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, target: string) => {
      handler(target);
    };
    ipcRenderer.on("supadrive:navigate", listener);
    return () => {
      ipcRenderer.removeListener("supadrive:navigate", listener);
    };
  },
  onSpotlightOpen: (handler) => {
    const listener = () => {
      handler();
    };
    ipcRenderer.on("supadrive:spotlight-open", listener);
    return () => {
      ipcRenderer.removeListener("supadrive:spotlight-open", listener);
    };
  },
  onSpotlightClose: (handler) => {
    const listener = () => {
      handler();
    };
    ipcRenderer.on("supadrive:spotlight-close", listener);
    return () => {
      ipcRenderer.removeListener("supadrive:spotlight-close", listener);
    };
  },
  onThemeChange: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, mode: ThemeMode) => {
      handler(mode);
    };
    ipcRenderer.on("supadrive:theme", listener);
    return () => {
      ipcRenderer.removeListener("supadrive:theme", listener);
    };
  },
};

contextBridge.exposeInMainWorld("supadrive", api);
