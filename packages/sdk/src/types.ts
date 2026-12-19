export type FetchLike = typeof fetch;

export type SupadriveClientOptions = {
  baseURL: string;
  token: string;
  teamID?: string;
  workspaceID?: string;
  fileSpaceID?: string;
  branch?: string;
  fetch?: FetchLike;
};

export type BranchOption = { branch?: string };

export type FileAccess = "read" | "write";
export type KeyAccess = FileAccess | "admin";
export type KeyOwnerType = "user" | "workspace";
export type StorageClass = "multi-zone" | "high-performance";
export type ItemKind = "file" | "folder" | "symlink";
export type EncryptionMode = "none" | "managed_kms" | "client_e2ee";
export type LockType = "read" | "write";

export type FileItem = {
  id: string;
  fileSpaceID: string;
  branchID?: string;
  parentItemID: string | null;
  kind: ItemKind;
  name: string;
  mode?: number;
  linkTarget?: string;
  version: number;
  sizeBytes?: number;
  contentType?: string;
  modifiedAt: string;
  objectKey?: string;
  objectETag?: string;
  objectVersionID?: string;
  contentSha256?: string;
  encrypted?: boolean;
  encryptionIV?: string;
  dekVersion?: number;
  slabOffset?: number;
  slabLength?: number;
  chunkSizeBytes?: number;
  inodeID?: string;
  nlink?: number;
  deletedAt?: string;
  [key: string]: unknown;
};

export type AccessKeyInfo = {
  id: string;
  name: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string | null;
  branchID: string | null;
  access: KeyAccess;
  ownerType: KeyOwnerType;
  parentKeyID: string | null;
  expiresAt: string | null;
  caseSensitive: boolean;
  storage: {
    bucket: string;
    region: string;
    endpointURL?: string;
    objectPrefix: string;
  };
};

export type StatResult = {
  revision: number;
  branchID: string;
  path: string;
  item: FileItem;
};

export type TreeOptions = BranchOption & { cursor?: string; limit?: number };

export type TreeResult = {
  revision: number;
  branchID: string;
  path: string;
  items: FileItem[];
  nextCursor: string | null;
};

export type MutationResult = {
  status: "committed";
  revision: number;
  item: FileItem;
};

export type WriteOptions = BranchOption & {
  contentType?: string;
  mkdirs?: boolean;
  mode?: number;
  overwrite?: boolean;
};

export type PatchOptions = BranchOption & { contentType?: string };

export type ReadRangeResult = {
  bytes: Uint8Array;
  start: number;
  end: number;
  totalSize: number;
};

export type StatManyEntry = {
  path: string;
  status: 200 | 404;
  item?: FileItem;
  error?: string;
};

export type StatManyResult = {
  revision: number;
  branchID: string;
  results: StatManyEntry[];
};

export type SyncReceipt = {
  synced: true;
  revision: number;
  branchID: string;
  syncedAt: string;
};

export type BranchConflict = {
  path: string;
  itemID: string;
  reason: string;
};

export type BranchConflictsResult = {
  sourceBranchID: string;
  targetBranchID: string;
  canLand: boolean;
  conflicts: BranchConflict[];
  createCount: number;
  updateCount: number;
  deleteCount: number;
};

export type RegionsResult = {
  regions: string[];
  multiZoneRegions: string[];
  highPerformanceRegions: string[];
};

export type AccessKeySummary = {
  id: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string | null;
  branchID: string | null;
  name: string;
  keyPrefix: string;
  access: KeyAccess;
  ownerType: KeyOwnerType;
  parentKeyID: string | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

export type CreatedAccessKey = AccessKeySummary & { secret: string };

export type CreateKeyInput = {
  name: string;
  access: KeyAccess;
  teamID?: string;
  workspaceID?: string;
  fileSpaceID?: string;
  ownerType?: KeyOwnerType;
  branchID?: string;
  expiresInSeconds?: number;
};

export type ListKeysOptions = { teamID?: string; workspaceID?: string };

export type RevokeKeyResult = { revoked: true; id: string; revokedIDs: string[] };

export type UploadLargeOptions = BranchOption & {
  sizeBytes: number;
  contentType?: string;
  mkdirs?: boolean;
  mode?: number;
};

export type MkdirOptions = BranchOption & { parents?: boolean; mode?: number };
export type SymlinkOptions = BranchOption & { parents?: boolean; mode?: number };
export type RenameOptions = BranchOption & { replace?: boolean };
export type DeleteOptions = BranchOption & { recursive?: boolean };

export type DeleteResult = {
  status: "committed";
  revision: number;
  deletedCount: number;
  itemID?: string;
};

export type BatchOperation =
  | { op: "mkdir"; path: string; parents?: boolean; mode?: number }
  | { op: "symlink"; path: string; target: string; parents?: boolean; mode?: number }
  | { op: "rename"; fromPath: string; toPath: string; replace?: boolean }
  | { op: "delete"; path: string; recursive?: boolean }
  | { op: "chmod"; path: string; mode: number }
  | { op: "put_inline"; path: string; contentBase64: string; contentType?: string; mkdirs?: boolean; mode?: number };

export type BatchOperationResult = {
  op: BatchOperation["op"];
  status: "committed";
  revision: number;
  item?: FileItem;
  itemID?: string;
  deletedCount?: number;
};

export type BatchResult = {
  revision: number;
  results: BatchOperationResult[];
};

export type BranchSummary = {
  id: string;
  parentBranchID: string | null;
  baseRevision: number;
  headRevision: number;
  createdBy: string | null;
  createdAt: string;
};

export type CreateBranchInput = { name: string; fromBranch?: string };

export type LandBranchOptions = {
  targetBranch?: string;
  strategy?: "fail" | "source_wins";
};

export type LandBranchResult = {
  landed: true;
  revision: number;
  appliedCount: number;
  targetBranchID: string;
  sourceBranchID: string;
};

export type FileVersionEntry = {
  id: string;
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  version: number;
  revision: number;
  name: string;
  parentItemID: string | null;
  kind: ItemKind;
  sizeBytes?: number;
  contentType?: string;
  mode?: number;
  linkTarget?: string;
  contentSha256?: string;
  encrypted?: boolean;
  dekVersion?: number;
  createdAt: string;
  [key: string]: unknown;
};

export type ListVersionsOptions = BranchOption & { limit?: number };

export type ListVersionsResult = {
  itemID: string;
  branchID: string;
  versions: FileVersionEntry[];
};

export type AcquireLockInput = BranchOption & {
  path: string;
  ownerID: string;
  lockType: LockType;
  rangeStart?: number;
  rangeEnd?: number;
  ttlSeconds?: number;
};

export type ReleaseLockInput = BranchOption & {
  path: string;
  ownerID: string;
};

export type FileLock = {
  fileSpaceID: string;
  branchID: string;
  itemID: string;
  ownerID: string;
  lockType: LockType;
  rangeStart: number;
  rangeEnd: number;
  expiresAt: string;
  updatedAt?: string;
};

export type LockConflict = {
  ownerID: string;
  lockType: LockType;
  rangeStart: number;
  rangeEnd: number;
  expiresAt: string;
};

export type EncryptionKeyInfo = {
  encryptionMode: EncryptionMode;
  dekVersion: number | null;
  dekBase64?: string;
};

export type RevisionEvent = {
  type?: "revision";
  revision: number;
  fileSpaceID?: string;
  branchID?: string;
  emittedAt?: string;
};

export type KeyRevokedEvent = {
  type: "key_revoked";
  fileSpaceID: string;
  keyIDs: string[];
  emittedAt: string;
  revision?: undefined;
};

export type FileEvent = RevisionEvent | KeyRevokedEvent;

export type SubscribeEventsOptions = BranchOption & {
  after?: number;
  signal?: AbortSignal;
};
