import { describe, expect, it } from "vitest";

import type { WorkspaceDirectory } from "./product-types";
import { filterInvites, filterMembers, formatBytes, storageUsagePercent, directoryFilespaces } from "./workspace-directory";

const directory: WorkspaceDirectory = {
  teamID: "team-1",
  teamName: "Studio",
  currentUserID: "owner-1",
  currentUserRole: "owner",
  usage: {
    plan: "Supadrive Starter",
    planID: "starter",
    planName: "Supadrive Starter",
    memberCount: 2,
    maxMembers: 10,
    usedBytes: 50_000_000_000,
    includedBytes: 200_000_000_000,
    quotaBytes: 200_000_000_000,
    maxBytes: 1_000_000_000_000,
  },
  members: [
    {
      userID: "owner-1",
      email: "owner@example.com",
      role: "owner",
      createdAt: "2026-01-01T00:00:00.000Z",
      access: [{ fileSpaceID: "space-1", fileSpaceName: "Editorial", access: "write" }],
    },
    {
      userID: "editor-1",
      email: "editor@example.com",
      name: "Ada",
      role: "member",
      createdAt: "2026-01-02T00:00:00.000Z",
      access: [{ fileSpaceID: "space-1", fileSpaceName: "Editorial", access: "read" }],
    },
  ],
  invites: [
    {
      id: "invite-1",
      teamID: "team-1",
      teamName: "Studio",
      email: "pending@example.com",
      role: "member",
      defaultAccess: "write",
      expiresAt: "2026-02-01T00:00:00.000Z",
      createdAt: "2026-01-03T00:00:00.000Z",
      status: "pending",
    },
  ],
};

describe("workspace directory filters", () => {
  it("filters members by search, role, and access", () => {
    expect(filterMembers(directory.members, {
      query: "ada", tab: "all", role: "all", access: "all",
    }).map((member) => member.email)).toEqual(["editor@example.com"]);
    expect(filterMembers(directory.members, {
      query: "", tab: "members", role: "owner", access: "all",
    })).toHaveLength(1);
    expect(filterMembers(directory.members, {
      query: "", tab: "all", role: "all", access: "read", filespaceID: "space-1",
    }).map((member) => member.email)).toEqual(["editor@example.com"]);
    expect(filterMembers(directory.members, {
      query: "", tab: "pending", role: "all", access: "all",
    })).toEqual([]);
  });

  it("filters pending invites and formats storage", () => {
    expect(filterInvites(directory.invites, {
      query: "pending", tab: "all", role: "all", access: "all",
    })).toHaveLength(1);
    expect(filterInvites(directory.invites, {
      query: "", tab: "members", role: "all", access: "all",
    })).toEqual([]);
    expect(filterInvites(directory.invites, {
      query: "", tab: "all", role: "owner", access: "all",
    })).toEqual([]);
    expect(filterInvites(directory.invites, {
      query: "", tab: "all", role: "all", access: "read",
    })).toEqual([]);
    expect(formatBytes(200_000_000_000)).toBe("200 GB");
    expect(storageUsagePercent(50_000_000_000, 200_000_000_000)).toBe(25);
    expect(directoryFilespaces(directory.members)).toEqual([
      { id: "space-1", name: "Editorial" },
    ]);
  });
});
