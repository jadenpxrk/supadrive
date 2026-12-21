import type { FileSpaceItem } from "../contracts/files.js";
import type { Database, Queryable } from "../db/postgres.js";
import type { StorageGrantContext } from "./account-store.js";
import { branchAncestorChain, isItemNeededByActiveChildBranches } from "./branch-logic.js";
import {
  DEFAULT_BRANCH_ID,
  countInodeLinks,
  itemNameKey,
  resolvePathsFromSnapshot,
  type FileSpaceItemPage,
  type FileSpaceScopeInput,
  type FileSpaceSnapshot,
  type ResolvedFileSpacePaths,
} from "./file-space-store.js";
import {
  fileSpaceItemColumns,
  fileSpaceItemFromRow,
  fileVersionColumns,
  fileVersionFromRow,
  type FileSpaceItemRow,
  type FileVersionRow,
} from "./postgres-account-rows.js";
import { activeBranchesForSpace, effectiveItemsForBranch } from "./postgres-item-storage.js";
import { accessSatisfies } from "./workspace-membership.js";

export type ReadWithRevisionFence = <T extends { revision: number }>(
  fileSpaceID: string,
  run: (db: { query: Database["query"]; transaction: Database["transaction"] }) => Promise<T>,
  minRevision?: number,
) => Promise<T>;

export type FileSpaceQueryHost = {
  database: Database;
  readWithRevisionFence: ReadWithRevisionFence;
  visibleItemsFor(userID: string, teamID: string, fileSpaceID: string, items: FileSpaceItem[]): Promise<FileSpaceItem[]>;
  effectiveAccessFor(userID: string, teamID: string, fileSpaceID: string, itemID: string): Promise<"none" | "read" | "write">;
};

export async function queryInodeLinkCounts(
  client: Queryable,
  fileSpaceID: string,
  branchID: string,
  inodeIDs: string[],
): Promise<Record<string, number>> {
  if (inodeIDs.length === 0) return {};
  const rows = (await client.query<{ inode_id: string; cnt: number | string }>(`
    SELECT inode_id, count(*) AS cnt
    FROM supadrive_file_space_items
    WHERE file_space_id = $1 AND branch_id = $2 AND inode_id = ANY($3::text[]) AND deleted_at IS NULL
    GROUP BY inode_id
  `, [fileSpaceID, branchID, inodeIDs])).rows;
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.inode_id] = Number(row.cnt);
  return counts;
}

export async function fileSpaceSnapshot(
  host: FileSpaceQueryHost,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & { systemView?: boolean; branchID?: string },
): Promise<FileSpaceSnapshot> {
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  const snapshot = await host.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
    const revision = Number((await client.query<{ revision: number | string }>(`
      SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
    `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
    if (branchID !== DEFAULT_BRANCH_ID) {
      const activeBranches = await activeBranchesForSpace(client, input.fileSpaceID);
      if (activeBranches.has(branchID)) {
        const items = await effectiveItemsForBranch(client, input.fileSpaceID, branchID);
        return { revision, items };
      }
    }
    const items = (await client.query<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND branch_id = $2 AND deleted_at IS NULL
      ORDER BY id
    `, [input.fileSpaceID, branchID])).rows.map(fileSpaceItemFromRow);
    return { revision, items };
  }));
  if (input.systemView || context.fullSpaceAccess) {
    return snapshot;
  }
  return { ...snapshot, items: await host.visibleItemsFor(context.user.id, input.teamID, input.fileSpaceID, snapshot.items) };
}

export async function listFileSpaceItems(
  host: FileSpaceQueryHost,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    branchID?: string;
    parentItemID?: string | null;
    cursor?: string;
    limit: number;
  },
): Promise<FileSpaceItemPage> {
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  if (!context.fullSpaceAccess || branchID !== DEFAULT_BRANCH_ID) {
    const snapshot = await fileSpaceSnapshot(host, context, { ...input, branchID });
    const filtered = snapshot.items
      .filter((item) => input.parentItemID === undefined || item.parentItemID === input.parentItemID)
      .filter((item) => input.cursor === undefined || item.id > input.cursor);
    const hasMore = filtered.length > input.limit;
    const items = filtered.slice(0, input.limit);
    return {
      revision: snapshot.revision,
      items,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
    };
  }
  return await host.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
    const revision = Number((await client.query<{ revision: number | string }>(`
      SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
    `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
    const conditions = ["file_space_id = $1", "branch_id = $2", "deleted_at IS NULL"];
    const params: unknown[] = [input.fileSpaceID, branchID];
    if (input.parentItemID === null) {
      conditions.push("parent_item_id IS NULL");
    } else if (input.parentItemID !== undefined) {
      params.push(input.parentItemID);
      conditions.push(`parent_item_id = $${params.length}`);
    }
    if (input.cursor !== undefined) {
      params.push(input.cursor);
      conditions.push(`id > $${params.length}`);
    }
    params.push(input.limit + 1);
    const rows = (await client.query<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE ${conditions.join(" AND ")}
      ORDER BY id ASC
      LIMIT $${params.length}
    `, params)).rows.map(fileSpaceItemFromRow);
    const hasMore = rows.length > input.limit;
    const items = rows.slice(0, input.limit);
    return {
      revision,
      items,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1]!.id : null,
    };
  }));
}

export async function resolveFileSpacePaths(
  host: FileSpaceQueryHost,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    branchID?: string;
    paths: string[][];
    includeLinkCounts?: boolean;
  },
): Promise<ResolvedFileSpacePaths> {
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  const caseSensitive = Boolean(context.fileSpace.caseSensitive);
  if (branchID !== DEFAULT_BRANCH_ID || !context.fullSpaceAccess) {
    const snapshot = await fileSpaceSnapshot(host, context, { ...input, branchID });
    return resolvePathsFromSnapshot(snapshot, input.paths, caseSensitive, input.includeLinkCounts);
  }
  return await host.readWithRevisionFence(input.fileSpaceID, async (db) => db.transaction(async (client) => {
    const revision = Number((await client.query<{ revision: number | string }>(`
      SELECT revision FROM supadrive_file_space_revisions WHERE file_space_id = $1
    `, [input.fileSpaceID])).rows[0]?.revision ?? 0);
    const maxDepth = input.paths.reduce((max, segments) => Math.max(max, segments.length), 0);
    const items: Array<FileSpaceItem | null> = Array(input.paths.length).fill(null);
    let frontier = input.paths.flatMap((segments, index) => segments.length > 0 ? [{ index, parentID: "" }] : []);
    for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
      const grouped = new Map<string, Set<string>>();
      for (const entry of frontier) {
        const key = itemNameKey(input.paths[entry.index]![depth]!, caseSensitive);
        const group = grouped.get(entry.parentID) ?? new Set<string>();
        group.add(key);
        grouped.set(entry.parentID, group);
      }
      const resolved = new Map<string, FileSpaceItem>();
      for (const [parentID, keySet] of grouped) {
        const rows = (await client.query<FileSpaceItemRow>(`
          SELECT ${fileSpaceItemColumns}
          FROM supadrive_file_space_items
          WHERE file_space_id = $1 AND branch_id = $2 AND coalesce(parent_item_id, '') = $3
            AND name_key = ANY($4::text[]) AND deleted_at IS NULL
        `, [input.fileSpaceID, branchID, parentID, [...keySet]])).rows;
        for (const row of rows) {
          const item = fileSpaceItemFromRow(row);
          resolved.set(`${parentID}\0${itemNameKey(item.name, caseSensitive)}`, item);
        }
      }
      const nextFrontier: Array<{ index: number; parentID: string }> = [];
      for (const entry of frontier) {
        const segments = input.paths[entry.index]!;
        const match = resolved.get(`${entry.parentID}\0${itemNameKey(segments[depth]!, caseSensitive)}`);
        if (!match) continue;
        if (depth === segments.length - 1) {
          items[entry.index] = match;
        } else if (match.kind === "folder") {
          nextFrontier.push({ index: entry.index, parentID: match.id });
        }
      }
      frontier = nextFrontier;
    }
    const linkCounts = input.includeLinkCounts
      ? await queryInodeLinkCounts(client, input.fileSpaceID, branchID, [...new Set(items.flatMap((item) => item?.inodeID ? [item.inodeID] : []))])
      : {};
    return { revision, items, linkCounts };
  }));
}

export async function fileSpaceInodeLinkCounts(
  host: FileSpaceQueryHost,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & {
    branchID?: string;
    inodeIDs: string[];
  },
): Promise<Record<string, number>> {
  const uniqueInodeIDs = [...new Set(input.inodeIDs.filter(Boolean))];
  if (uniqueInodeIDs.length === 0) return {};
  const branchID = input.branchID ?? context.accessKeyBranchID ?? DEFAULT_BRANCH_ID;
  if (branchID !== DEFAULT_BRANCH_ID || !context.fullSpaceAccess) {
    const snapshot = await fileSpaceSnapshot(host, context, { ...input, branchID });
    return countInodeLinks(snapshot.items, uniqueInodeIDs);
  }
  return await queryInodeLinkCounts({ query: host.database.readQuery.bind(host.database) }, input.fileSpaceID, branchID, uniqueInodeIDs);
}

export async function findAuthorizedObjectIdentity(
  host: FileSpaceQueryHost,
  context: StorageGrantContext,
  input: FileSpaceScopeInput & { objectKey: string },
): Promise<{ versionID?: string; etag?: string } | null> {
  const authorize = async (item: FileSpaceItem, direct: boolean): Promise<{ versionID?: string; etag?: string } | null> => {
    if (context.accessKeyBranchID && (item.branchID ?? DEFAULT_BRANCH_ID) !== context.accessKeyBranchID) {
      return null;
    }
    if (!context.fullSpaceAccess && !accessSatisfies(await host.effectiveAccessFor(context.user.id, input.teamID, input.fileSpaceID, item.id), "read")) {
      return null;
    }
    return direct ? { versionID: item.objectVersionID, etag: item.objectETag } : {};
  };
  const directRows = (await host.database.readQuery<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items
    WHERE file_space_id = $1 AND object_key = $2 AND deleted_at IS NULL
  `, [input.fileSpaceID, input.objectKey])).rows.map(fileSpaceItemFromRow);
  for (const item of directRows) {
    const authorized = await authorize(item, true);
    if (authorized) return authorized;
  }
  const chunkBaseMatch = /^(.*)\.chunk-\d{6}$/.exec(input.objectKey);
  if (chunkBaseMatch) {
    const parentRows = (await host.database.readQuery<FileSpaceItemRow>(`
      SELECT ${fileSpaceItemColumns}
      FROM supadrive_file_space_items
      WHERE file_space_id = $1 AND object_key = $2 AND deleted_at IS NULL
    `, [input.fileSpaceID, chunkBaseMatch[1]])).rows.map(fileSpaceItemFromRow);
    for (const item of parentRows) {
      if (!(item.chunks ?? []).some((chunk) => chunk.key === input.objectKey)) continue;
      const authorized = await authorize(item, false);
      if (authorized) return authorized;
    }
  }
  const legacyChunkRows = (await host.database.readQuery<FileSpaceItemRow>(`
    SELECT ${fileSpaceItemColumns}
    FROM supadrive_file_space_items
    WHERE file_space_id = $1 AND chunks IS NOT NULL AND deleted_at IS NULL
  `, [input.fileSpaceID])).rows.map(fileSpaceItemFromRow);
  for (const item of legacyChunkRows) {
    if (!(item.chunks ?? []).some((chunk) => chunk.key === input.objectKey)) continue;
    const authorized = await authorize(item, false);
    if (authorized) return authorized;
  }
  const readClient: Queryable = { query: host.database.readQuery.bind(host.database) };
  const activeBranches = await activeBranchesForSpace(readClient, input.fileSpaceID);
  const versionRows = (await host.database.readQuery<FileVersionRow>(`
    SELECT ${fileVersionColumns}
    FROM supadrive_file_versions
    WHERE file_space_id = $1 AND object_key = $2
  `, [input.fileSpaceID, input.objectKey])).rows.map(fileVersionFromRow);
  for (const version of versionRows) {
    if (!activeBranches.has(version.branchID)) continue;
    const itemRow = (await host.database.readQuery<{ deleted_at: Date | string | null }>(`
      SELECT deleted_at FROM supadrive_file_space_items WHERE id = $1 AND file_space_id = $2
    `, [version.itemID, input.fileSpaceID])).rows[0];
    if ((!itemRow || itemRow.deleted_at) && !isItemNeededByActiveChildBranches({ branches: activeBranches, itemBranchID: version.branchID, itemDeleteRevision: null })) {
      continue;
    }
    if (context.accessKeyBranchID && version.branchID !== context.accessKeyBranchID) {
      const chain = branchAncestorChain(activeBranches, context.accessKeyBranchID);
      if (!chain.some((b) => b.id === version.branchID)) continue;
    }
    if (!context.fullSpaceAccess && !accessSatisfies(await host.effectiveAccessFor(context.user.id, input.teamID, input.fileSpaceID, version.itemID), "read")) {
      continue;
    }
    return { versionID: version.objectVersionID, etag: version.objectETag };
  }
  return null;
}

export async function findBlobBySha256(
  database: Database,
  input: FileSpaceScopeInput & { contentSha256: string },
): Promise<{ objectKey: string; sizeBytes: number; contentSha256: string; dekVersion?: number } | null> {
  const row = (await database.readQuery<{ object_key: string; size_bytes: number | string; content_sha256: string; dek_version: number | string | null }>(`
    SELECT object_key, size_bytes, content_sha256, dek_version
    FROM supadrive_blobs
    WHERE file_space_id = $1 AND content_sha256 = $2 AND ref_count > 0
    LIMIT 1
  `, [input.fileSpaceID, input.contentSha256])).rows[0];
  if (!row) return null;
  return {
    objectKey: row.object_key,
    sizeBytes: Number(row.size_bytes),
    contentSha256: row.content_sha256,
    ...(row.dek_version == null ? {} : { dekVersion: Number(row.dek_version) }),
  };
}
