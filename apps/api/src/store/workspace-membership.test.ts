import { describe, expect, it } from "vitest";

import { accessSatisfies, canManageTeam, defaultGrantAccess, inviteStatus, memberFileSpaceAccess } from "./workspace-membership.js";

describe("workspace membership helpers", () => {
  it("classifies invite status from expiry and acceptance", () => {
    const pending = { expiresAt: "2026-01-15T00:00:00.000Z" };
    expect(inviteStatus(pending, new Date("2026-01-14T23:59:59.000Z"))).toBe("pending");
    expect(inviteStatus(pending, new Date("2026-01-15T00:00:00.000Z"))).toBe("expired");
    expect(inviteStatus({ ...pending, acceptedAt: "2026-01-02T00:00:00.000Z" }, new Date("2026-01-20T00:00:00.000Z"))).toBe("accepted");
  });

  it("gives owners write and members their grant or none", () => {
    expect(memberFileSpaceAccess("owner", undefined)).toBe("write");
    expect(memberFileSpaceAccess("member", undefined)).toBe("none");
    expect(memberFileSpaceAccess("member", {
      fileSpaceID: "space-1",
      teamID: "team-1",
      userID: "user-1",
      access: "read",
      createdAt: "2026-01-01T00:00:00.000Z",
    })).toBe("read");
  });

  it("checks minimum access", () => {
    expect(accessSatisfies("write", "write")).toBe(true);
    expect(accessSatisfies("read", "write")).toBe(false);
    expect(accessSatisfies("read", "read")).toBe(true);
    expect(accessSatisfies("write", "read")).toBe(true);
    expect(accessSatisfies("none", "read")).toBe(false);
  });

  it("treats only owners as managers and defaults grants to write", () => {
    expect(canManageTeam("owner")).toBe(true);
    expect(canManageTeam("member")).toBe(false);
    expect(defaultGrantAccess(undefined)).toBe("write");
    expect(defaultGrantAccess("read")).toBe("read");
  });
});
