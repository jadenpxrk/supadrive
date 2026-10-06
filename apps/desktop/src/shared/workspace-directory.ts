import type { WorkspaceDirectory, WorkspaceInvite, WorkspaceMember, WorkspaceRole } from "./product-types";

export type DirectoryTab = "all" | "members" | "pending";
export type RoleFilter = "all" | WorkspaceRole;
export type AccessFilter = "all" | "write" | "read" | "none";

export type DirectoryFilter = {
  query: string;
  tab: DirectoryTab;
  role: RoleFilter;
  access: AccessFilter;
  filespaceID?: string;
};

export const emptyWorkspaceDirectory: WorkspaceDirectory = {
  teamID: "",
  teamName: "",
  currentUserID: "",
  currentUserRole: "member",
  usage: {
    plan: "Supadrive Starter",
    planID: "starter",
    planName: "Supadrive Starter",
    memberCount: 0,
    maxMembers: 10,
    usedBytes: 0,
    includedBytes: 0,
    quotaBytes: 0,
    maxBytes: 0,
  },
  members: [],
  invites: [],
};

export function matchesQuery(haystack: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return haystack.toLowerCase().includes(needle);
}

export function filterMembers(members: WorkspaceMember[], filter: DirectoryFilter): WorkspaceMember[] {
  return members.filter((member) => {
    if (filter.tab === "pending") {
      return false;
    }
    if (filter.role !== "all" && member.role !== filter.role) {
      return false;
    }
    if (!matchesQuery(`${member.email} ${member.name ?? ""} ${member.role}`, filter.query)) {
      return false;
    }
    if (filter.access === "all") {
      return true;
    }
    const access = filter.filespaceID
      ? member.access.find((entry) => entry.fileSpaceID === filter.filespaceID)?.access ?? "none"
      : member.role === "owner"
        ? "write"
        : member.access.some((entry) => entry.access === filter.access)
          ? filter.access
          : member.access.every((entry) => entry.access === "none")
            ? "none"
            : "other";
    if (filter.filespaceID) {
      return access === filter.access;
    }
    if (filter.access === "write") {
      return member.role === "owner" || member.access.some((entry) => entry.access === "write");
    }
    if (filter.access === "read") {
      return member.access.some((entry) => entry.access === "read");
    }
    return member.role !== "owner" && member.access.every((entry) => entry.access === "none");
  });
}

export function filterInvites(invites: WorkspaceInvite[], filter: DirectoryFilter): WorkspaceInvite[] {
  if (filter.tab === "members") {
    return [];
  }
  if (filter.role === "owner") {
    return [];
  }
  return invites.filter((invite) => {
    if (filter.access === "none") {
      return false;
    }
    if (filter.access !== "all" && invite.defaultAccess !== filter.access) {
      return false;
    }
    return matchesQuery(`${invite.email} ${invite.status} ${invite.teamName}`, filter.query);
  });
}

export function directoryFilespaces(members: WorkspaceMember[]): Array<{ id: string; name: string }> {
  const spaces = new Map<string, string>();
  for (const member of members) {
    for (const entry of member.access) {
      spaces.set(entry.fileSpaceID, entry.fileSpaceName);
    }
  }
  return [...spaces.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export const workspacePlanCatalog = [
  {
    id: "starter" as const,
    name: "Supadrive Starter",
    bytesPerSeat: 100_000_000_000,
    maxMembers: 10,
    maxBytes: 1_000_000_000_000,
  },
  {
    id: "business" as const,
    name: "Supadrive Business",
    bytesPerSeat: 400_000_000_000,
    maxMembers: 25,
    maxBytes: 10_000_000_000_000,
  },
];

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = value >= 10 || unit === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function storageUsagePercent(usedBytes: number, capBytes: number): number {
  if (capBytes <= 0) {
    return 0;
  }
  return Math.min(100, Math.round((usedBytes / capBytes) * 100));
}
