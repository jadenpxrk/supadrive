import type { FileSpaceAccess, GrantedFileSpaceAccess, TeamInvite, TeamRole } from "../contracts/account.js";
import type { StoredFileSpaceGrant, StoredTeamInvite } from "./account-store.js";

export function inviteStatus(invite: Pick<StoredTeamInvite, "acceptedAt" | "expiresAt">, now: Date): TeamInvite["status"] {
  if (invite.acceptedAt) {
    return "accepted";
  }
  if (Date.parse(invite.expiresAt) <= now.getTime()) {
    return "expired";
  }
  return "pending";
}

export function memberFileSpaceAccess(
  role: TeamRole,
  grant: StoredFileSpaceGrant | undefined,
): FileSpaceAccess {
  if (role === "owner") {
    return "write";
  }
  return grant?.access ?? "none";
}

export function accessSatisfies(access: FileSpaceAccess, minAccess: "read" | "write"): boolean {
  if (access === "none") {
    return false;
  }
  if (minAccess === "read") {
    return access === "read" || access === "write";
  }
  return access === "write";
}

export function canManageTeam(role: TeamRole): boolean {
  return role === "owner";
}

export function defaultGrantAccess(access: GrantedFileSpaceAccess | undefined): GrantedFileSpaceAccess {
  return access ?? "write";
}
