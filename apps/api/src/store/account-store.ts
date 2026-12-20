import type { AccessKeyOwnerType, AccessKeySummary, CreatedAccessKey } from "../contracts/access-keys.js";
import type {
  AppConfig,
  CreateFileSpaceResponse,
  CreateTeamResponse,
  EncryptionMode,
  FileSpace,
  StorageClass,
  FileSpaceAccess,
  GrantedFileSpaceAccess,
  LoginResponse,
  Team,
  TeamDirectory,
  TeamInvite,
  TeamRole,
  TeamState,
  User,
  Workspace,
} from "../contracts/account.js";
import type { AcquireFileLockResult, FileLockRecord, FileLockType } from "../contracts/files-api.js";
import type { E2eeDeviceRecord, E2eeDeviceStatus, E2eeOwnerState } from "../contracts/e2ee.js";
import type { FileSpaceStore } from "./file-space-store.js";
import type { StoredFolderGrant } from "./folder-access.js";

export type LoginCode = {
  email: string;
  code: string;
  expiresAt: string;
};

export type SessionRecord = {
  token: string;
  userID: string;
  deviceID: string;
  expiresAt: string;
};

export type AccountStore = FileSpaceStore & {
  purgeExpiredFileSpaces(now: Date, storage: StorageDefaults): Promise<void>;
  createUser(input: { email: string; name?: string }): Promise<User>;
  userByEmail(email: string): Promise<User | null>;
  userByID(userID: string): Promise<User | null>;
  createLoginCode(input: { email: string; code: string; expiresAt: string }): Promise<LoginCode>;
  consumeLoginCode(input: { email: string; code: string; now: Date }): Promise<User>;
  createSession(input: { userID: string; deviceID: string; expiresAt: string }): Promise<SessionRecord>;
  restoreSession(input: { token: string; deviceID: string; now: Date; storage: StorageDefaults }): Promise<LoginResponse>;
  revokeSession(input: { token: string; now: Date }): Promise<void>;
  revokeDeviceSessions(input: { token: string; deviceID: string; now: Date }): Promise<void>;
  revokeAllSessions(input: { token: string; now: Date }): Promise<void>;
  createTeam(input: {
    ownerUserID: string;
    name: string;
    workspaceName: string;
    deviceID: string;
    sessionExpiresAt: string;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse>;
  teamState(input: { teamID: string; token: string; now: Date; storage: StorageDefaults }): Promise<TeamState>;
  createFileSpace(input: {
    teamID: string;
    workspaceID: string;
    name: string;
    deviceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    caseSensitive?: boolean;
    encryptionMode?: EncryptionMode;
    kmsKeyArn?: string;
    wrappedDek?: string;
    storageClass?: StorageClass;
    region?: string;
  }): Promise<CreateFileSpaceResponse>;
  fileSpaceEncryption(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<FileSpaceEncryptionRecord>;
  fileSpaceEncryptionKeyVersion(input: FileSpaceAuthScope & { dekVersion?: number }): Promise<FileSpaceEncryptionRecord>;
  rotateFileSpaceEncryptionKey(input: FileSpaceAuthScope & {
    wrappedDek: string;
    kmsKeyArn?: string | null;
  }): Promise<RotatedFileSpaceEncryptionKey>;
  acquireFileLock(input: FileLockScope & {
    ownerID: string;
    lockType: FileLockType;
    rangeStart: number;
    rangeEnd: number;
    ttlSeconds: number;
  }): Promise<AcquireFileLockResult>;
  releaseFileLock(input: FileLockScope & { ownerID: string }): Promise<{ released: boolean }>;
  listFileLocks(input: FileLockScope): Promise<FileLockRecord[]>;
  teamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord>;
  setTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    bucket: string;
    region: string;
    endpointURL?: string;
    prefix: string;
    accessKeyIDEnc?: string;
    secretAccessKeyEnc?: string;
    iamRoleArn?: string;
    kmsKeyArn?: string;
  }): Promise<TeamStorageConfigRecord>;
  deleteTeamStorageConfig(input: {
    teamID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<TeamStorageConfigRecord>;
  deleteFileSpace(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<void>;
  scheduleFileSpaceDeletion(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    confirmationPhrase: string;
    code?: string;
  }): Promise<{ purgeAt: string }>;
  cancelFileSpaceDeletion(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<void>;
  storageGrantContext(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    minAccess?: "read" | "write";
    branchID?: string;
    resolvedContext?: StorageGrantContext;
  }): Promise<StorageGrantContext>;
  createAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    name: string;
    access: GrantedFileSpaceAccess;
    branchID?: string;
    expiresAt: string | null;
    token: string;
    now: Date;
  }): Promise<CreatedAccessKey>;
  listAccessKeys(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    token: string;
    now: Date;
  }): Promise<AccessKeySummary[]>;
  revokeAccessKey(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    keyID: string;
    token: string;
    now: Date;
  }): Promise<void>;
  resolveAccessKey(input: {
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedAccessKey>;
  insertAccessKey(input: NewAccessKeyRecord): Promise<CreatedAccessKey>;
  accessKeyByID(keyID: string): Promise<AccessKeySummary | null>;
  listAccessKeyRecords(filter: { teamID?: string; workspaceID?: string; createdBy?: string }): Promise<AccessKeySummary[]>;
  revokeAccessKeyIDs(input: { keyIDs: string[]; now: Date }): Promise<void>;
  sessionUserID(input: { token: string; now: Date }): Promise<string>;
  memberRole(input: { teamID: string; userID: string }): Promise<TeamRole | null>;
  workspaceByIDRecord(workspaceID: string): Promise<Workspace | null>;
  workspaceFileSpaces(workspaceID: string): Promise<FileSpace[]>;
  e2eeOwnerState(fileSpaceID: string): Promise<E2eeOwnerState>;
  setE2eeOwner(input: { fileSpaceID: string; ownerFingerprint: string; signingPublicKey: string }): Promise<E2eeOwnerState>;
  rotateE2eeSigning(input: {
    fileSpaceID: string;
    signingPublicKey: string;
    rewrappedGrants: Array<{ deviceFingerprint: string; wrappedDriveKey: string }>;
    now: Date;
  }): Promise<E2eeOwnerState>;
  upsertE2eeDeviceRequest(input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    publicKeyBase64: string;
    access: GrantedFileSpaceAccess;
    requestedBy: string;
    now: Date;
  }): Promise<E2eeDeviceRecord>;
  e2eeDevices(input: { fileSpaceID: string; status?: E2eeDeviceStatus }): Promise<E2eeDeviceRecord[]>;
  e2eeDevice(input: { fileSpaceID: string; deviceFingerprint: string }): Promise<E2eeDeviceRecord | null>;
  updateE2eeDevice(input: {
    fileSpaceID: string;
    deviceFingerprint: string;
    status: E2eeDeviceStatus;
    wrappedDriveKey: string | null;
    access?: GrantedFileSpaceAccess;
    grantedBy?: string;
    now: Date;
  }): Promise<E2eeDeviceRecord | null>;
  teamDirectory(input: { teamID: string; token: string; now: Date }): Promise<TeamDirectory>;
  createInvite(input: {
    teamID: string;
    email: string;
    defaultAccess: GrantedFileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<TeamInvite>;
  revokeInvite(input: { teamID: string; inviteID: string; token: string; now: Date }): Promise<void>;
  acceptInvite(input: {
    inviteID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<CreateTeamResponse>;
  pendingInvites(input: { token: string; now: Date }): Promise<TeamInvite[]>;
  removeMember(input: { teamID: string; userID: string; token: string; now: Date }): Promise<void>;
  updateMemberRole(input: {
    teamID: string;
    userID: string;
    role: TeamRole;
    token: string;
    now: Date;
  }): Promise<void>;
  setFileSpaceGrant(input: {
    teamID: string;
    fileSpaceID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void>;
  setFileSpaceItemGrant(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    userID: string;
    access: FileSpaceAccess;
    token: string;
    now: Date;
  }): Promise<void>;
  fileSpaceItemGrants(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
  }): Promise<Array<{ userID: string; access: "read" | "write" }>>;
  createFileSpaceItemLink(input: {
    teamID: string;
    workspaceID: string;
    fileSpaceID: string;
    itemID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
    expiresAt: string;
  }): Promise<{ id: string; path: string; expiresAt: string }>;
  resolveFileSpaceItemLink(input: {
    linkID: string;
    token: string;
    now: Date;
    storage: StorageDefaults;
  }): Promise<ResolvedFileSpaceItemLink>;
};

export type ResolvedFileSpaceItemLink =
  | { kind: "folder"; path: string }
  | {
    kind: "file";
    path: string;
    bucket: string;
    region: string;
    endpointURL?: string;
    objectKey: string;
    objectETag?: string;
    objectVersionID?: string;
  };

export type StorageDefaults = {
  bucket: string;
  region: string;
  endpointURL?: string;
  prefix: string;
};

export type TeamStorageAuth = {
  isCustom: boolean;
  accessKeyIDEnc?: string;
  secretAccessKeyEnc?: string;
  iamRoleArn?: string;
  kmsKeyArn?: string;
};

export type TeamStorageConfigRecord = StorageDefaults & TeamStorageAuth & {
  teamID: string;
  updatedAt?: string;
};

export type FileSpaceAuthScope = {
  teamID: string;
  workspaceID: string;
  fileSpaceID: string;
  token: string;
  now: Date;
  storage: StorageDefaults;
};

export type FileLockScope = FileSpaceAuthScope & {
  branchID: string;
  itemID: string;
  minAccess: "read" | "write";
};

export type RotatedFileSpaceEncryptionKey = Omit<FileSpaceEncryptionRecord, "wrappedDek">;

export type StoredFileSpaceKey = {
  dekVersion: number;
  wrappedDek: string;
  kmsKeyArn: string | null;
  createdAt: string;
};

export type FileSpaceEncryptionRecord = {
  fileSpaceID: string;
  encryptionMode: EncryptionMode;
  kmsKeyArn: string | null;
  wrappedDek: string | null;
  dekVersion: number;
};

export type StoredTeamMembership = {
  teamID: string;
  userID: string;
  role: "owner" | "member";
  createdAt?: string;
};

export type StoredTeamInvite = {
  id: string;
  teamID: string;
  email: string;
  role: TeamRole;
  defaultAccess: GrantedFileSpaceAccess;
  invitedByUserID: string;
  expiresAt: string;
  acceptedAt?: string;
  createdAt: string;
};

export type StoredFileSpaceGrant = {
  fileSpaceID: string;
  teamID: string;
  userID: string;
  access: Exclude<FileSpaceAccess, "none">;
  createdAt: string;
};

export type StoredAccessKey = AccessKeySummary & {
  keyHash: string;
};

export type NewAccessKeyRecord = {
  teamID: string;
  workspaceID: string;
  fileSpaceID: string | null;
  branchID: string | null;
  name: string;
  access: GrantedFileSpaceAccess;
  isAdmin: boolean;
  ownerType: AccessKeyOwnerType;
  parentKeyID: string | null;
  createdBy: string;
  expiresAt: string | null;
  now: Date;
};

export type ResolvedAccessKey = {
  id: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string | null;
  branchID: string | null;
  name: string;
  access: GrantedFileSpaceAccess;
  isAdmin: boolean;
  ownerType: AccessKeyOwnerType;
  parentKeyID: string | null;
  createdBy: string;
  expiresAt: string | null;
  caseSensitive: boolean;
  storage: {
    bucket: string;
    region: string;
    endpointURL?: string;
    objectPrefix: string;
    controlKey: string;
    priorityKey: string;
  };
};

export type StoreState = {
  users: Map<string, User>;
  usersByEmail: Map<string, string>;
  loginCodes: Map<string, LoginCode>;
  sessions: Map<string, SessionRecord>;
  teams: Map<string, Team>;
  memberships: StoredTeamMembership[];
  invites: StoredTeamInvite[];
  grants: StoredFileSpaceGrant[];
  folderGrants: StoredFolderGrant[];
  workspaces: Map<string, Workspace>;
  fileSpaces: Map<string, FileSpace>;
  fileSpaceKeys: Map<string, StoredFileSpaceKey[]>;
  storageByTeam: Map<string, StorageDefaults>;
  storageAuthByTeam: Map<string, TeamStorageAuth & { updatedAt?: string }>;
  accessKeys: Map<string, StoredAccessKey>;
};

export type StorageGrantContext = {
  user: User;
  team: Team;
  workspace: Workspace;
  fileSpace: FileSpace;
  appConfig: AppConfig;
  storageAuth?: TeamStorageAuth;
  fullSpaceAccess: boolean;
  principalKind: "session" | "access_key";
  accessKeyID?: string;
  accessKeyAccess?: GrantedFileSpaceAccess;
  accessKeyBranchID?: string;
  verifiedMinAccess?: "read" | "write";
};

export type AppConfigInput = {
  user: User;
  team: Team;
  workspace: Workspace;
  fileSpace?: FileSpace;
  deviceID?: string;
  storage: StorageDefaults;
};

export function buildAppConfig(input: AppConfigInput): AppConfig {
  const filespace = input.fileSpace;
  const basePrefix = joinPrefix(input.storage.prefix, input.team.id, input.workspace.id);
  const objectPrefix = filespace ? joinPrefix(basePrefix, filespace.id, "objects") : joinPrefix(basePrefix, "objects");
  return {
    accountEmail: input.user.email,
    tenantID: input.team.id,
    workspaceID: input.workspace.id,
    workspace: input.workspace.name,
    fileSpaceID: filespace?.id,
    fileSpace: filespace?.name,
    deviceID: input.deviceID,
    bucket: input.storage.bucket,
    region: input.storage.region,
    endpointURL: input.storage.endpointURL,
    controlKey: filespace ? joinPrefix(basePrefix, filespace.id, "control.json") : joinPrefix(basePrefix, "control.json"),
    priorityKey: filespace ? joinPrefix(basePrefix, filespace.id, "priority.json") : joinPrefix(basePrefix, "priority.json"),
    objectPrefix,
  };
}

export function accessKeyCoversFileSpace(
  key: { teamID: string; workspaceID: string; fileSpaceID: string | null },
  scope: { teamID: string; workspaceID: string; fileSpaceID: string },
): boolean {
  return key.teamID === scope.teamID
    && key.workspaceID === scope.workspaceID
    && (key.fileSpaceID === null || key.fileSpaceID === scope.fileSpaceID);
}

export function accessTokenFromAuthorization(header: string | undefined): string | null {
  const [scheme, value] = (header ?? "").trim().split(/\s+/, 2);
  if (!value) return null;
  if (scheme?.toLowerCase() === "bearer") return value;
  if (scheme?.toLowerCase() !== "basic") return null;
  const decoded = Buffer.from(value, "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  return (separator === -1 ? decoded : decoded.slice(separator + 1) || decoded.slice(0, separator)) || null;
}

export function sessionTokenFromAuthorization(header: string | undefined): string | null {
  if (!header) {
    return null;
  }
  const [scheme, token] = header.split(/\s+/, 2);
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return null;
  }
  return token;
}

export function joinPrefix(...parts: Array<string | undefined>): string {
  return parts
    .filter((part): part is string => Boolean(part))
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
}
