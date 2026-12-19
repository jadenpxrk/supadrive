import { createHash } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import type { DeleteObjectInput, FileSpaceObjectStore, ObjectIdentity, PutControlManifestInput, PutObjectInput, VerifyUploadedObjectInput } from "./file-space-object-store.js";
import { objectStoreClient, type ObjectStoreCredentials } from "./object-store-client.js";

type ObjectStoreSendClient = Pick<S3Client, "send">;
type ObjectStoreClientInput = { region: string; endpointURL?: string; credentials?: ObjectStoreCredentials };

export class S3FileSpaceObjectStore implements FileSpaceObjectStore {
  async getObject(input: DeleteObjectInput): Promise<Uint8Array | null> {
    try {
      const response = await this.clientFactory(input).send(new GetObjectCommand({ Bucket: input.bucket, Key: input.objectKey }));
      return response.Body ? await response.Body.transformToByteArray() : null;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async putObject(input: PutObjectInput): Promise<ObjectIdentity> {
    const response = await this.clientFactory(input).send(new PutObjectCommand({
      Bucket: input.bucket,
      Key: input.objectKey,
      Body: input.body,
      ...(input.contentType ? { ContentType: input.contentType } : {}),
    }));
    const versionID = response.VersionId && response.VersionId !== "null" ? response.VersionId : undefined;
    return {
      etag: response.ETag ?? `"${createHash("md5").update(input.body).digest("hex")}"`,
      ...(versionID ? { versionID } : {}),
    };
  }

  async getThumbnail(input: DeleteObjectInput): Promise<Uint8Array | null> {
    return await this.getObject(input);
  }

  async putThumbnail(input: DeleteObjectInput & { body: Uint8Array }): Promise<void> {
    await this.clientFactory(input).send(new PutObjectCommand({
      Bucket: input.bucket, Key: input.objectKey, Body: input.body, ContentType: "image/jpeg",
    }));
  }

  private readonly clientFactory: (input: ObjectStoreClientInput) => ObjectStoreSendClient;

  constructor(options: {
    clientFactory?: (input: ObjectStoreClientInput) => ObjectStoreSendClient;
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
  } = {}) {
    this.clientFactory = options.clientFactory ?? ((input) => objectStoreClient({
      region: input.region,
      endpointURL: input.endpointURL,
      accessKeyId: input.credentials?.accessKeyId ?? options.accessKeyId,
      secretAccessKey: input.credentials?.secretAccessKey ?? options.secretAccessKey,
      sessionToken: input.credentials ? input.credentials.sessionToken : options.sessionToken,
    }));
  }

  async deleteObject(input: DeleteObjectInput): Promise<void> {
    const client = this.clientFactory(input);
    // Cloudflare R2 does not implement ListObjectVersions. Hosted R2 is
    // unversioned, so an ordinary delete is the complete operation there.
    if (isCloudflareR2Endpoint(input.endpointURL)) {
      await client.send(new DeleteObjectCommand({
        Bucket: input.bucket,
        Key: input.objectKey,
      }));
      return;
    }

    // A candidate key is unreferenced as a whole, even when one version was
    // recorded. Remove every version and delete marker for this exact key,
    // then use an ordinary delete for unversioned S3-compatible buckets that
    // return no versions.
    let keyMarker: string | undefined;
    let versionIDMarker: string | undefined;
    let foundVersion = false;
    for (let page = 0; page < 100; page += 1) {
      const response = await client.send(new ListObjectVersionsCommand({
        Bucket: input.bucket,
        Prefix: input.objectKey,
        ...(keyMarker ? { KeyMarker: keyMarker } : {}),
        ...(versionIDMarker ? { VersionIdMarker: versionIDMarker } : {}),
      }));
      const versions = [
        ...(response.Versions ?? []),
        ...(response.DeleteMarkers ?? []),
      ].filter((version) => version.Key === input.objectKey && version.VersionId);
      for (const version of versions) {
        foundVersion = true;
        await client.send(new DeleteObjectCommand({
          Bucket: input.bucket,
          Key: input.objectKey,
          VersionId: version.VersionId,
        }));
      }
      if (!response.IsTruncated) break;
      if (!response.NextKeyMarker && !response.NextVersionIdMarker) {
        throw new Error("object version listing did not advance");
      }
      keyMarker = response.NextKeyMarker;
      versionIDMarker = response.NextVersionIdMarker;
      if (page === 99) throw new Error("object has too many versions to collect");
    }
    if (!foundVersion) {
      await client.send(new DeleteObjectCommand({
        Bucket: input.bucket,
        Key: input.objectKey,
        ...(input.versionID ? { VersionId: input.versionID } : {}),
      }));
    }
  }
  async getControlManifest(input: Omit<PutControlManifestInput, "body" | "revision">): Promise<{ body: string; etag?: string } | null> {
    try {
      const response = await this.clientFactory(input).send(new GetObjectCommand({ Bucket: input.bucket, Key: input.objectKey }));
      return { body: response.Body ? await response.Body.transformToString() : "", etag: response.ETag };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async verifyUploadedObject(input: VerifyUploadedObjectInput): Promise<{ etag: string; versionID?: string }> {
    const response = await this.clientFactory(input).send(new HeadObjectCommand({ Bucket: input.bucket, Key: input.objectKey }));
    if (response.ContentLength !== input.expectedSizeBytes) {
      throw new Error("uploaded object size mismatch");
    }
    if (!response.ETag) {
      throw new Error("uploaded object etag is unavailable");
    }
    const versionID = response.VersionId && response.VersionId !== "null"
      ? response.VersionId
      : undefined;
    return { etag: response.ETag, versionID };
  }

  async claimControlManifest(input: Omit<PutControlManifestInput, "revision"> & { expectedETag: string }): Promise<void> {
    try {
      await this.clientFactory(input).send(new PutObjectCommand({
        Bucket: input.bucket, Key: input.objectKey, ContentType: "application/vnd.supadrive.namespace+json",
        Body: input.body, IfMatch: input.expectedETag,
      }));
    } catch (error) {
      if (isPreconditionFailed(error)) throw new Error("legacy control manifest changed during bootstrap");
      throw error;
    }
  }

  async initializeControlManifest(input: Omit<PutControlManifestInput, "revision">): Promise<boolean> {
    try {
      await this.clientFactory(input).send(new PutObjectCommand({ Bucket: input.bucket, Key: input.objectKey, Body: input.body,
        ContentType: "application/vnd.supadrive.namespace+json", IfNoneMatch: "*" }));
      return true;
    } catch (error) {
      if (isPreconditionFailed(error)) return false;
      throw error;
    }
  }

  async putControlManifest(input: PutControlManifestInput): Promise<void> {
    const client = this.clientFactory(input);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.getControlManifest(input);
      if (current) {
        const currentRevision = controlRevision(current.body);
        if (currentRevision === null) throw new Error("legacy control manifest changed after bootstrap");
        if (currentRevision !== null && currentRevision >= input.revision) return;
      }
      try {
        await client.send(new PutObjectCommand({
          Bucket: input.bucket,
          Key: input.objectKey,
          ContentType: "application/vnd.supadrive.namespace+json",
          Body: input.body,
          ...(current?.etag ? { IfMatch: current.etag } : { IfNoneMatch: "*" }),
        }));
        return;
      } catch (error) {
        if (!isPreconditionFailed(error) || attempt === 3) throw error;
      }
    }
  }

  async putPriorityManifest(input: Omit<PutControlManifestInput, "revision">): Promise<void> {
    await this.clientFactory(input).send(new PutObjectCommand({ Bucket: input.bucket, Key: input.objectKey, Body: input.body,
      ContentType: "application/vnd.supadrive.priority+json" }));
  }

  async mergePriorityRequests(input: Omit<PutControlManifestInput, "revision" | "body"> & { requests: unknown[] }): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const current = await this.getControlManifest(input);
      let existing: unknown[] = [];
      if (current) {
        try { existing = (JSON.parse(current.body) as { requests?: unknown[] }).requests ?? []; } catch { existing = []; }
      }
      const merged = new Map<string, unknown>();
      for (const request of [...existing, ...input.requests]) {
        const requestID = typeof request === "object" && request !== null && "requestID" in request ? String(request.requestID) : "";
        if (requestID) merged.set(requestID, request);
      }
      const body = JSON.stringify({ schemaVersion: 1, publisherDeviceID: "supadrive-api", publishedAt: new Date().toISOString(), requests: [...merged.values()] }, null, 2) + "\n";
      try {
        await this.clientFactory(input).send(new PutObjectCommand({ Bucket: input.bucket, Key: input.objectKey, Body: body,
          ContentType: "application/vnd.supadrive.priority+json", ...(current?.etag ? { IfMatch: current.etag } : { IfNoneMatch: "*" }) }));
        return;
      } catch (error) {
        if (!isPreconditionFailed(error) || attempt === 5) throw error;
      }
    }
  }

}

function isCloudflareR2Endpoint(endpointURL: string | undefined): boolean {
  if (!endpointURL) return false;
  try {
    return new URL(endpointURL).hostname.toLowerCase().endsWith(".r2.cloudflarestorage.com");
  } catch {
    return false;
  }
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return candidate.name === "NoSuchKey" || candidate.name === "NotFound" || candidate.$metadata?.httpStatusCode === 404;
}

function isPreconditionFailed(error: unknown): boolean {
  return typeof error === "object" && error !== null
    && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412;
}

function controlRevision(body: string): number | null {
  try {
    const revision = (JSON.parse(body) as { revision?: unknown }).revision;
    return typeof revision === "number" && Number.isInteger(revision) ? revision : null;
  } catch {
    return null;
  }
}
