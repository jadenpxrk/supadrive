type ThumbnailCacheEntry = {
  value: string;
  bytes: number;
};

const approximateStringBytes = (value: string): number => value.length * 2;

export const thumbnailCacheMaxEntries = 64;
export const thumbnailCacheMaxBytes = 16 * 1024 * 1024;
export const thumbnailRetryBaseDelayMs = 1_000;
export const thumbnailRetryMaxDelayMs = 30_000;

export function thumbnailRetryDelayMs(attempt: number): number {
  return Math.min(thumbnailRetryBaseDelayMs * 2 ** Math.max(0, attempt - 1), thumbnailRetryMaxDelayMs);
}

function thumbnailKey(filespaceID: string, entry: SpaceEntry): string {
  return `${filespaceID}:${entry.path}:${entry.sizeBytes}:${entry.contentVersion ?? ""}`;
}

export function cachedSpaceThumbnail(filespaceID: string, entry: SpaceEntry): string | undefined {
  return spaceThumbnailCache.get(thumbnailKey(filespaceID, entry));
}

export function requestSpaceThumbnail(filespaceID: string, entry: SpaceEntry, sharedOnly = false): Promise<string | null> {
  const key = thumbnailKey(filespaceID, entry);
  const cached = spaceThumbnailCache.get(key);
  if (cached !== undefined) return Promise.resolve(cached);
  const requestKey = `${key}:${sharedOnly}`;
  const existing = spaceThumbnailRequests.get(requestKey);
  if (existing) return existing;
  const request = window.supadrive.getSpaceThumbnail(entry.path, sharedOnly).then((thumbnail) => {
    if (thumbnail) spaceThumbnailCache.set(key, thumbnail);
    return thumbnail;
  }).catch(() => null).finally(() => { spaceThumbnailRequests.delete(requestKey); });
  spaceThumbnailRequests.set(requestKey, request);
  return request;
}

export class ThumbnailCache {
  private readonly entries = new Map<string, ThumbnailCacheEntry>();
  private bytes = 0;

  constructor(
    private readonly maxEntries = thumbnailCacheMaxEntries,
    private readonly maxBytes = thumbnailCacheMaxBytes,
  ) {}

  get(key: string): string | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: string): void {
    const bytes = approximateStringBytes(value);
    const previous = this.entries.get(key);
    if (previous) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    if (bytes > this.maxBytes) {
      return;
    }
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.entries.entries().next().value as [string, ThumbnailCacheEntry] | undefined;
      if (!oldest) {
        break;
      }
      this.entries.delete(oldest[0]);
      this.bytes -= oldest[1].bytes;
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

const spaceThumbnailRequests = new Map<string, Promise<string | null>>();
const spaceThumbnailCache = new ThumbnailCache();
import type { SpaceEntry } from "../../../shared/product-types";
