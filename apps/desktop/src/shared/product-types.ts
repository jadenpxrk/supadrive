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

export type EncryptionMode = "none" | "managed_kms" | "client_e2ee";

export type ProductFilespace = {
  id: string;
  workspaceId: string;
  name: string;
  caseSensitive?: boolean;
  encryptionMode?: EncryptionMode;
  kmsKeyArn?: string | null;
  dekVersion?: number;
  purgeAt?: string;
};

export type EncryptionKeyRotation = {
  fileSpaceID: string;
  encryptionMode: EncryptionMode;
  kmsKeyArn: string | null;
  dekVersion: number;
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
  caseSensitive?: boolean;
  encryptionMode?: EncryptionMode;
  kmsKeyArn?: string;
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

export type AccessKeySummary = {
  id: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string;
  branchID: string | null;
  name: string;
  keyPrefix: string;
  access: Exclude<WorkspaceAccess, "none">;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

export type CreatedAccessKey = AccessKeySummary & {
  secret: string;
};

export type CreateAccessKeyInput = {
  filespaceID: string;
  name: string;
  access: Exclude<WorkspaceAccess, "none">;
  branchID?: string;
  expiresInSeconds?: number;
};

export type BranchSummary = {
  id: string;
  parentBranchID: string | null;
  baseRevision: number;
  headRevision: number;
  createdBy: string | null;
  createdAt: string;
};

export type BranchConflict = {
  path: string;
  itemID: string;
  reason: string;
};

export type LandBranchStrategy = "fail" | "source_wins";

export type LandBranchResult = {
  landed: true;
  revision: number;
  appliedCount: number;
  targetBranchID: string;
  sourceBranchID: string;
};

export type CreateBranchInput = {
  filespaceID: string;
  name: string;
  fromBranch?: string;
};

export type LandBranchInput = {
  filespaceID: string;
  branchID: string;
  targetBranch?: string;
  strategy?: LandBranchStrategy;
};

export type FileVersionEntry = {
  id: string;
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  version: number;
  revision: number;
  name: string;
  kind: "file" | "folder" | "symlink";
  sizeBytes?: number;
  contentType?: string;
  createdAt: string;
};

export type ListFileVersionsInput = {
  filespaceID: string;
  itemID: string;
  branch?: string;
  limit?: number;
};

export type FileVersionsResult = {
  itemID: string;
  branchID: string;
  versions: FileVersionEntry[];
};

export type RevertFileVersionInput = {
  filespaceID: string;
  itemID: string;
  version: number;
  branch?: string;
};

export type RevertFileVersionResult = {
  status: "committed";
  revision: number;
  itemID: string;
  version?: number;
};

export type TeamStorageConfig = {
  teamID: string;
  isCustom: boolean;
  bucket: string;
  region: string;
  endpointURL: string | null;
  prefix: string;
  iamRoleArn: string | null;
  kmsKeyArn: string | null;
  hasCredentials: boolean;
  updatedAt: string | null;
};

export type UpdateTeamStorageInput = {
  bucket: string;
  region: string;
  endpointURL?: string;
  prefix?: string;
  accessKeyID?: string;
  secretAccessKey?: string;
  iamRoleArn?: string;
  kmsKeyArn?: string;
};
