import { describe, expect, it } from "vitest";

import { S3StorageGrantIssuer } from "./s3-storage-grant-issuer.js";

describe("S3StorageGrantIssuer", () => {
  it("issues upload grants with a signed PUT URL and required content type header", async () => {
    const calls: Array<{ commandName: string; input: unknown; expiresIn: number; region: string }> = [];
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign(client, command, options) {
        calls.push({
          commandName: command.constructor.name,
          input: command.input,
          expiresIn: options.expiresIn,
          region: await client.config.region(),
        });
        return "https://supadrive-test.s3.amazonaws.com/object?X-Amz-Signature=test";
      },
    });

    const grant = await issuer.issue({
      operation: "upload",
      bucket: "supadrive-test",
      region: "us-east-1",
      objectKey: "tenants/team/workspace/filespace/objects/clip.mov",
      contentType: "video/quicktime",
      expiresAt: "2026-06-13T00:15:00.000Z",
    });

    expect(grant).toEqual({
      method: "PUT",
      url: "https://supadrive-test.s3.amazonaws.com/object?X-Amz-Signature=test",
      headers: { "Content-Type": "video/quicktime" },
      bucket: "supadrive-test",
      objectKey: "tenants/team/workspace/filespace/objects/clip.mov",
      expiresAt: "2026-06-13T00:15:00.000Z",
    });
    expect(calls).toEqual([{
      commandName: "PutObjectCommand",
      expiresIn: 900,
      input: {
        Bucket: "supadrive-test",
        Key: "tenants/team/workspace/filespace/objects/clip.mov",
        ContentType: "video/quicktime",
      },
      region: "us-east-1",
    }]);
  });

  it("signs and returns the exact declared upload length", async () => {
    const inputs: unknown[] = [];
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign(_client, command) { inputs.push(command.input); return "https://storage.test/upload"; },
    });
    const grant = await issuer.issue({
      operation: "upload", bucket: "supadrive-test", region: "us-east-1", objectKey: "uploads/file",
      contentType: "application/octet-stream", contentLength: 42, expiresAt: "2026-06-13T00:15:00.000Z",
    });
    expect(grant.headers).toEqual({ "Content-Type": "application/octet-stream", "Content-Length": "42" });
    expect(inputs).toEqual([{ Bucket: "supadrive-test", Key: "uploads/file", ContentType: "application/octet-stream", ContentLength: 42 }]);
  });

  it("issues download grants with a signed GET URL and no required headers", async () => {
    const calls: Array<{ commandName: string; input: unknown; expiresIn: number }> = [];
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign(_client, command, options) {
        calls.push({
          commandName: command.constructor.name,
          input: command.input,
          expiresIn: options.expiresIn,
        });
        return "https://supadrive-test.s3.amazonaws.com/object?X-Amz-Signature=test";
      },
    });

    const grant = await issuer.issue({
      operation: "download",
      bucket: "supadrive-test",
      region: "us-east-1",
      objectKey: "tenants/team/workspace/filespace/objects/clip.mov",
      expiresAt: "2026-06-13T00:10:00.000Z",
    });

    expect(grant.method).toBe("GET");
    expect(grant.headers).toEqual({});
    expect(calls).toEqual([{
      commandName: "GetObjectCommand",
      expiresIn: 600,
      input: {
        Bucket: "supadrive-test",
        Key: "tenants/team/workspace/filespace/objects/clip.mov",
      },
    }]);
  });

  it("binds authoritative downloads to the finalized object identity", async () => {
    const inputs: unknown[] = [];
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign(_client, command) {
        inputs.push(command.input);
        return "https://supadrive-test.s3.amazonaws.com/object?X-Amz-Signature=test";
      },
    });
    const grant = await issuer.issue({
      operation: "download", bucket: "supadrive-test", region: "us-east-1",
      objectKey: "objects/immutable.txt", etag: "\"etag-finalized\"", versionID: "version-finalized",
      expiresAt: "2026-06-13T00:10:00.000Z",
    });
    expect(grant.headers).toEqual({});
    expect(inputs).toEqual([{
      Bucket: "supadrive-test", Key: "objects/immutable.txt",
      VersionId: "version-finalized",
    }]);
  });

  it("issues head grants with a signed HEAD URL", async () => {
    const calls: Array<{ commandName: string; input: unknown; expiresIn: number }> = [];
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign(_client, command, options) {
        calls.push({
          commandName: command.constructor.name,
          input: command.input,
          expiresIn: options.expiresIn,
        });
        return "https://supadrive-test.s3.amazonaws.com/control.json?X-Amz-Signature=test";
      },
    });

    const grant = await issuer.issue({
      operation: "head",
      bucket: "supadrive-test",
      region: "us-east-1",
      objectKey: "tenants/team/workspace/filespace/control.json",
      expiresAt: "2026-06-13T00:05:00.000Z",
    });

    expect(grant.method).toBe("HEAD");
    expect(grant.headers).toEqual({});
    expect(calls).toEqual([{
      commandName: "HeadObjectCommand",
      expiresIn: 300,
      input: {
        Bucket: "supadrive-test",
        Key: "tenants/team/workspace/filespace/control.json",
      },
    }]);
  });

  it("rejects expired grants before signing", async () => {
    const issuer = new S3StorageGrantIssuer({
      now: () => new Date("2026-06-13T00:00:00.000Z"),
      async presign() {
        throw new Error("presign should not be called");
      },
    });

    await expect(issuer.issue({
      operation: "upload",
      bucket: "supadrive-test",
      region: "us-east-1",
      objectKey: "tenants/team/workspace/filespace/objects/clip.mov",
      expiresAt: "2026-06-12T23:59:59.000Z",
    })).rejects.toThrow("expiresAt must be in the future");
  });
});
