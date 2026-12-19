import { createApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import type { FileSpaceObjectStore, ObjectIdentity, PutControlManifestInput, PutObjectInput, VerifyUploadedObjectInput } from "./storage/file-space-object-store.js";
import { storageGrantMethod } from "./storage/storage-grant-issuer.js";
import type { FileProviderPushSender } from "./services/file-provider-push.js";
import type { AISearchService } from "./services/ai-search.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";

export const testConfig: ApiConfig = {
  nodeEnv: "test",
  port: 0,
  allowedLoginEmails: [],
  returnLoginCodes: true,
  sessionTTLSeconds: 60 * 60,
  allowLegacyStorageUploads: false,
  email: { provider: "console" },
  google: {},
  storage: {
    bucket: "supadrive-test",
    region: "us-east-1",
    prefix: "tenants",
  },
  fileProviderPush: {},
};

export class FakeFileSpaceObjectStore implements FileSpaceObjectStore {
  readonly objects = new Map<string, Uint8Array>();
  readonly thumbnails = new Map<string, Uint8Array>();
  async getObject(input: { objectKey: string }): Promise<Uint8Array | null> { return this.objects.get(input.objectKey) ?? null; }
  async putObject(input: PutObjectInput): Promise<ObjectIdentity> {
    this.objects.set(input.objectKey, new Uint8Array(input.body));
    this.uploadedSizes.set(input.objectKey, input.body.byteLength);
    return { etag: `etag-${input.body.byteLength}`, versionID: `ver-${this.objects.size}` };
  }
  async getThumbnail(input: { objectKey: string }): Promise<Uint8Array | null> { return this.thumbnails.get(input.objectKey) ?? null; }
  async putThumbnail(input: { objectKey: string; body: Uint8Array }): Promise<void> { this.thumbnails.set(input.objectKey, input.body); }
  readonly deleted: Array<{ objectKey: string; versionID?: string }> = [];
  readonly published: PutControlManifestInput[] = [];
  readonly uploadedSizes = new Map<string, number>();
  verifications = 0;
  failNextPublish = false;
  blockRevision?: number;
  private blockedResolve?: () => void;
  private releaseResolve?: () => void;
  private blockedPromise?: Promise<void>;
  failClaim = false;
  initializeCount = 0;
  readonly priorityRequests: unknown[] = [];

  constructor(private existingManifest: string | null = JSON.stringify({ schemaVersion: 1, workspace: "Test Workspace", files: [] })) {}

  async deleteObject(input: { objectKey: string; versionID?: string }): Promise<void> {
    this.deleted.push({ objectKey: input.objectKey, ...(input.versionID ? { versionID: input.versionID } : {}) });
  }

  async getControlManifest(): Promise<{ body: string; etag?: string } | null> {
    return this.existingManifest === null ? null : { body: this.existingManifest, etag: "control-etag" };
  }

  async verifyUploadedObject(input: VerifyUploadedObjectInput): Promise<{ etag: string; versionID?: string }> {
    this.verifications += 1;
    if (this.uploadedSizes.get(input.objectKey) !== input.expectedSizeBytes) {
      throw new Error("uploaded object size mismatch");
    }
    return { etag: "test-etag", versionID: "test-version" };
  }

  async claimControlManifest(): Promise<void> {
    if (this.failClaim) throw new Error("legacy control manifest changed during bootstrap");
  }
  async initializeControlManifest(input: { body: string }): Promise<boolean> {
    if (this.existingManifest !== null) return false;
    this.existingManifest = input.body;
    this.initializeCount += 1;
    return true;
  }

  async putControlManifest(input: PutControlManifestInput): Promise<void> {
    if (this.failNextPublish) {
      this.failNextPublish = false;
      throw new Error("test publication failed");
    }
    if (input.revision === this.blockRevision) {
      this.blockedResolve?.();
      await new Promise<void>((resolve) => { this.releaseResolve = resolve; });
    }
    if ((this.published.at(-1)?.revision ?? -1) <= input.revision) this.published.push(input);
  }
  async putPriorityManifest(input: PutControlManifestInput): Promise<void> { this.published.push(input); }
  async mergePriorityRequests(input: Omit<PutControlManifestInput, "revision" | "body"> & { requests: unknown[] }): Promise<void> {
    const merged = new Map(this.priorityRequests.map((request) => [(request as { requestID: string }).requestID, request]));
    for (const request of input.requests) merged.set((request as { requestID: string }).requestID, request);
    this.priorityRequests.splice(0, this.priorityRequests.length, ...merged.values());
    this.published.push({ ...input, revision: 0, body: JSON.stringify({ requests: this.priorityRequests }) });
  }

  async waitUntilBlocked(): Promise<void> {
    if (!this.blockedPromise) this.blockedPromise = new Promise<void>((resolve) => { this.blockedResolve = resolve; });
    await this.blockedPromise;
  }

  releaseBlockedPublication(): void {
    this.releaseResolve?.();
  }
}

export async function createFixture(
  objectStore: FileSpaceObjectStore,
  clock: () => Date = () => new Date("2026-08-13T12:00:00.000Z"),
  config: ApiConfig = testConfig,
  fileProviderPushSender?: FileProviderPushSender,
  aiSearchService?: AISearchService,
): Promise<{
  app: ReturnType<typeof createApp>;
  basePath: string;
  token: string;
  secondaryToken: string;
  teamID: string;
  workspaceID: string;
  fileSpaceID: string;
  objectPrefix: string;
  store: MemoryAccountStore;
  storeSnapshot?: () => ReturnType<MemoryAccountStore["fileSpaceSnapshot"]>;
  objectStore?: FakeFileSpaceObjectStore;
}> {
  const store = new MemoryAccountStore();
  const user = await store.createUser({ email: "person@example.com" });
  const session = await store.createSession({
    userID: user.id,
    deviceID: "ios-test",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  const team = await store.createTeam({
    ownerUserID: user.id,
    name: "Test Team",
    workspaceName: "Test Workspace",
    deviceID: "ios-test",
    sessionExpiresAt: "2027-01-01T00:00:00.000Z",
    storage: config.storage,
  });
  const fileSpace = await store.createFileSpace({
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    name: "Shared Files",
    deviceID: "ios-test",
    token: session.token,
    now: new Date("2026-08-13T12:00:00.000Z"),
    storage: config.storage,
  });
  const secondarySession = await store.createSession({
    userID: user.id,
    deviceID: "iphone-test",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
  const app = createApp({
    config,
    store,
    fileSpaceObjectStore: objectStore,
    storageGrantIssuer: {
      async issue(input) {
        return {
          method: storageGrantMethod(input.operation),
          url: `https://storage.supadrive.test/${input.objectKey}`,
          headers: {
            ...(input.contentType ? { "Content-Type": input.contentType } : {}),
            ...(input.contentLength === undefined ? {} : { "Content-Length": String(input.contentLength) }),
          },
          bucket: input.bucket,
          objectKey: input.objectKey,
          expiresAt: input.expiresAt,
        };
      },
    },
    now: clock,
    fileProviderPushSender,
    aiSearchService,
  });
  return {
    app,
    basePath: `/v1/teams/${team.team.id}/workspaces/${team.workspace.id}/file-spaces/${fileSpace.fileSpace.id}`,
    token: session.token,
    secondaryToken: secondarySession.token,
    teamID: team.team.id,
    workspaceID: team.workspace.id,
    fileSpaceID: fileSpace.fileSpace.id,
    objectPrefix: fileSpace.appConfig.objectPrefix!,
    store,
    storeSnapshot: () => store.fileSpaceSnapshot({
      teamID: team.team.id, workspaceID: team.workspace.id, fileSpaceID: fileSpace.fileSpace.id,
      token: session.token, now: new Date("2026-08-13T12:00:00.000Z"), storage: config.storage,
    }),
    objectStore: objectStore instanceof FakeFileSpaceObjectStore ? objectStore : undefined,
  };
}

export async function postJSON(app: ReturnType<typeof createApp>, path: string, body: unknown, token: string): Promise<Response> {
  return await app.request(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

export async function patchJSON(app: ReturnType<typeof createApp>, path: string, body: unknown, token: string): Promise<Response> {
  return await app.request(path, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
