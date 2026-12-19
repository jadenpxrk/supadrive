export type BackendUser = {
  id: string;
  email: string;
};

export type BackendTeam = {
  id: string;
  name: string;
};

export type BackendWorkspace = {
  id: string;
  teamID: string;
  name: string;
};

export type BackendEncryptionMode = "none" | "managed_kms" | "client_e2ee";

export type BackendFilespace = {
  id: string;
  teamID: string;
  workspaceID: string;
  name: string;
  caseSensitive?: boolean;
  encryptionMode?: BackendEncryptionMode;
  kmsKeyArn?: string | null;
  dekVersion?: number;
  purgeAt?: string;
  appConfig?: BackendAppConfig;
};

export type BackendEncryptionKeyRotation = {
  fileSpaceID: string;
  encryptionMode: BackendEncryptionMode;
  kmsKeyArn: string | null;
  dekVersion: number;
};

export type BackendAppConfig = {
  accountEmail: string;
  tenantID: string;
  workspaceID: string;
  workspace: string;
  fileSpaceID?: string;
  fileSpace?: string;
  deviceID?: string;
  bucket?: string;
  region?: string;
  endpointURL?: string;
  controlKey?: string;
  priorityKey?: string;
  objectPrefix?: string;
};

export type BackendLoginResponse = {
  user: BackendUser;
  teams: Array<{
    team: BackendTeam;
    workspace: BackendWorkspace;
    appConfig: BackendAppConfig;
  }>;
  sessionToken?: string;
  sessionExpiresAt?: string;
};

export type BackendCreateTeamResponse = {
  team: BackendTeam;
  workspace: BackendWorkspace;
  appConfig: BackendAppConfig;
  sessionToken?: string;
  sessionExpiresAt?: string;
};

export type BackendTeamState = {
  team: BackendTeam;
  workspaces: BackendWorkspace[];
  fileSpaces: BackendFilespace[];
};

export type BackendCreateFilespaceResponse = {
  fileSpace: BackendFilespace;
  appConfig: BackendAppConfig;
};

export type BackendTeamRole = "owner" | "member";
export type BackendFileSpaceAccess = "none" | "read" | "write";

export type BackendTeamInvite = {
  id: string;
  teamID: string;
  teamName: string;
  email: string;
  role: BackendTeamRole;
  defaultAccess: Exclude<BackendFileSpaceAccess, "none">;
  invitedByUserID: string;
  expiresAt: string;
  acceptedAt?: string;
  createdAt: string;
  status: "pending" | "expired" | "accepted";
};

export type BackendTeamMember = {
  userID: string;
  email: string;
  name?: string;
  role: BackendTeamRole;
  createdAt: string;
  access: Array<{
    fileSpaceID: string;
    fileSpaceName: string;
    access: BackendFileSpaceAccess;
  }>;
};

export type BackendTeamUsage = {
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

export type BackendTeamDirectory = {
  team: { id: string; name: string; plan: string; quotaBytes: number };
  currentUserID: string;
  currentUserRole: BackendTeamRole;
  usage: BackendTeamUsage;
  members: BackendTeamMember[];
  invites: BackendTeamInvite[];
};

export type BackendFileSpaceItem = {
  id: string;
  parentItemID: string | null;
  kind: "file" | "folder";
  name: string;
  objectKey?: string;
  version?: number;
  sizeBytes?: number;
};

export type BackendAISearchResult = {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  contentType?: string;
  reason: string;
  timestampSeconds?: number;
};

export type BackendAISearchResponse = { results: BackendAISearchResult[] };

export type BackendFileSpaceItems = {
  revision: number;
  items: BackendFileSpaceItem[];
};

export type BackendItemGrant = {
  userID: string;
  access: Exclude<BackendFileSpaceAccess, "none">;
};

export type BackendItemLink = {
  url: string;
  expiresAt: string;
  path: string;
};

export type BackendTrashItem = {
  id: string;
  name: string;
  kind: "file" | "folder";
  version: number;
  sizeBytes?: number;
  deletedAt?: string;
};

export type BackendFileSpaceTrash = {
  revision: number;
  items: BackendTrashItem[];
};

export type BackendAccessKeySummary = {
  id: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string;
  branchID: string | null;
  name: string;
  keyPrefix: string;
  access: Exclude<BackendFileSpaceAccess, "none">;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

export type BackendCreatedAccessKey = BackendAccessKeySummary & {
  secret: string;
};

export type BackendBranchSummary = {
  id: string;
  parentBranchID: string | null;
  baseRevision: number;
  headRevision: number;
  createdBy: string | null;
  createdAt: string;
};

export type BackendBranchConflict = {
  path: string;
  itemID: string;
  reason: string;
};

export type BackendLandBranchResult = {
  landed: true;
  revision: number;
  appliedCount: number;
  targetBranchID: string;
  sourceBranchID: string;
};

export type BackendFileVersionEntry = {
  id: string;
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  version: number;
  revision: number;
  name: string;
  parentItemID: string | null;
  kind: "file" | "folder" | "symlink";
  sizeBytes?: number;
  contentType?: string;
  createdAt: string;
};

export type BackendFileVersionsResponse = {
  itemID: string;
  branchID: string;
  versions: BackendFileVersionEntry[];
};

export type BackendRevertFileResult = {
  status: "committed";
  revision: number;
  item: BackendFileSpaceItem;
};

export type BackendTeamStorageConfig = {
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
