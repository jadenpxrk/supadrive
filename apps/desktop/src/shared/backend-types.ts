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

export type BackendFilespace = {
  id: string;
  teamID: string;
  workspaceID: string;
  name: string;
  purgeAt?: string;
  appConfig?: BackendAppConfig;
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
