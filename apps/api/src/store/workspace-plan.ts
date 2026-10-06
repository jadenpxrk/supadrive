export type WorkspacePlanID = "starter" | "business";

export type WorkspacePlanLimits = {
  id: WorkspacePlanID;
  name: string;
  bytesPerSeat: number;
  maxMembers: number;
  maxBytes: number;
};

export const workspacePlans: Record<WorkspacePlanID, WorkspacePlanLimits> = {
  starter: {
    id: "starter",
    name: "Supadrive Starter",
    bytesPerSeat: 100_000_000_000,
    maxMembers: 10,
    maxBytes: 1_000_000_000_000,
  },
  business: {
    id: "business",
    name: "Supadrive Business",
    bytesPerSeat: 400_000_000_000,
    maxMembers: 25,
    maxBytes: 10_000_000_000_000,
  },
};

export const defaultWorkspacePlan = workspacePlans.starter;

export function planLimits(plan: string): WorkspacePlanLimits {
  const normalized = plan.trim().toLowerCase();
  if (normalized.includes("business")) {
    return workspacePlans.business;
  }
  return workspacePlans.starter;
}

export function includedStorageBytes(plan: string, memberCount: number): number {
  const limits = planLimits(plan);
  return Math.min(limits.maxBytes, Math.max(0, memberCount) * limits.bytesPerSeat);
}

export function quotaAfterMemberJoin(plan: string, currentQuotaBytes: number, memberCount: number): number {
  const limits = planLimits(plan);
  return Math.min(limits.maxBytes, Math.max(currentQuotaBytes, includedStorageBytes(plan, memberCount)));
}

export function inviteExpiry(now = new Date()): string {
  return new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
}
