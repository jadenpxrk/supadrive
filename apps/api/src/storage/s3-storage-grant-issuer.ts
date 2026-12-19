import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { StorageGrantResponse } from "../contracts/storage.js";
import { objectStoreClient } from "./object-store-client.js";
import { type StorageGrantIssueInput, type StorageGrantIssuer, storageGrantMethod } from "./storage-grant-issuer.js";

type S3GrantCommand = GetObjectCommand | HeadObjectCommand | PutObjectCommand;

type S3Presigner = (
  client: S3Client,
  command: S3GrantCommand,
  options: { expiresIn: number },
) => Promise<string>;

export type S3StorageGrantIssuerOptions = {
  now?: () => Date;
  presign?: S3Presigner;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
};

export class S3StorageGrantIssuer implements StorageGrantIssuer {
  private readonly now: () => Date;
  private readonly presign: S3Presigner;
  private readonly accessKeyId?: string;
  private readonly secretAccessKey?: string;
  private readonly sessionToken?: string;

  constructor(options: S3StorageGrantIssuerOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.presign = options.presign ?? getSignedUrl;
    this.accessKeyId = options.accessKeyId;
    this.secretAccessKey = options.secretAccessKey;
    this.sessionToken = options.sessionToken;
  }

  async issue(input: StorageGrantIssueInput): Promise<StorageGrantResponse> {
    const expiresIn = secondsUntil(input.expiresAt, this.now());
    const client = objectStoreClient({
      region: input.region,
      endpointURL: input.endpointURL,
      accessKeyId: input.credentials?.accessKeyId ?? this.accessKeyId,
      secretAccessKey: input.credentials?.secretAccessKey ?? this.secretAccessKey,
      sessionToken: input.credentials ? input.credentials.sessionToken : this.sessionToken,
    });
    const command = storageGrantCommand(input);
    const url = await this.presign(client, command, { expiresIn });
    return {
      method: storageGrantMethod(input.operation),
      url,
      headers: storageGrantHeaders(input),
      bucket: input.bucket,
      objectKey: input.objectKey,
      expiresAt: input.expiresAt,
    };
  }
}

function storageGrantCommand(input: StorageGrantIssueInput): S3GrantCommand {
  if (input.operation === "download") {
    return new GetObjectCommand({
      Bucket: input.bucket,
      Key: input.objectKey,
      VersionId: input.versionID,
    });
  }
  if (input.operation === "head") {
    return new HeadObjectCommand({
      Bucket: input.bucket,
      Key: input.objectKey,
      VersionId: input.versionID,
    });
  }
  return new PutObjectCommand({
    Bucket: input.bucket,
    Key: input.objectKey,
    ContentType: input.contentType,
    ContentLength: input.contentLength,
  });
}

function storageGrantHeaders(input: StorageGrantIssueInput): Record<string, string> {
  if (input.operation !== "upload" || !input.contentType) {
    return input.operation === "upload" && input.contentLength !== undefined ? { "Content-Length": String(input.contentLength) } : {};
  }
  return { "Content-Type": input.contentType, ...(input.contentLength === undefined ? {} : { "Content-Length": String(input.contentLength) }) };
}

function secondsUntil(expiresAt: string, now: Date): number {
  const expiresAtMillis = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMillis)) {
    throw new Error("expiresAt must be a valid ISO timestamp");
  }
  const expiresIn = Math.ceil((expiresAtMillis - now.getTime()) / 1000);
  if (expiresIn <= 0) {
    throw new Error("expiresAt must be in the future");
  }
  return expiresIn;
}
