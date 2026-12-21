import type { AccessKeySummary } from "../contracts/access-keys.js";
import type {
  EncryptionMode,
  FileSpace,
  GrantedFileSpaceAccess,
  StorageClass,
  Team,
  TeamRole,
  User,
  Workspace,
} from "../contracts/account.js";
import type { BranchSummary, FileVersionEntry } from "../contracts/branches.js";
import type { FileLockRecord, FileLockType } from "../contracts/files-api.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { SessionRecord } from "./account-store.js";

export { isObjectKeyUnderPrefix, prefixedID } from "./store-helpers.js";
export { objectKeyHasReference } from "./postgres-item-storage.js";

export function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export type UserRow = {
  id: string;
  email: string;
  name: string | null;
  created_at: Date | string;
};

export type SessionRow = {
  token: string;
  user_id: string;
  device_id: string;
  expires_at: Date | string;
};

export type TeamRow = {
  id: string;
  name: string;
  plan: string;
  quota_bytes: number | string;
  created_at: Date | string;
};

export type WorkspaceRow = {
  id: string;
  team_id: string;
  name: string;
  created_at: Date | string;
};

export type FileSpaceRow = {
  id: string;
  team_id: string;
  workspace_id: string;
  name: string;
  case_sensitive: boolean;
  encryption_mode: EncryptionMode;
  kms_key_arn: string | null;
  dek_version: number | string;
  storage_class?: StorageClass | null;
  region?: string | null;
  created_by: string;
  created_at: Date | string;
  purge_at: Date | string | null;
};

export const fileSpaceColumns = "id, team_id, workspace_id, name, case_sensitive, encryption_mode, kms_key_arn, dek_version, storage_class, region, created_by, created_at, purge_at";

export type AccessKeyRow = {
  id: string;
  team_id: string;
  workspace_id: string;
  file_space_id: string | null;
  is_admin: boolean | null;
  parent_key_id: string | null;
  owner_type: "user" | "workspace" | null;
  branch_id: string | null;
  name: string;
  key_prefix: string;
  access: GrantedFileSpaceAccess;
  created_by: string;
  created_at: Date | string;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  last_used_at: Date | string | null;
};

export const accessKeyColumns = `id, team_id, workspace_id, file_space_id, branch_id, name, key_prefix,
  access, is_admin, parent_key_id, owner_type, created_by, created_at, expires_at, revoked_at, last_used_at`;

export function accessKeyFromRow(row: AccessKeyRow): AccessKeySummary {
  return {
    id: row.id,
    teamID: row.team_id,
    workspaceID: row.workspace_id,
    fileSpaceID: row.file_space_id,
    branchID: row.branch_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    access: row.is_admin ? "admin" : row.access,
    ownerType: row.owner_type ?? "user",
    parentKeyID: row.parent_key_id ?? null,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    expiresAt: row.expires_at ? iso(row.expires_at) : null,
    revokedAt: row.revoked_at ? iso(row.revoked_at) : null,
    lastUsedAt: row.last_used_at ? iso(row.last_used_at) : null,
  };
}

export type InviteRow = {
  id: string;
  team_id: string;
  email: string;
  role: TeamRole;
  default_access: "read" | "write";
  invited_by_user_id: string;
  expires_at: Date | string;
  accepted_at: Date | string | null;
  created_at: Date | string;
};

export type StorageLocationRow = {
  bucket: string;
  region: string;
  endpoint_url: string | null;
  prefix: string;
  access_key_id_enc?: string | null;
  secret_access_key_enc?: string | null;
  iam_role_arn?: string | null;
  kms_key_arn?: string | null;
  is_custom?: boolean;
  updated_at?: Date | string | null;
};

export type FileSpaceItemRow = {
  id: string;
  file_space_id: string;
  branch_id: string;
  parent_item_id: string | null;
  kind: "file" | "folder" | "symlink";
  name: string;
  mode: number | null;
  link_target: string | null;
  version: number | string;
  size_bytes: number | string | null;
  content_type: string | null;
  modified_at: Date | string;
  object_key: string | null;
  object_etag: string | null;
  object_version_id: string | null;
  content_sha256: string | null;
  origin_item_id: string | null;
  inode_id?: string | null;
  encrypted: boolean;
  encryption_iv: string | null;
  dek_version: number | string | null;
  slab_offset: number | string | null;
  slab_length: number | string | null;
  chunk_size_bytes: number | string | null;
  source: string | null;
  workspace: string | null;
  bucket: string | null;
  region: string | null;
  endpoint: string | null;
  tags: string[] | null;
  upload_status: string | null;
  chunks: Array<Record<string, unknown>> | null;
  deleted_at?: Date | string | null;
};

export const fileSpaceItemColumns = `id, file_space_id, branch_id, parent_item_id, kind, name, mode, link_target, version,
  size_bytes, content_type, modified_at, object_key, object_etag, object_version_id, content_sha256, origin_item_id, inode_id,
  encrypted, encryption_iv, dek_version, slab_offset, slab_length, chunk_size_bytes, source, workspace, bucket, region, endpoint, tags, upload_status, chunks, deleted_at`;

export type BranchRow = {
  file_space_id: string;
  id: string;
  parent_branch_id: string | null;
  base_revision: number | string;
  head_revision: number | string;
  created_by: string | null;
  created_at: Date | string;
  deleted_at: Date | string | null;
};

export type FileVersionRow = {
  id: string;
  file_space_id: string;
  branch_id: string;
  item_id: string;
  version: number | string;
  revision: number | string;
  name: string;
  parent_item_id: string | null;
  kind: "file" | "folder" | "symlink";
  size_bytes: number | string | null;
  content_type: string | null;
  mode: number | null;
  link_target: string | null;
  object_key: string | null;
  object_etag: string | null;
  object_version_id: string | null;
  content_sha256: string | null;
  encrypted: boolean;
  encryption_iv: string | null;
  dek_version: number | string | null;
  slab_offset: number | string | null;
  slab_length: number | string | null;
  chunk_size_bytes: number | string | null;
  chunks: Array<Record<string, unknown>> | null;
  created_at: Date | string;
};

export const fileVersionColumns = `id, file_space_id, branch_id, item_id, version, revision, name, parent_item_id, kind,
  size_bytes, content_type, mode, link_target, object_key, object_etag, object_version_id, content_sha256,
  encrypted, encryption_iv, dek_version, slab_offset, slab_length, chunk_size_bytes, chunks, created_at`;

export type FileLockRow = {
  file_space_id: string;
  branch_id: string;
  item_id: string;
  owner_id: string;
  lock_type: FileLockType;
  range_start: number | string;
  range_end: number | string;
  expires_at: Date | string;
  updated_at: Date | string;
};

export const fileLockColumns = "file_space_id, branch_id, item_id, owner_id, lock_type, range_start, range_end, expires_at, updated_at";

export function branchFromRow(row: BranchRow): BranchSummary {
  return {
    id: row.id,
    parentBranchID: row.parent_branch_id,
    baseRevision: Number(row.base_revision),
    headRevision: Number(row.head_revision),
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  };
}

export function fileVersionFromRow(row: FileVersionRow): FileVersionEntry {
  return {
    id: row.id,
    fileSpaceID: row.file_space_id,
    branchID: row.branch_id,
    itemID: row.item_id,
    version: Number(row.version),
    revision: Number(row.revision),
    name: row.name,
    parentItemID: row.parent_item_id,
    kind: row.kind,
    ...(row.size_bytes == null ? {} : { sizeBytes: Number(row.size_bytes) }),
    ...(row.content_type == null ? {} : { contentType: row.content_type }),
    ...(row.mode == null ? {} : { mode: Number(row.mode) }),
    ...(row.link_target == null ? {} : { linkTarget: row.link_target }),
    ...(row.object_key == null ? {} : { objectKey: row.object_key }),
    ...(row.object_etag == null ? {} : { objectETag: row.object_etag }),
    ...(row.object_version_id == null ? {} : { objectVersionID: row.object_version_id }),
    ...(row.content_sha256 == null ? {} : { contentSha256: row.content_sha256 }),
    ...(row.encrypted ? { encrypted: true } : {}),
    ...(row.encryption_iv == null ? {} : { encryptionIV: row.encryption_iv }),
    ...(row.dek_version == null ? {} : { dekVersion: Number(row.dek_version) }),
    ...(row.slab_offset == null ? {} : { slabOffset: Number(row.slab_offset) }),
    ...(row.slab_length == null ? {} : { slabLength: Number(row.slab_length) }),
    ...(row.chunk_size_bytes == null ? {} : { chunkSizeBytes: Number(row.chunk_size_bytes) }),
    ...(row.chunks == null ? {} : { chunks: row.chunks }),
    createdAt: iso(row.created_at),
  };
}

export function userFromRow(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name ?? undefined,
    createdAt: iso(row.created_at),
  };
}

export function sessionFromRow(row: SessionRow): SessionRecord {
  return {
    token: row.token,
    userID: row.user_id,
    deviceID: row.device_id,
    expiresAt: iso(row.expires_at),
  };
}

export function teamFromRow(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    plan: row.plan,
    quotaBytes: Number(row.quota_bytes),
    createdAt: iso(row.created_at),
  };
}

export function workspaceFromRow(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    teamID: row.team_id,
    name: row.name,
    createdAt: iso(row.created_at),
  };
}

export function fileSpaceFromRow(row: FileSpaceRow): FileSpace {
  return {
    id: row.id,
    teamID: row.team_id,
    workspaceID: row.workspace_id,
    name: row.name,
    caseSensitive: row.case_sensitive,
    encryptionMode: row.encryption_mode,
    kmsKeyArn: row.kms_key_arn,
    dekVersion: Number(row.dek_version),
    storageClass: row.storage_class ?? "multi-zone",
    ...(row.region ? { region: row.region } : {}),
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
    ...(row.purge_at ? { purgeAt: iso(row.purge_at) } : {}),
  };
}

export function fileSpaceItemFromRow(row: FileSpaceItemRow): FileSpaceItem {
  return {
    id: row.id,
    fileSpaceID: row.file_space_id,
    branchID: row.branch_id,
    parentItemID: row.parent_item_id,
    kind: row.kind,
    name: row.name,
    ...(row.mode == null ? {} : { mode: Number(row.mode) }),
    ...(row.link_target == null ? {} : { linkTarget: row.link_target }),
    version: Number(row.version),
    ...(row.size_bytes == null ? {} : { sizeBytes: Number(row.size_bytes) }),
    ...(row.content_type == null ? {} : { contentType: row.content_type }),
    modifiedAt: iso(row.modified_at),
    ...(row.object_key == null ? {} : { objectKey: row.object_key }),
    ...(row.object_etag == null ? {} : { objectETag: row.object_etag }),
    ...(row.object_version_id == null ? {} : { objectVersionID: row.object_version_id }),
    ...(row.content_sha256 == null ? {} : { contentSha256: row.content_sha256 }),
    ...(row.origin_item_id == null ? {} : { originItemID: row.origin_item_id }),
    ...(row.inode_id == null ? {} : { inodeID: row.inode_id }),
    ...(row.encrypted ? { encrypted: true } : {}),
    ...(row.encryption_iv == null ? {} : { encryptionIV: row.encryption_iv }),
    ...(row.dek_version == null ? {} : { dekVersion: Number(row.dek_version) }),
    ...(row.slab_offset == null ? {} : { slabOffset: Number(row.slab_offset) }),
    ...(row.slab_length == null ? {} : { slabLength: Number(row.slab_length) }),
    ...(row.chunk_size_bytes == null ? {} : { chunkSizeBytes: Number(row.chunk_size_bytes) }),
    ...(row.source == null ? {} : { source: row.source }),
    ...(row.workspace == null ? {} : { workspace: row.workspace }),
    ...(row.bucket == null ? {} : { bucket: row.bucket }),
    ...(row.region == null ? {} : { region: row.region }),
    ...(row.endpoint == null ? {} : { endpoint: row.endpoint }),
    ...(row.tags == null ? {} : { tags: row.tags }),
    ...(row.upload_status == null ? {} : { uploadStatus: row.upload_status }),
    ...(row.chunks == null ? {} : { chunks: row.chunks }),
    ...(row.deleted_at == null ? {} : { deletedAt: iso(row.deleted_at) }),
  };
}

export function fileLockFromRow(row: FileLockRow): FileLockRecord {
  return {
    fileSpaceID: row.file_space_id,
    branchID: row.branch_id,
    itemID: row.item_id,
    ownerID: row.owner_id,
    lockType: row.lock_type,
    rangeStart: Number(row.range_start),
    rangeEnd: Number(row.range_end),
    expiresAt: iso(row.expires_at),
    updatedAt: iso(row.updated_at),
  };
}
