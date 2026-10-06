import { describe, expect, it } from "vitest";

import { S3FileSpaceObjectStore } from "./s3-file-space-object-store.js";

describe("S3FileSpaceObjectStore", () => {
  it("deletes the exact object version when one was recorded", async () => {
    const commands: unknown[] = [];
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send(command) {
          commands.push(command);
          return commands.length === 1
            ? { IsTruncated: false, Versions: [{ Key: "objects/file", VersionId: "version-1" }] } as never
            : {} as never;
        },
      }),
    });

    await store.deleteObject({
      bucket: "supadrive-test", region: "auto", objectKey: "objects/file", versionID: "version-1",
    });

    expect(commands).toHaveLength(2);
    expect(commands[1]).toMatchObject({ input: { Bucket: "supadrive-test", Key: "objects/file", VersionId: "version-1" } });
  });

  it("enumerates all versions when a candidate has no recorded version", async () => {
    const commands: unknown[] = [];
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send(command) {
          commands.push(command);
          if (commands.length === 1) {
            return {
              IsTruncated: false,
              Versions: [{ Key: "objects/file", VersionId: "version-1" }],
              DeleteMarkers: [{ Key: "objects/file", VersionId: "marker-1" }],
            } as never;
          }
          return {} as never;
        },
      }),
    });

    await store.deleteObject({ bucket: "supadrive-test", region: "auto", objectKey: "objects/file" });

    expect(commands).toHaveLength(3);
    expect(commands[1]).toMatchObject({ input: { Bucket: "supadrive-test", Key: "objects/file", VersionId: "version-1" } });
    expect(commands[2]).toMatchObject({ input: { Bucket: "supadrive-test", Key: "objects/file", VersionId: "marker-1" } });
  });

  it("falls back to an ordinary delete for unversioned buckets", async () => {
    const commands: unknown[] = [];
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send(command) {
          commands.push(command);
          return commands.length === 1 ? { IsTruncated: false } as never : {} as never;
        },
      }),
    });

    await store.deleteObject({ bucket: "supadrive-test", region: "auto", objectKey: "objects/file" });

    expect(commands).toHaveLength(2);
    expect(commands[1]).toMatchObject({ input: { Bucket: "supadrive-test", Key: "objects/file" } });
  });

  it("uses an ordinary delete for hosted R2 without listing versions", async () => {
    const commands: unknown[] = [];
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send(command) {
          commands.push(command);
          return {} as never;
        },
      }),
    });

    await store.deleteObject({
      bucket: "supadrive-r2", region: "auto", endpointURL: "https://account.r2.cloudflarestorage.com",
      objectKey: "objects/file", versionID: "unexpected-version",
    });

    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ input: { Bucket: "supadrive-r2", Key: "objects/file" } });
  });

  it("rejects finalized uploads without an ETag", async () => {
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send() {
          return { ContentLength: 4 } as never;
        },
      }),
    });

    await expect(store.verifyUploadedObject({
      bucket: "supadrive-test", region: "auto", objectKey: "uploads/file", expectedSizeBytes: 4,
    })).rejects.toThrow("uploaded object etag is unavailable");
  });

  it("accepts unversioned objects from R2 and similar S3-compatible stores", async () => {
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send() {
          return { ContentLength: 4, ETag: "\"etag\"", VersionId: "null" } as never;
        },
      }),
    });
    await expect(store.verifyUploadedObject({
      bucket: "supadrive-test", region: "auto", objectKey: "uploads/file", expectedSizeBytes: 4,
    })).resolves.toEqual({ etag: "\"etag\"" });
  });

  it("returns the verified ETag and VersionId when the store versions objects", async () => {
    const store = new S3FileSpaceObjectStore({
      clientFactory: () => ({
        async send() {
          return { ContentLength: 4, ETag: "\"etag\"", VersionId: "version-1" } as never;
        },
      }),
    });
    await expect(store.verifyUploadedObject({
      bucket: "supadrive-test", region: "us-east-1", objectKey: "uploads/file", expectedSizeBytes: 4,
    })).resolves.toEqual({ etag: "\"etag\"", versionID: "version-1" });
  });
});
