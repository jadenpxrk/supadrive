export type ProductAccount = {
  email: string;
};

export type ProductSession = {
  account: ProductAccount | null;
  signedIn: boolean;
  canCreateWorkspace?: boolean;
};

export type ProductFeatureFlags = {
  canSignInWithGoogle: boolean;
  showAdvancedSettings: boolean;
};

export type ProductWorkspace = {
  id: string;
  name: string;
};

export const spaceDeletionPhrase = "delete space";
export const spaceDeletionDelayDays = 7;

export type ProductFilespace = {
  id: string;
  workspaceId: string;
  name: string;
  purgeAt?: string;
};

export type ProductFilespaceList = {
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
  connectedFilespaceIDs: string[];
};

export type SupadriveFolderStatus = {
  path: string;
  state: "notPrepared" | "needsPermission" | "connecting" | "ready" | "error";
  message: string;
};

export type UploadItem = {
  id: string;
  name: string;
  status: "pending" | "uploading" | "complete";
  progress: number;
};

export type UploadStatus = {
  files: UploadItem[];
  pendingCount: number;
};

export type SpaceFile = {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  contentType?: string;
};

export type SpaceAISearchResult = SpaceFile & {
  reason: string;
  timestampSeconds?: number;
};

export type SpaceAISearch = { results: SpaceAISearchResult[] };

export type SpaceFiles = {
  files: SpaceFile[];
};

export type SpaceEntryKind = "file" | "directory";

export type SpaceEntry = {
  id: string;
  name: string;
  path: string;
  kind: SpaceEntryKind;
  sizeBytes: number;
  contentVersion?: string;
};

export type SpaceDirectory = {
  path: string;
  entries: SpaceEntry[];
};

export type CreateSpaceFolderInput = {
  path: string;
};

export type ListSpaceDirectoryInput = {
  path?: string;
};

export type LoginCodeResult = {
  email: string;
  next: "verifyCode" | "workspace";
  expiresAt?: string;
};

export type CreateWorkspaceInput = {
  name: string;
};

export type CreateFilespaceInput = {
  workspaceID: string;
  name: string;
};

export type SelectFilespaceInput = {
  filespaceID: string;
};

export type DeleteFilespaceInput = {
  filespaceID: string;
  confirmationPhrase: string;
  code: string;
};

export type CancelFilespaceDeletionInput = {
  filespaceID: string;
};

export type DeleteSpaceItemInput = {
  filespaceID: string;
  path: string;
};

export type SpaceTrashItem = {
  id: string;
  name: string;
  kind: "file" | "folder";
  sizeBytes?: number;
  deletedAt?: string;
};

export type SpaceTrash = {
  items: SpaceTrashItem[];
};

export type PrepareSupadriveFolderInput = {
  filespaceID: string;
};

export type WorkspaceRole = "owner" | "member";
export type WorkspaceAccess = "none" | "read" | "write";

export type WorkspaceMemberAccess = {
  fileSpaceID: string;
  fileSpaceName: string;
  access: WorkspaceAccess;
};

export type WorkspaceMember = {
  userID: string;
  email: string;
  name?: string;
  role: WorkspaceRole;
  createdAt: string;
  access: WorkspaceMemberAccess[];
};

export type WorkspaceInvite = {
  id: string;
  teamID: string;
  teamName: string;
  email: string;
  role: WorkspaceRole;
  defaultAccess: Exclude<WorkspaceAccess, "none">;
  expiresAt: string;
  createdAt: string;
  status: "pending" | "expired" | "accepted";
};

export type WorkspaceUsage = {
  plan: string;
  planID: "starter" | "business";
  planName: string;
  memberCount: number;
  maxMembers: number;
  usedBytes: number;
  includedBytes: number;
  quotaBytes: number;
  maxBytes: number;
};

export type WorkspaceDirectory = {
  teamID: string;
  teamName: string;
  currentUserID: string;
  currentUserRole: WorkspaceRole;
  usage: WorkspaceUsage;
  members: WorkspaceMember[];
  invites: WorkspaceInvite[];
};

export type InviteMemberInput = {
  email: string;
  defaultAccess?: Exclude<WorkspaceAccess, "none">;
};

export type SetMemberAccessInput = {
  fileSpaceID: string;
  userID: string;
  access: WorkspaceAccess;
};

export type SpaceItemGrants = {
  itemID: string;
  grants: Array<{ userID: string; access: Exclude<WorkspaceAccess, "none"> }>;
};

export type SetSpaceItemGrantInput = {
  path: string;
  userID: string;
  access: WorkspaceAccess;
};

export type SpaceItemLink = {
  url: string;
};
