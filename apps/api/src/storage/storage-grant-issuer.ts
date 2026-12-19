import type { StorageGrantOperation, StorageGrantResponse } from "../contracts/storage.js";
import type { ObjectStoreCredentials } from "./object-store-client.js";

export type StorageGrantIssueInput = {
  operation: StorageGrantOperation;
  bucket: string;
  region: string;
  endpointURL?: string;
  objectKey: string;
  versionID?: string;
  etag?: string;
  contentType?: string;
  contentLength?: number;
  expiresAt: string;
  credentials?: ObjectStoreCredentials;
};

export type StorageGrantIssuer = {
  issue(input: StorageGrantIssueInput): Promise<StorageGrantResponse>;
};

export class UnconfiguredStorageGrantIssuer implements StorageGrantIssuer {
  async issue(): Promise<StorageGrantResponse> {
    throw new Error("storage grant issuer is not configured");
  }
}

export function storageGrantMethod(operation: StorageGrantOperation): "GET" | "HEAD" | "PUT" {
  if (operation === "download") {
    return "GET";
  }
  if (operation === "head") {
    return "HEAD";
  }
  return "PUT";
}
