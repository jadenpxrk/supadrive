import { describe, expect, it, vi } from "vitest";

import { collectObjectGarbage } from "./object-garbage-collector.js";

describe("collectObjectGarbage", () => {
  it("keeps failed deletions queued and removes successful ones", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const candidate = {
      fileSpaceID: "space-1",
      teamID: "team-1",
      bucket: "supadrive-test",
      region: "auto",
      storagePrefix: "tenants/team-1/workspace-1/space-1",
      objectKey: "tenants/team-1/workspace-1/space-1/objects/file",
      attempts: 0,
      nextAttemptAt: "2026-08-13T12:00:00.000Z",
      claimToken: "gc_claim",
      claimExpiresAt: "2026-08-13T12:10:00.000Z",
    };
    const claim = vi.fn()
      .mockResolvedValueOnce([candidate])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...candidate, attempts: 2 }])
      .mockResolvedValue([]);
    const retry = vi.fn().mockResolvedValue(undefined);
    const complete = vi.fn().mockResolvedValue(undefined);
    const store = {
      claimFileSpaceGarbageCandidates: claim,
      retryFileSpaceGarbageCandidate: retry,
      completeFileSpaceGarbageCandidate: complete,
    };
    const deleteObject = vi.fn().mockRejectedValueOnce(new Error("temporary outage")).mockResolvedValueOnce(undefined);

    await expect(collectObjectGarbage(store, { deleteObject })).resolves.toEqual({ deleted: 0, failed: 1 });
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ candidate, error: "temporary outage" }));

    await expect(collectObjectGarbage(store, { deleteObject })).resolves.toEqual({ deleted: 1, failed: 0 });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ objectKey: candidate.objectKey }));
    consoleError.mockRestore();
  });

  it("claims candidates, retries failures, and completes only after deletion", async () => {
    const candidate = {
      fileSpaceID: "space-1",
      teamID: "team-1",
      bucket: "supadrive-test",
      region: "auto",
      storagePrefix: "tenants/team-1/workspace-1/space-1",
      objectKey: "tenants/team-1/workspace-1/space-1/objects/file",
      attempts: 1,
      nextAttemptAt: "2026-08-13T12:00:00.000Z",
      claimToken: "gc_claim",
      claimExpiresAt: "2026-08-13T12:10:00.000Z",
    };
    const claim = vi.fn().mockResolvedValueOnce([candidate]).mockResolvedValue([]);
    const retry = vi.fn().mockResolvedValue(undefined);
    const complete = vi.fn().mockResolvedValue(undefined);
    const store = { claimFileSpaceGarbageCandidates: claim, retryFileSpaceGarbageCandidate: retry, completeFileSpaceGarbageCandidate: complete };
    const deleteObject = vi.fn().mockRejectedValueOnce(new Error("temporary outage"));

    await expect(collectObjectGarbage(store, { deleteObject }, undefined, {
      now: () => new Date("2026-08-13T12:00:00.000Z"),
    })).resolves.toEqual({ deleted: 0, failed: 1 });
    expect(retry).toHaveBeenCalledWith(expect.objectContaining({ candidate, error: "temporary outage" }));
    expect(complete).not.toHaveBeenCalled();

    claim.mockResolvedValueOnce([{ ...candidate, attempts: 2 }]);
    deleteObject.mockResolvedValueOnce(undefined);
    await expect(collectObjectGarbage(store, { deleteObject }, undefined, {
      now: () => new Date("2026-08-13T12:01:00.000Z"),
    })).resolves.toEqual({ deleted: 1, failed: 0 });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ objectKey: candidate.objectKey }));
  });

  it("bounds collection work to the configured batch count", async () => {
    const candidate = {
      fileSpaceID: "space-1",
      teamID: "team-1",
      bucket: "supadrive-test",
      region: "auto",
      storagePrefix: "tenants/team-1/workspace-1/space-1",
      objectKey: "tenants/team-1/workspace-1/space-1/objects/file",
      attempts: 0,
      nextAttemptAt: "2026-08-13T12:00:00.000Z",
      claimToken: "gc_claim",
      claimExpiresAt: "2026-08-13T12:10:00.000Z",
    };
    const claim = vi.fn().mockResolvedValue([candidate]);
    const store = {
      claimFileSpaceGarbageCandidates: claim,
      retryFileSpaceGarbageCandidate: vi.fn().mockResolvedValue(undefined),
      completeFileSpaceGarbageCandidate: vi.fn().mockResolvedValue(undefined),
    };
    const deleteObject = vi.fn().mockResolvedValue(undefined);

    await expect(collectObjectGarbage(store, { deleteObject }, undefined, {
      maxBatches: 2,
      now: () => new Date("2026-08-13T12:00:00.000Z"),
    })).resolves.toEqual({ deleted: 2, failed: 0 });
    expect(claim).toHaveBeenCalledTimes(2);
  });
});
