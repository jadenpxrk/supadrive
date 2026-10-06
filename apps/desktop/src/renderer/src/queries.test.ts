import { QueryClient, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestErrorKind } from "../../shared/request-errors";
import { hidePendingDeletes, markPendingDelete, queryClient } from "./queries";

describe("pending deletes", () => {
  it("hides a deleted item and its children in that Space until the delay passes", () => {
    const directory = {
      path: "/",
      entries: [
        { id: "/Reports", name: "Reports", path: "/Reports", kind: "directory" as const, sizeBytes: 0 },
        { id: "/Reports/q3.pdf", name: "q3.pdf", path: "/Reports/q3.pdf", kind: "file" as const, sizeBytes: 1 },
        { id: "/Reports 2", name: "Reports 2", path: "/Reports 2", kind: "directory" as const, sizeBytes: 0 },
      ],
    };
    markPendingDelete("space-a", "/Reports", 1_000);

    expect(hidePendingDeletes("space-a", directory, 2_000).entries.map((entry) => entry.path)).toEqual(["/Reports 2"]);
    expect(hidePendingDeletes("space-b", directory, 2_000).entries).toHaveLength(3);
    expect(hidePendingDeletes("space-a", directory, 40_000).entries).toHaveLength(3);
  });
});

describe("connection recovery", () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    client = new QueryClient({ defaultOptions: queryClient.getDefaultOptions() });
    client.mount();
  });

  afterEach(() => {
    client.unmount();
    client.clear();
    onlineManager.setOnline(true);
    vi.useRealTimers();
  });

  it("backs off up to 30 seconds, retains loaded data, and clears the failure on recovery", async () => {
    const queryKey = ["session"];
    client.setQueryData(queryKey, "loaded");
    const queryFn = vi.fn(async () => {
      if (queryFn.mock.calls.length < 8) throw new Error("fetch failed");
      return "reconnected";
    });
    const result = client.fetchQuery({ queryKey, queryFn, staleTime: 0 });
    await vi.advanceTimersByTimeAsync(0);

    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const calls = queryFn.mock.calls.length;
      expect(client.getQueryData(queryKey)).toBe("loaded");
      expect(client.getQueryState(queryKey)?.fetchFailureReason?.message).toBe("fetch failed");
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(queryFn).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(queryFn).toHaveBeenCalledTimes(calls + 1);
    }

    await expect(result).resolves.toBe("reconnected");
    expect(client.getQueryState(queryKey)?.fetchFailureReason).toBeNull();
  });

  it("resumes a paused request when the network returns", async () => {
    onlineManager.setOnline(false);
    const queryFn = vi.fn(async () => "connected");
    const result = client.fetchQuery({ queryKey: ["session"], queryFn });
    expect(queryFn).not.toHaveBeenCalled();
    onlineManager.setOnline(true);
    await expect(result).resolves.toBe("connected");
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("does not keep retrying an expired session", async () => {
    const error = new Error("Error invoking remote method 'supadrive:getSession': Error: Supadrive account request failed (401): authentication failed");
    const queryFn = vi.fn(async () => { throw error; });
    await expect(client.fetchQuery({ queryKey: ["session"], queryFn })).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(requestErrorKind(error)).toBe("session");
  });

  it.each([
    ["Supadrive API is unavailable at https://api.example.test/healthz: health check returned 503", "connection"],
    ["Supadrive account request failed (503): temporarily unavailable", "connection"],
    ["Supadrive account request failed (429): too many requests", "connection"],
    ["The operation was aborted due to timeout", "connection"],
    ["Supadrive account request failed (403): permission denied", "other"],
    ["Could not read a local file", "other"],
  ])("classifies %s as %s", (message, kind) => {
    expect(requestErrorKind(new Error(message))).toBe(kind);
  });
});
