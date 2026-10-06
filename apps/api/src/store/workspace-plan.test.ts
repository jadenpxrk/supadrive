import { describe, expect, it } from "vitest";

import { includedStorageBytes, inviteExpiry, planLimits, quotaAfterMemberJoin, workspacePlans } from "./workspace-plan.js";

describe("workspace plan limits", () => {
  it("maps plan names onto starter or business", () => {
    expect(planLimits("Supadrive Starter")).toEqual(workspacePlans.starter);
    expect(planLimits("starter")).toEqual(workspacePlans.starter);
    expect(planLimits("Supadrive Business")).toEqual(workspacePlans.business);
    expect(planLimits("  BUSINESS  ")).toEqual(workspacePlans.business);
  });

  it("includes 100 GB per starter seat and 400 GB per business seat", () => {
    expect(includedStorageBytes("Supadrive Starter", 1)).toBe(100_000_000_000);
    expect(includedStorageBytes("Supadrive Starter", 2)).toBe(200_000_000_000);
    expect(includedStorageBytes("Supadrive Business", 2)).toBe(800_000_000_000);
    expect(includedStorageBytes("Supadrive Starter", 0)).toBe(0);
    expect(includedStorageBytes("Supadrive Starter", -1)).toBe(0);
  });

  it("caps included storage at the plan maximum", () => {
    expect(includedStorageBytes("Supadrive Starter", 20)).toBe(workspacePlans.starter.maxBytes);
    expect(includedStorageBytes("Supadrive Business", 40)).toBe(workspacePlans.business.maxBytes);
  });

  it("grows quota with seats and never shrinks it", () => {
    expect(quotaAfterMemberJoin("Supadrive Starter", 100_000_000_000, 2)).toBe(200_000_000_000);
    expect(quotaAfterMemberJoin("Supadrive Starter", 200_000_000_000, 1)).toBe(200_000_000_000);
    expect(quotaAfterMemberJoin("Supadrive Starter", 500_000_000_000, 2)).toBe(500_000_000_000);
    expect(quotaAfterMemberJoin("Supadrive Starter", 900_000_000_000, 20)).toBe(workspacePlans.starter.maxBytes);
  });

  it("expires invites after 14 days", () => {
    expect(inviteExpiry(new Date("2026-01-01T00:00:00.000Z"))).toBe("2026-01-15T00:00:00.000Z");
  });
});
