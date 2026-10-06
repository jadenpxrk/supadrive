import type { FileSpaceAccess, TeamRole } from "../contracts/account.js";
import type { StoredFileSpaceGrant } from "./account-store.js";
import { accessSatisfies, memberFileSpaceAccess } from "./workspace-membership.js";

export type FolderGrantAccess = Exclude<FileSpaceAccess, "none">;

export type StoredFolderGrant = {
  fileSpaceID: string;
  folderItemID: string;
  userID: string;
  access: FolderGrantAccess;
  createdAt: string;
};

export function itemAncestorChain(itemID: string | null, parentByItemID: Map<string, string | null>): string[] {
  const chain: string[] = [];
  let current = itemID;
  while (current && !chain.includes(current)) {
    chain.push(current);
    current = parentByItemID.get(current) ?? null;
  }
  return chain;
}

// The nearest folder grant on the chain wins; owners always write and the
// Space grant is the fallback, so a folder grant can widen or narrow access.
export function effectiveItemAccess(
  role: TeamRole,
  spaceGrant: StoredFileSpaceGrant | undefined,
  chain: string[],
  folderGrants: Map<string, FolderGrantAccess>,
): FileSpaceAccess {
  if (role === "owner") {
    return "write";
  }
  for (const itemID of chain) {
    const access = folderGrants.get(itemID);
    if (access) {
      return access;
    }
  }
  return memberFileSpaceAccess(role, spaceGrant);
}

// Connecting (read) succeeds with any folder grant even when the Space grant
// is none; Space-level write stays Space-grant/owner only.
export function canConnectToFileSpace(
  role: TeamRole,
  spaceGrant: StoredFileSpaceGrant | undefined,
  hasFolderGrant: boolean,
  minAccess: "read" | "write",
): boolean {
  if (accessSatisfies(memberFileSpaceAccess(role, spaceGrant), minAccess)) {
    return true;
  }
  return minAccess === "read" && hasFolderGrant;
}

// Keeps readable items plus every ancestor of a readable item, so paths stay
// rooted at the Space root (unreadable ancestors appear as empty shells).
export function visibleSnapshotItems<Item extends { id: string; parentItemID: string | null }>(
  items: Item[],
  canRead: (chain: string[]) => boolean,
): Item[] {
  const parentByItemID = new Map<string, string | null>(items.map((item) => [item.id, item.parentItemID]));
  const keep = new Set<string>();
  for (const item of items) {
    const chain = itemAncestorChain(item.id, parentByItemID);
    if (canRead(chain)) {
      for (const itemID of chain) {
        keep.add(itemID);
      }
    }
  }
  return items.filter((item) => keep.has(item.id));
}
