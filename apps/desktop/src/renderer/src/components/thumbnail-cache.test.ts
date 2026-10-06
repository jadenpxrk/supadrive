import { describe, expect, it } from "vitest";

import { ThumbnailCache, thumbnailRetryDelayMs } from "./thumbnail-cache";

describe("ThumbnailCache", () => {
  it("evicts the least recently used entry when it exceeds its entry limit", () => {
    const cache = new ThumbnailCache(2, 1024);
    cache.set("first", "a");
    cache.set("second", "b");
    expect(cache.get("first")).toBe("a");
    cache.set("third", "c");

    expect(cache.get("first")).toBe("a");
    expect(cache.get("second")).toBeUndefined();
    expect(cache.size).toBe(2);
  });

  it("does not retain a value larger than its byte limit", () => {
    const cache = new ThumbnailCache(2, 4);
    cache.set("large", "abc");

    expect(cache.get("large")).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});

describe("thumbnail retry policy", () => {
  it("uses exponential backoff with a maximum delay", () => {
    expect([1, 2, 3, 4, 5, 6].map(thumbnailRetryDelayMs)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
  });
});
