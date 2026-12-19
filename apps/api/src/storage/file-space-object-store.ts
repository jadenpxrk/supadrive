import type { ObjectStoreCredentials } from "./object-store-client.js";

export type VerifyUploadedObjectInput = {
  bucket: string;
  region: string;
  endpointURL?: string;
  objectKey: string;
  expectedSizeBytes: number;
  credentials?: ObjectStoreCredentials;
};

export type DeleteObjectInput = {
  bucket: string;
  region: string;
  endpointURL?: string;
  objectKey: string;
  versionID?: string;
  credentials?: ObjectStoreCredentials;
};

export type ObjectIdentity = {
  etag: string;
  versionID?: string;
};

export type PutObjectInput = DeleteObjectInput & {
  body: Uint8Array;
  contentType?: string;
};

export type PutControlManifestInput = {
  bucket: string;
  region: string;
  endpointURL?: string;
  objectKey: string;
  body: string;
  revision: number;
  credentials?: ObjectStoreCredentials;
};

export type FileSpaceObjectStore = {
  getObject(input: DeleteObjectInput): Promise<Uint8Array | null>;
  putObject(input: PutObjectInput): Promise<ObjectIdentity>;
  getThumbnail(input: DeleteObjectInput): Promise<Uint8Array | null>;
  putThumbnail(input: DeleteObjectInput & { body: Uint8Array }): Promise<void>;
  deleteObject(input: DeleteObjectInput): Promise<void>;
  getControlManifest(input: Omit<PutControlManifestInput, "body" | "revision">): Promise<{ body: string; etag?: string } | null>;
  claimControlManifest(input: Omit<PutControlManifestInput, "revision"> & { expectedETag: string }): Promise<void>;
  initializeControlManifest(input: Omit<PutControlManifestInput, "revision">): Promise<boolean>;
  verifyUploadedObject(input: VerifyUploadedObjectInput): Promise<ObjectIdentity>;
  putControlManifest(input: PutControlManifestInput): Promise<void>;
  putPriorityManifest(input: Omit<PutControlManifestInput, "revision">): Promise<void>;
  mergePriorityRequests(input: Omit<PutControlManifestInput, "revision" | "body"> & { requests: unknown[] }): Promise<void>;
};

export class UnconfiguredFileSpaceObjectStore implements FileSpaceObjectStore {
  async getObject(): Promise<Uint8Array | null> { throw new Error("filespace object store is not configured"); }
  async putObject(): Promise<ObjectIdentity> { throw new Error("filespace object store is not configured"); }
  async getThumbnail(): Promise<Uint8Array | null> { throw new Error("filespace object store is not configured"); }
  async putThumbnail(): Promise<void> { throw new Error("filespace object store is not configured"); }
  async deleteObject(): Promise<void> {
    throw new Error("filespace object store is not configured");
  }
  async getControlManifest(): Promise<{ body: string; etag?: string } | null> {
    throw new Error("filespace object store is not configured");
  }
  async verifyUploadedObject(): Promise<ObjectIdentity> {
    throw new Error("filespace object store is not configured");
  }

  async claimControlManifest(): Promise<void> {
    throw new Error("filespace object store is not configured");
  }
  async initializeControlManifest(): Promise<boolean> { throw new Error("filespace object store is not configured"); }

  async putControlManifest(): Promise<void> {
    throw new Error("filespace object store is not configured");
  }
  async putPriorityManifest(): Promise<void> { throw new Error("filespace object store is not configured"); }
  async mergePriorityRequests(): Promise<void> { throw new Error("filespace object store is not configured"); }
}
