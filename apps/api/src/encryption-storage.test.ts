import { randomBytes } from "node:crypto";
import { DataType, newDb } from "pg-mem";
import { describe, expect, it } from "vitest";

import { createApp } from "./app.js";
import type { ApiConfig } from "./config.js";
import { runMigrations } from "./db/migrations.js";
import { PostgresDatabase } from "./db/postgres.js";
import { FakeFileSpaceObjectStore, postJSON } from "./files-test-helpers.js";
import {
  AwsKmsKeyWrapper,
  CompositeKeyWrapper,
  decryptEnvelope,
  decryptSecretString,
  deriveMasterKey,
  encryptEnvelope,
  encryptSecretString,
  isEncryptedEnvelope,
  LocalMasterKeyWrapper,
} from "./services/envelope-crypto.js";
import type { StsCredentialProvider } from "./services/aws-sts.js";
import type { PutObjectInput } from "./storage/file-space-object-store.js";
import type { StorageGrantIssueInput } from "./storage/storage-grant-issuer.js";
import { storageGrantMethod } from "./storage/storage-grant-issuer.js";
import type { AccountStore } from "./store/account-store.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";
import { PostgresAccountStore } from "./store/postgres-account-store.js";

const testMasterKey = randomBytes(32);

class CredentialRecordingObjectStore extends FakeFileSpaceObjectStore {
  readonly putCredentials: Array<PutObjectInput["credentials"]> = [];

  override async putObject(input: PutObjectInput) {
    this.putCredentials.push(input.credentials);
    return await super.putObject(input);
  }
}

const encryptionTestConfig: ApiConfig = {
  nodeEnv: "test",
  port: 0,
  allowedLoginEmails: [],
  returnLoginCodes: true,
  sessionTTLSeconds: 60 * 60,
  allowLegacyStorageUploads: false,
  email: { provider: "console" },
  google: {},
  storage: {
    bucket: "supadrive-default",
    region: "us-east-1",
    prefix: "tenants",
  },
  fileProviderPush: {},
  masterKeyBase64: testMasterKey.toString("base64"),
};

const minimalValidJPEG = Buffer.from([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
  0xff, 0xd9,
]);

function testDatabase(): PostgresDatabase {
  const memory = newDb({ noAstCoverageCheck: true });
  const trimImpl = (value: string | null) => (value ?? "").trim();
  memory.public.registerFunction({
    name: "trim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "btrim",
    args: [DataType.text],
    returns: DataType.text,
    implementation: trimImpl,
  });
  memory.public.registerFunction({
    name: "pg_advisory_xact_lock",
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    implementation: () => 1,
  });
  const adapter = memory.adapters.createPg();
  return new PostgresDatabase(new adapter.Pool());
}

describe("envelope crypto", () => {
  it("roundtrips AES-256-GCM SDE1 envelopes and rejects tampering or wrong AAD", () => {
    const dek = randomBytes(32);
    const plaintext = Buffer.from("top secret studio footage metadata");
    const aad = "filespace_1:tenants/t/w/fs/objects/file";

    const encrypted = encryptEnvelope(dek, plaintext, aad);
    expect(isEncryptedEnvelope(encrypted)).toBe(true);
    expect(encrypted.subarray(0, 4).toString("ascii")).toBe("SDE1");
    expect(encrypted.includes(plaintext)).toBe(false);

    expect(decryptEnvelope(dek, encrypted, aad)).toEqual(plaintext);
    expect(() => decryptEnvelope(dek, encrypted, "filespace_2:wrong")).toThrow();

    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] ^= 0x01;
    expect(() => decryptEnvelope(dek, tampered, aad)).toThrow();

    const wrongMagic = Buffer.from(encrypted);
    wrongMagic[0] = 0x58;
    expect(isEncryptedEnvelope(wrongMagic)).toBe(false);
    expect(() => decryptEnvelope(dek, wrongMagic, aad)).toThrow("invalid encrypted envelope");
  });

  it("roundtrips encrypted secret strings and fails closed without master key in production", () => {
    const secret = "sample storage secret value";
    const encoded = encryptSecretString(testMasterKey, secret);
    expect(encoded).not.toContain(secret);
    expect(decryptSecretString(testMasterKey, encoded)).toBe(secret);

    expect(deriveMasterKey({ nodeEnv: "production" })).toBeNull();
    expect(deriveMasterKey({ nodeEnv: "development" })).toHaveLength(32);
    const unconfigured = new LocalMasterKeyWrapper(null);
    return expect(unconfigured.generateDataKey()).rejects.toThrow("encryption master key is not configured");
  });

  it("signs AWS KMS GenerateDataKey and Decrypt requests with SigV4", async () => {
    const expectedDek = randomBytes(32);
    const expectedCiphertext = Buffer.from("kms-wrapped-bytes").toString("base64");
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, string> }> = [];
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
      requests.push({ url: String(input), headers, body });
      if (headers["X-Amz-Target"] === "TrentService.GenerateDataKey") {
        return new Response(JSON.stringify({
          Plaintext: expectedDek.toString("base64"),
          CiphertextBlob: expectedCiphertext,
        }), { status: 200, headers: { "Content-Type": "application/x-amz-json-1.1" } });
      }
      if (headers["X-Amz-Target"] === "TrentService.Decrypt") {
        return new Response(JSON.stringify({
          Plaintext: expectedDek.toString("base64"),
        }), { status: 200, headers: { "Content-Type": "application/x-amz-json-1.1" } });
      }
      return new Response("unexpected", { status: 400 });
    };

    const kmsKeyArn = "arn:aws:kms:us-west-2:123456789012:key/12345678-1234-1234-1234-123456789012";
    const wrapper = new AwsKmsKeyWrapper({
      accessKeyID: "TESTACCESSKEYID",
      secretAccessKey: "test-secret-key",
      sessionToken: "session-token-123",
      fetch: mockFetch,
      now: () => new Date("2026-12-19T02:00:00.000Z"),
    });

    const generated = await wrapper.generateDataKey(kmsKeyArn);
    expect(generated.plaintextDek).toEqual(expectedDek);
    expect(generated.wrappedDek).toBe(`kms:${expectedCiphertext}`);

    const decrypted = await wrapper.decryptDataKey(generated.wrappedDek, kmsKeyArn);
    expect(decrypted).toEqual(expectedDek);

    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toBe("https://kms.us-west-2.amazonaws.com/");
    expect(requests[0]!.headers["X-Amz-Target"]).toBe("TrentService.GenerateDataKey");
    expect(requests[0]!.headers["X-Amz-Date"]).toBe("20261219T020000Z");
    expect(requests[0]!.headers["X-Amz-Security-Token"]).toBe("session-token-123");
    expect(requests[0]!.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID\/20261219\/us-west-2\/kms\/aws4_request, SignedHeaders=.*x-amz-security-token;x-amz-target, Signature=[0-9a-f]{64}$/,
    );
    expect(requests[0]!.body).toEqual({ KeyId: kmsKeyArn, KeySpec: "AES_256" });
    expect(requests[1]!.headers["X-Amz-Target"]).toBe("TrentService.Decrypt");
    expect(requests[1]!.body).toEqual({ CiphertextBlob: expectedCiphertext, KeyId: kmsKeyArn });

    const compositeWithoutKms = new CompositeKeyWrapper(new LocalMasterKeyWrapper(testMasterKey));
    await expect(compositeWithoutKms.generateDataKey(kmsKeyArn)).rejects.toThrow("AWS KMS is not configured");
    await expect(compositeWithoutKms.decryptDataKey(generated.wrappedDek, kmsKeyArn)).rejects.toThrow("AWS KMS is not configured");
  });
});

for (const backend of ["memory", "postgres"] as const) {
  describe(`Phase 5 encryption and BYO storage (${backend})`, () => {
    async function setup(configOverrides: Partial<ApiConfig> = {}) {
      let database: PostgresDatabase | undefined;
      let store: AccountStore;
      if (backend === "postgres") {
        database = testDatabase();
        await runMigrations(database);
        store = new PostgresAccountStore(database);
      } else {
        store = new MemoryAccountStore();
      }
      const objectStore = new CredentialRecordingObjectStore();
      const stsCalls: Array<Parameters<StsCredentialProvider["assumeRole"]>[0]> = [];
      let currentTime = new Date("2026-12-19T02:00:00.000Z");
      const localKeys = new LocalMasterKeyWrapper(testMasterKey);
      const generateCalls: Array<string | undefined> = [];
      const issuedGrants: StorageGrantIssueInput[] = [];
      const seenPreviews: Array<string | undefined> = [];
      const validatorCalls: Array<unknown> = [];
      let failValidator = false;
      const app = createApp({
        config: { ...encryptionTestConfig, ...configOverrides },
        store,
        keyWrapper: {
          async generateDataKey(kmsKeyArn) {
            generateCalls.push(kmsKeyArn);
            return await localKeys.generateDataKey();
          },
          async decryptDataKey(wrappedDek) {
            return await localKeys.decryptDataKey(wrappedDek);
          },
        },
        fileSpaceObjectStore: objectStore,
        storageGrantIssuer: {
          async issue(input) {
            issuedGrants.push(input);
            return {
              method: storageGrantMethod(input.operation),
              url: `https://${input.bucket}.s3.${input.region}.amazonaws.com/${input.objectKey}`,
              headers: {},
              bucket: input.bucket,
              objectKey: input.objectKey,
              expiresAt: input.expiresAt,
            };
          },
        },
        aiSearchService: {
          async search(_query, documents) {
            seenPreviews.length = 0;
            for (const doc of documents) seenPreviews.push(doc.previewJPEG);
            return documents.map((doc) => ({ id: doc.id, reason: "matched", timestampSeconds: null }));
          },
        },
        storageBucketValidator: async (input) => {
          validatorCalls.push(input);
          if (failValidator) throw new Error("AccessDenied");
        },
        stsCredentialProvider: {
          async assumeRole(input) {
            stsCalls.push(input);
            return {
              accessKeyId: "ASSUMEDKEYID",
              secretAccessKey: "assumed-secret",
              sessionToken: "sts-token-1",
              expiresAt: new Date("2026-12-19T03:00:00.000Z"),
            };
          },
        },
        now: () => currentTime,
      });

      const owner = await store.createUser({ email: "owner@example.com" });
      const member = await store.createUser({ email: "member@example.com" });
      const ownerSession = await store.createSession({
        userID: owner.id,
        deviceID: "owner-mac",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const memberSession = await store.createSession({
        userID: member.id,
        deviceID: "member-mac",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      const createdTeam = await store.createTeam({
        ownerUserID: owner.id,
        name: "Studio",
        workspaceName: "Main",
        deviceID: "owner-mac",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z",
        storage: encryptionTestConfig.storage,
      });
      const invite = await store.createInvite({
        teamID: createdTeam.team.id,
        email: member.email,
        defaultAccess: "write",
        token: ownerSession.token,
        now: new Date("2026-12-19T02:00:00.000Z"),
      });
      await store.acceptInvite({
        inviteID: invite.id,
        token: memberSession.token,
        now: new Date("2026-12-19T02:00:00.000Z"),
        storage: encryptionTestConfig.storage,
      });

      return {
        app,
        store,
        database,
        objectStore,
        issuedGrants,
        seenPreviews,
        validatorCalls,
        stsCalls,
        generateCalls,
        advance: (ms: number) => { currentTime = new Date(currentTime.getTime() + ms); },
        setFailValidator: (value: boolean) => { failValidator = value; },
        ownerToken: ownerSession.token,
        memberToken: memberSession.token,
        teamID: createdTeam.team.id,
        workspaceID: createdTeam.workspace.id,
      };
    }

    it("encrypts managed_kms files and thumbnails at rest and decrypts transparently on read", async () => {
      const ctx = await setup();
      try {
        const createRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`,
          { name: "Vault", deviceID: "owner-mac", encryptionMode: "managed_kms" },
          ctx.ownerToken,
        );
        expect(createRes.status).toBe(200);
        const created = await createRes.json() as { fileSpace: Record<string, unknown> };
        const fileSpaceID = String(created.fileSpace.id);
        expect(created.fileSpace.encryptionMode).toBe("managed_kms");
        expect(created.fileSpace.dekVersion).toBe(1);
        expect(created.fileSpace).not.toHaveProperty("wrappedDek");

        const encRes = await ctx.app.request(
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/encryption`,
          { headers: { Authorization: `Bearer ${ctx.ownerToken}` } },
        );
        expect(encRes.status).toBe(200);
        const encBody = await encRes.json() as Record<string, unknown>;
        expect(encBody).toEqual({
          fileSpaceID,
          encryptionMode: "managed_kms",
          kmsKeyArn: null,
          dekVersion: 1,
        });
        expect(encBody).not.toHaveProperty("wrappedDek");

        const scopeHeaders = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        };
        const plaintext = Buffer.from("confidential screenplay draft v1");
        const putRes = await ctx.app.request("/v1/files/content?path=/draft.txt", {
          method: "PUT",
          headers: { ...scopeHeaders, "Content-Type": "text/plain" },
          body: plaintext,
        });
        expect(putRes.status).toBe(201);
        const putBody = await putRes.json() as { item: { id: string; objectKey: string; sizeBytes: number; encrypted?: boolean } };
        expect(putBody.item.encrypted).toBe(true);
        expect(putBody.item.sizeBytes).toBe(plaintext.byteLength);

        const storedBytes = ctx.objectStore.objects.get(putBody.item.objectKey);
        expect(storedBytes).toBeDefined();
        expect(isEncryptedEnvelope(storedBytes!)).toBe(true);
        expect(Buffer.from(storedBytes!).includes(plaintext)).toBe(false);

        const getRes = await ctx.app.request("/v1/files/content?path=/draft.txt", {
          headers: scopeHeaders,
        });
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get("content-type")).toBe("text/plain");
        expect(getRes.headers.get("content-length")).toBe(String(plaintext.byteLength));
        expect(Buffer.from(await getRes.arrayBuffer())).toEqual(plaintext);

        const metaRes = await ctx.app.request("/v1/files/content?path=/draft.txt&redirect=false", {
          headers: scopeHeaders,
        });
        expect(metaRes.status).toBe(200);
        expect(await metaRes.json()).toMatchObject({ encrypted: true, item: { encrypted: true } });

        const putDupRes = await ctx.app.request("/v1/files/content?path=/draft-copy.txt", {
          method: "PUT",
          headers: { ...scopeHeaders, "Content-Type": "text/plain" },
          body: plaintext,
        });
        expect(putDupRes.status).toBe(201);
        const dupBody = await putDupRes.json() as { item: { objectKey: string; encrypted?: boolean } };
        expect(dupBody.item.objectKey).toBe(putBody.item.objectKey);
        expect(dupBody.item.encrypted).toBe(true);
        const getDupRes = await ctx.app.request("/v1/files/content?path=/draft-copy.txt", {
          headers: scopeHeaders,
        });
        expect(Buffer.from(await getDupRes.arrayBuffer())).toEqual(plaintext);

        const thumbPutRes = await ctx.app.request(
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/thumbnail?path=/draft.txt`,
          {
            method: "PUT",
            headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ objectKey: putBody.item.objectKey, jpeg: minimalValidJPEG.toString("base64") }),
          },
        );
        expect(thumbPutRes.status).toBe(200);
        const storedThumbs = [...ctx.objectStore.thumbnails.values()];
        expect(storedThumbs).toHaveLength(1);
        expect(isEncryptedEnvelope(storedThumbs[0]!)).toBe(true);
        expect(Buffer.from(storedThumbs[0]!).equals(minimalValidJPEG)).toBe(false);

        const thumbGetRes = await ctx.app.request(
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/thumbnail?path=/draft.txt`,
          { headers: { Authorization: `Bearer ${ctx.ownerToken}` } },
        );
        expect(thumbGetRes.status).toBe(200);
        expect(await thumbGetRes.json()).toMatchObject({ jpeg: minimalValidJPEG.toString("base64") });

        const imgRes = await ctx.app.request("/v1/files/content?path=/poster.jpg", {
          method: "PUT",
          headers: { ...scopeHeaders, "Content-Type": "image/jpeg" },
          body: minimalValidJPEG,
        });
        const imgBody = await imgRes.json() as { item: { objectKey: string } };
        await ctx.app.request(
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/thumbnail?path=/poster.jpg`,
          {
            method: "PUT",
            headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ objectKey: imgBody.item.objectKey, jpeg: minimalValidJPEG.toString("base64") }),
          },
        );
        const aiRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/ai-search`,
          { query: "poster" },
          ctx.ownerToken,
        );
        expect(aiRes.status).toBe(200);
        expect(ctx.seenPreviews).toContain(minimalValidJPEG.toString("base64"));
      } finally {
        await ctx.database?.close();
      }
    });

    it("enforces client_e2ee boundaries while allowing metadata and presigned grants", async () => {
      const ctx = await setup();
      try {
        const createRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`,
          { name: "ZeroKnowledge", deviceID: "owner-mac", encryptionMode: "client_e2ee" },
          ctx.ownerToken,
        );
        expect(createRes.status).toBe(200);
        const created = await createRes.json() as { fileSpace: { id: string; encryptionMode: string } };
        const fileSpaceID = created.fileSpace.id;
        expect(created.fileSpace.encryptionMode).toBe("client_e2ee");

        const scopeHeaders = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        };

        const aiRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/ai-search`,
          { query: "secret" },
          ctx.ownerToken,
        );
        expect(aiRes.status).toBe(403);
        expect(await aiRes.json()).toMatchObject({ error: "AI search is disabled on client_e2ee drives" });

        const putRes = await ctx.app.request("/v1/files/content?path=/secret.bin", {
          method: "PUT",
          headers: { ...scopeHeaders, "Content-Type": "application/octet-stream" },
          body: Buffer.from("plaintext"),
        });
        expect(putRes.status).toBe(403);
        expect(await putRes.json()).toMatchObject({
          error: "server-side plaintext content access is disabled on client_e2ee drives",
        });

        const getRes = await ctx.app.request("/v1/files/content?path=/secret.bin", {
          headers: scopeHeaders,
        });
        expect(getRes.status).toBe(403);

        const prepareRes = await ctx.app.request("/v1/files/uploads/prepare", {
          method: "POST",
          headers: { ...scopeHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/encrypted.bin", sizeBytes: 64, contentType: "application/octet-stream" }),
        });
        expect(prepareRes.status).toBe(201);
        const prepared = await prepareRes.json() as { uploadID: string; objectKey: string; url: string };
        expect(prepared.url).toContain(prepared.objectKey);

        ctx.objectStore.uploadedSizes.set(prepared.objectKey, 64);
        const finalizeRes = await ctx.app.request(`/v1/files/uploads/${prepared.uploadID}/finalize`, {
          method: "POST",
          headers: { ...scopeHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(finalizeRes.status).toBe(200);

        const statRes = await ctx.app.request("/v1/files/stat?path=/encrypted.bin", {
          headers: scopeHeaders,
        });
        expect(statRes.status).toBe(200);

        const relPath = prepared.objectKey.slice(prepared.objectKey.indexOf("/objects/") + "/objects/".length);
        const grantRes = await postJSON(
          ctx.app,
          "/v1/storage/grants",
          {
            teamID: ctx.teamID,
            workspaceID: ctx.workspaceID,
            fileSpaceID,
            deviceID: "owner-mac",
            target: "object",
            operation: "download",
            relativePath: relPath,
          },
          ctx.ownerToken,
        );
        expect(grantRes.status).toBe(200);
      } finally {
        await ctx.database?.close();
      }
    });

    it("manages owner-only BYO S3 storage with encrypted credentials and clean reset", async () => {
      const ctx = await setup();
      try {
        const fsRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`,
          { name: "CustomBucketSpace", deviceID: "owner-mac" },
          ctx.ownerToken,
        );
        const fileSpaceID = ((await fsRes.json()) as { fileSpace: { id: string } }).fileSpace.id;

        const keyRes = await postJSON(
          ctx.app,
          `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/keys`,
          { name: "ci-key", access: "write" },
          ctx.ownerToken,
        );
        const accessKeySecret = ((await keyRes.json()) as { secret: string }).secret;

        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          headers: { Authorization: `Bearer ${ctx.memberToken}` },
        })).status).toBe(403);
        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          headers: { Authorization: `Bearer ${accessKeySecret}` },
        })).status).toBe(403);
        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.memberToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            bucket: "evil", region: "us-east-1", accessKeyID: "k", secretAccessKey: "s",
          }),
        })).status).toBe(403);

        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            bucket: "bad", region: "us-east-1", endpointURL: "http://insecure.example.com",
            accessKeyID: "k", secretAccessKey: "s",
          }),
        })).status).toBe(400);

        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ bucket: "bad", region: "us-east-1", accessKeyID: "only-key" }),
        })).status).toBe(400);

        ctx.setFailValidator(true);
        expect((await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            bucket: "denied-bucket", region: "us-west-2", accessKeyID: "AKIA_BAD", secretAccessKey: "SECRET_BAD",
          }),
        })).status).toBe(400);
        ctx.setFailValidator(false);

        const customAccessKey = "custom-team-key";
        const customSecretKey = "custom-byo-val";
        const putRes = await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            bucket: "acme-footage-bucket",
            region: "eu-west-1",
            endpointURL: "https://s3.eu-west-1.custom.example.com",
            prefix: "acme",
            accessKeyID: customAccessKey,
            secretAccessKey: customSecretKey,
            kmsKeyArn: "arn:aws:kms:eu-west-1:111122223333:key/abcd",
          }),
        });
        expect(putRes.status).toBe(200);
        const putBody = await putRes.json() as Record<string, unknown>;
        expect(putBody).toMatchObject({
          teamID: ctx.teamID,
          isCustom: true,
          bucket: "acme-footage-bucket",
          region: "eu-west-1",
          endpointURL: "https://s3.eu-west-1.custom.example.com",
          prefix: "acme",
          kmsKeyArn: "arn:aws:kms:eu-west-1:111122223333:key/abcd",
          hasCredentials: true,
        });
        expect(JSON.stringify(putBody)).not.toContain(customAccessKey);
        expect(JSON.stringify(putBody)).not.toContain(customSecretKey);

        const getRes = await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          headers: { Authorization: `Bearer ${ctx.ownerToken}` },
        });
        expect(getRes.status).toBe(200);
        const getBody = await getRes.json() as Record<string, unknown>;
        expect(getBody.hasCredentials).toBe(true);
        expect(JSON.stringify(getBody)).not.toContain(customAccessKey);
        expect(JSON.stringify(getBody)).not.toContain(customSecretKey);

        if (ctx.database) {
          const row = (await ctx.database.query<{
            access_key_id_enc: string | null;
            secret_access_key_enc: string | null;
            is_custom: boolean;
          }>(
            "SELECT access_key_id_enc, secret_access_key_enc, is_custom FROM supadrive_storage_locations WHERE team_id = $1",
            [ctx.teamID],
          )).rows[0];
          expect(row?.is_custom).toBe(true);
          expect(row?.access_key_id_enc).toBeTruthy();
          expect(row?.secret_access_key_enc).toBeTruthy();
          expect(row?.access_key_id_enc).not.toBe(customAccessKey);
          expect(row?.secret_access_key_enc).not.toBe(customSecretKey);
          expect(row?.secret_access_key_enc).not.toContain(customSecretKey);
          expect(decryptSecretString(testMasterKey, row!.access_key_id_enc!)).toBe(customAccessKey);
          expect(decryptSecretString(testMasterKey, row!.secret_access_key_enc!)).toBe(customSecretKey);
        }

        const scopeHeaders = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        };
        const prepareRes = await ctx.app.request("/v1/files/uploads/prepare", {
          method: "POST",
          headers: { ...scopeHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/clip.mov", sizeBytes: 12 }),
        });
        expect(prepareRes.status).toBe(201);
        const lastGrant = ctx.issuedGrants.at(-1);
        expect(lastGrant).toMatchObject({
          bucket: "acme-footage-bucket",
          region: "eu-west-1",
          endpointURL: "https://s3.eu-west-1.custom.example.com",
          credentials: {
            accessKeyId: customAccessKey,
            secretAccessKey: customSecretKey,
          },
        });

        const delRes = await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${ctx.ownerToken}` },
        });
        expect(delRes.status).toBe(200);
        expect(await delRes.json()).toMatchObject({
          teamID: ctx.teamID,
          isCustom: false,
          bucket: "supadrive-default",
          region: "us-east-1",
          prefix: "tenants",
          hasCredentials: false,
          iamRoleArn: null,
          kmsKeyArn: null,
        });

        if (ctx.database) {
          const resetRow = (await ctx.database.query<{
            access_key_id_enc: string | null;
            secret_access_key_enc: string | null;
            is_custom: boolean;
          }>(
            "SELECT access_key_id_enc, secret_access_key_enc, is_custom FROM supadrive_storage_locations WHERE team_id = $1",
            [ctx.teamID],
          )).rows[0];
          expect(resetRow?.is_custom).toBe(false);
          expect(resetRow?.access_key_id_enc).toBeNull();
          expect(resetRow?.secret_access_key_enc).toBeNull();
        }

        const postResetPrepare = await ctx.app.request("/v1/files/uploads/prepare", {
          method: "POST",
          headers: { ...scopeHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/clip2.mov", sizeBytes: 12 }),
        });
        expect(postResetPrepare.status).toBe(201);
        const resetGrant = ctx.issuedGrants.at(-1);
        expect(resetGrant?.bucket).toBe("supadrive-default");
        expect(resetGrant?.credentials).toBeUndefined();
      } finally {
        await ctx.database?.close();
      }
    });

    it("serves /v1/files/encryption/key by mode, decrypts managed_kms slabs, supports encrypted direct uploads, and enforces client_e2ee nameKey", async () => {
      const ctx = await setup();
      try {
        const createSpace = async (name: string, encryptionMode: "none" | "managed_kms" | "client_e2ee") => {
          const res = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
            name,
            deviceID: "owner-mac",
            encryptionMode,
          }, ctx.ownerToken);
          expect(res.status).toBe(200);
          return (await res.json() as { fileSpace: { id: string } }).fileSpace.id;
        };

        const scopeHeaders = (fileSpaceID: string) => ({
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        });

        const noneID = await createSpace("Plain", "none");
        const kmsID = await createSpace("Managed", "managed_kms");
        const e2eeID = await createSpace("E2EE", "client_e2ee");

        const noneKeyRes = await ctx.app.request("/v1/files/encryption/key", { headers: scopeHeaders(noneID) });
        expect(noneKeyRes.status).toBe(200);
        expect(await noneKeyRes.json()).toEqual({ encryptionMode: "none", dekVersion: 1 });

        const e2eeKeyRes = await ctx.app.request("/v1/files/encryption/key", { headers: scopeHeaders(e2eeID) });
        expect(e2eeKeyRes.status).toBe(200);
        const e2eeKeyBody = await e2eeKeyRes.json() as Record<string, unknown>;
        expect(e2eeKeyBody).toEqual({ encryptionMode: "client_e2ee", dekVersion: 1 });
        expect(e2eeKeyBody.dekBase64).toBeUndefined();

        const kmsKeyRes = await ctx.app.request("/v1/files/encryption/key", { headers: scopeHeaders(kmsID) });
        expect(kmsKeyRes.status).toBe(200);
        expect(kmsKeyRes.headers.get("cache-control")).toBe("no-store");
        const kmsKeyBody = await kmsKeyRes.json() as { encryptionMode: string; dekVersion: number; dekBase64: string };
        expect(kmsKeyBody.encryptionMode).toBe("managed_kms");
        expect(kmsKeyBody.dekVersion).toBe(1);
        const dek = Buffer.from(kmsKeyBody.dekBase64, "base64");
        expect(dek).toHaveLength(32);

        const slabPrep = await ctx.app.request("/v1/files/slabs/prepare", {
          method: "POST",
          headers: { ...scopeHeaders(kmsID), "Content-Type": "application/json" },
          body: JSON.stringify({ sizeBytes: 1024 }),
        });
        expect(slabPrep.status).toBe(201);
        const { objectKey: slabKey } = await slabPrep.json() as { objectKey: string };

        const secret1 = Buffer.from("first encrypted slab entry");
        const secret2 = Buffer.from("second encrypted slab entry!");
        const env1 = encryptEnvelope(dek, secret1, `${kmsID}:${slabKey}:0`);
        const env2 = encryptEnvelope(dek, secret2, `${kmsID}:${slabKey}:${env1.byteLength}`);
        ctx.objectStore.objects.set(slabKey, new Uint8Array(Buffer.concat([env1, env2])));

        const batchRes = await ctx.app.request("/v1/files/batch", {
          method: "POST",
          headers: { ...scopeHeaders(kmsID), "Content-Type": "application/json" },
          body: JSON.stringify({
            operations: [
              {
                op: "put_slab_ref",
                path: "/s1.txt",
                slabObjectKey: slabKey,
                offset: 0,
                length: env1.byteLength,
                sizeBytes: secret1.byteLength,
                encrypted: true,
                contentType: "text/plain",
              },
              {
                op: "put_slab_ref",
                path: "/s2.txt",
                slabObjectKey: slabKey,
                offset: env1.byteLength,
                length: env2.byteLength,
                sizeBytes: secret2.byteLength,
                encrypted: true,
                contentType: "text/plain",
              },
            ],
          }),
        });
        expect(batchRes.status).toBe(200);

        const dl1 = await ctx.app.request("/v1/files/content?path=/s1.txt", { headers: scopeHeaders(kmsID) });
        expect(dl1.status).toBe(200);
        expect(await dl1.text()).toBe("first encrypted slab entry");

        const dl2 = await ctx.app.request("/v1/files/content?path=/s2.txt", { headers: scopeHeaders(kmsID) });
        expect(dl2.status).toBe(200);
        expect(await dl2.text()).toBe("second encrypted slab entry!");

        const prepUploadRes = await ctx.app.request("/v1/files/uploads/prepare", {
          method: "POST",
          headers: { ...scopeHeaders(e2eeID), "Content-Type": "application/json" },
          body: JSON.stringify({
            path: "/big.enc",
            sizeBytes: 100,
            encrypted: true,
            encryptedSizeBytes: 132,
            encryptionIV: "iv-base64",
            nameKey: "hmac-big-enc",
          }),
        });
        expect(prepUploadRes.status).toBe(201);
        const prepUpload = await prepUploadRes.json() as { uploadID: string; objectKey: string };
        expect(ctx.issuedGrants.at(-1)?.contentLength).toBe(132);

        ctx.objectStore.uploadedSizes.set(prepUpload.objectKey, 132);
        const finUploadRes = await ctx.app.request(`/v1/files/uploads/${prepUpload.uploadID}/finalize`, {
          method: "POST",
          headers: { ...scopeHeaders(e2eeID), "Content-Type": "application/json" },
          body: JSON.stringify({ contentSha256: "cipher-sha" }),
        });
        expect(finUploadRes.status).toBe(200);
        const finBody = await finUploadRes.json() as {
          item: { sizeBytes: number; encrypted: boolean; encryptionIV: string; contentSha256: string };
        };
        expect(finBody.item).toMatchObject({
          sizeBytes: 100,
          encrypted: true,
          encryptionIV: "iv-base64",
          contentSha256: "cipher-sha",
        });

        const dupNameKeyRes = await ctx.app.request("/v1/files/mkdir", {
          method: "POST",
          headers: { ...scopeHeaders(e2eeID), "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/other-name", nameKey: "hmac-big-enc" }),
        });
        expect(dupNameKeyRes.status).toBe(409);

        const e2eeSlabPrep = await ctx.app.request("/v1/files/slabs/prepare", {
          method: "POST",
          headers: { ...scopeHeaders(e2eeID), "Content-Type": "application/json" },
          body: JSON.stringify({ sizeBytes: 64 }),
        });
        expect(e2eeSlabPrep.status).toBe(201);
        const { objectKey: e2eeSlabKey } = await e2eeSlabPrep.json() as { objectKey: string };
        const e2eeBatchRes = await ctx.app.request("/v1/files/batch", {
          method: "POST",
          headers: { ...scopeHeaders(e2eeID), "Content-Type": "application/json" },
          body: JSON.stringify({
            operations: [
              {
                op: "put_slab_ref",
                path: "/opaque-1",
                slabObjectKey: e2eeSlabKey,
                offset: 0,
                length: 64,
                sizeBytes: 32,
                encrypted: true,
                encryptionIV: "slab-iv",
                nameKey: "hmac-opaque-1",
              },
            ],
          }),
        });
        expect(e2eeBatchRes.status).toBe(200);
      } finally {
        await ctx.database?.close();
      }
    });

    it("rotates managed_kms keys and keeps files, slabs, and thumbnails from earlier key versions readable", async () => {
      const ctx = await setup();
      try {
        const createSpace = async (name: string, encryptionMode: "none" | "managed_kms" | "client_e2ee") => {
          const res = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
            name,
            deviceID: "owner-mac",
            encryptionMode,
          }, ctx.ownerToken);
          return (await res.json() as { fileSpace: { id: string } }).fileSpace.id;
        };
        const fileSpaceID = await createSpace("Rotating", "managed_kms");
        const spacePath = `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}`;
        const headers = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        };
        const rotate = async (token: string, path = spacePath) => await ctx.app.request(`${path}/encryption/rotate`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        const putText = async (path: string, text: string) => {
          const res = await ctx.app.request(`/v1/files/content?path=${path}`, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "text/plain" },
            body: Buffer.from(text),
          });
          expect(res.status).toBe(201);
          return (await res.json() as { item: { objectKey: string; dekVersion?: number } }).item;
        };
        const readText = async (path: string) => {
          const res = await ctx.app.request(`/v1/files/content?path=${path}`, { headers });
          expect(res.status).toBe(200);
          return await res.text();
        };
        const keyFor = async (query = "") => {
          const res = await ctx.app.request(`/v1/files/encryption/key${query}`, { headers });
          return { status: res.status, cacheControl: res.headers.get("cache-control"), body: await res.json() as { dekVersion: number; dekBase64: string } };
        };
        const putSlab = async (path: string, dek: Buffer, text: string, dekVersion?: number) => {
          const prep = await ctx.app.request("/v1/files/slabs/prepare", {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ sizeBytes: 256 }),
          });
          const { objectKey } = await prep.json() as { objectKey: string };
          const envelope = encryptEnvelope(dek, Buffer.from(text), `${fileSpaceID}:${objectKey}:0`);
          ctx.objectStore.objects.set(objectKey, new Uint8Array(envelope));
          const res = await ctx.app.request("/v1/files/batch", {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({
              operations: [{
                op: "put_slab_ref",
                path,
                slabObjectKey: objectKey,
                offset: 0,
                length: envelope.byteLength,
                sizeBytes: text.length,
                encrypted: true,
                ...(dekVersion === undefined ? {} : { dekVersion }),
              }],
            }),
          });
          expect(res.status).toBe(200);
          return (await res.json() as { results: Array<{ item: { dekVersion?: number } }> }).results[0]!.item;
        };
        const putThumb = async (path: string, objectKey: string) => {
          const res = await ctx.app.request(`${spacePath}/thumbnail?path=${path}`, {
            method: "PUT",
            headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({ objectKey, jpeg: minimalValidJPEG.toString("base64") }),
          });
          expect(res.status).toBe(200);
        };
        const readThumb = async (path: string) => {
          const res = await ctx.app.request(`${spacePath}/thumbnail?path=${path}`, {
            headers: { Authorization: `Bearer ${ctx.ownerToken}` },
          });
          expect(res.status).toBe(200);
          return (await res.json() as { jpeg: string | null }).jpeg;
        };

        const v1Key = await keyFor();
        expect(v1Key.body.dekVersion).toBe(1);
        const dek1 = Buffer.from(v1Key.body.dekBase64, "base64");
        const oldItem = await putText("/old.txt", "written under key one");
        expect(oldItem.dekVersion).toBe(1);
        await putThumb("/old.txt", oldItem.objectKey);
        expect((await putSlab("/old-slab.txt", dek1, "slab under key one")).dekVersion).toBe(1);

        const keyResponse = await postJSON(ctx.app, `${spacePath}/keys`, { name: "ci", access: "write" }, ctx.ownerToken);
        const accessKeySecret = (await keyResponse.json() as { secret: string }).secret;
        const generatedBefore = ctx.generateCalls.length;
        expect((await rotate(ctx.memberToken)).status).toBe(403);
        expect((await rotate(accessKeySecret)).status).toBe(403);
        expect(ctx.generateCalls).toHaveLength(generatedBefore);
        const plainID = await createSpace("Plain", "none");
        const e2eeID = await createSpace("E2EE", "client_e2ee");
        expect((await rotate(ctx.ownerToken, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${plainID}`)).status).toBe(400);
        expect((await rotate(ctx.ownerToken, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${e2eeID}`)).status).toBe(400);
        expect(ctx.generateCalls).toHaveLength(generatedBefore);

        const rotated = await rotate(ctx.ownerToken);
        expect(rotated.status).toBe(200);
        expect(await rotated.json()).toEqual({ fileSpaceID, encryptionMode: "managed_kms", kmsKeyArn: null, dekVersion: 2 });
        const encryption = await ctx.app.request(`${spacePath}/encryption`, { headers: { Authorization: `Bearer ${ctx.ownerToken}` } });
        expect(await encryption.json()).toMatchObject({ dekVersion: 2 });

        const v2Key = await keyFor();
        expect(v2Key.body.dekVersion).toBe(2);
        const dek2 = Buffer.from(v2Key.body.dekBase64, "base64");
        expect(dek2.equals(dek1)).toBe(false);
        const v1Again = await keyFor("?version=1");
        expect(v1Again.status).toBe(200);
        expect(v1Again.cacheControl).toBe("no-store");
        expect(v1Again.body).toEqual({ encryptionMode: "managed_kms", dekVersion: 1, dekBase64: dek1.toString("base64") });
        expect((await keyFor("?version=9")).status).toBe(404);
        expect((await keyFor("?version=0")).status).toBe(400);

        expect(await readText("/old.txt")).toBe("written under key one");
        expect(await readText("/old-slab.txt")).toBe("slab under key one");
        expect(await readThumb("/old.txt")).toBe(minimalValidJPEG.toString("base64"));

        const newItem = await putText("/new.txt", "written under key two");
        expect(newItem.dekVersion).toBe(2);
        const stored = Buffer.from(ctx.objectStore.objects.get(newItem.objectKey)!);
        expect(decryptEnvelope(dek2, stored, `${fileSpaceID}:${newItem.objectKey}`).toString()).toBe("written under key two");
        expect(() => decryptEnvelope(dek1, stored, `${fileSpaceID}:${newItem.objectKey}`)).toThrow();
        expect(await readText("/new.txt")).toBe("written under key two");

        const copied = await putText("/old-copy.txt", "written under key one");
        expect(copied.objectKey).toBe(oldItem.objectKey);
        expect(copied.dekVersion).toBe(1);
        expect(await readText("/old-copy.txt")).toBe("written under key one");

        expect((await putSlab("/new-slab.txt", dek2, "slab under key two")).dekVersion).toBe(2);
        expect(await readText("/new-slab.txt")).toBe("slab under key two");
        expect((await putSlab("/pinned-slab.txt", dek1, "pinned to key one", 1)).dekVersion).toBe(1);
        expect(await readText("/pinned-slab.txt")).toBe("pinned to key one");

        await putThumb("/old.txt", oldItem.objectKey);
        expect(await readThumb("/old.txt")).toBe(minimalValidJPEG.toString("base64"));

        expect((await rotate(ctx.ownerToken)).status).toBe(200);
        expect(await readText("/old.txt")).toBe("written under key one");
        expect(await readText("/new.txt")).toBe("written under key two");
        const stat = await ctx.app.request("/v1/files/stat?path=/old.txt", { headers });
        expect(await stat.json()).toMatchObject({ item: { dekVersion: 1 } });

        if (ctx.database) {
          const rows = (await ctx.database.query<{ dek_version: number }>(
            "SELECT dek_version FROM supadrive_file_space_keys WHERE file_space_id = $1 ORDER BY dek_version",
            [fileSpaceID],
          )).rows;
          expect(rows.map((row) => Number(row.dek_version))).toEqual([1, 2, 3]);
        }
      } finally {
        await ctx.database?.close();
      }
    });

    it("coordinates shared and exclusive byte-range file locks with renewal, expiry, and conflicts", async () => {
      const ctx = await setup();
      try {
        const fsRes = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
          name: "Locks",
          deviceID: "owner-mac",
        }, ctx.ownerToken);
        const fileSpaceID = (await fsRes.json() as { fileSpace: { id: string } }).fileSpace.id;
        const headers = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
          "Content-Type": "application/json",
        };
        expect((await ctx.app.request("/v1/files/content?path=/shared.db", { method: "PUT", headers, body: "data" })).status).toBe(201);
        const acquire = async (body: Record<string, unknown>, requestHeaders: Record<string, string> = headers) =>
          await ctx.app.request("/v1/files/locks/acquire", {
            method: "POST",
            headers: requestHeaders,
            body: JSON.stringify({ path: "/shared.db", ...body }),
          });
        const list = async () => {
          const res = await ctx.app.request("/v1/files/locks?path=/shared.db", { headers });
          expect(res.status).toBe(200);
          return (await res.json() as { locks: Array<{ ownerID: string; lockType: string; rangeStart: number; rangeEnd: number }> }).locks;
        };

        const first = await acquire({ ownerID: "vm-a", lockType: "read", rangeStart: 0, rangeEnd: 99 });
        expect(first.status).toBe(200);
        expect(await first.json()).toMatchObject({
          lock: { fileSpaceID, branchID: "main", ownerID: "vm-a", lockType: "read", rangeStart: 0, rangeEnd: 99, expiresAt: "2026-12-19T02:00:30.000Z" },
        });
        expect((await acquire({ ownerID: "vm-b", lockType: "read", rangeStart: 50, rangeEnd: 150 })).status).toBe(200);

        const blocked = await acquire({ ownerID: "vm-c", lockType: "write", rangeStart: 100, rangeEnd: 200 });
        expect(blocked.status).toBe(409);
        expect(await blocked.json()).toMatchObject({
          error: "file is locked",
          conflict: { ownerID: "vm-b", lockType: "read", rangeStart: 50, rangeEnd: 150 },
        });
        expect((await acquire({ ownerID: "vm-c", lockType: "write", rangeStart: 200 })).status).toBe(200);
        expect((await acquire({ ownerID: "vm-d", lockType: "read", rangeStart: 300, rangeEnd: 400 })).status).toBe(409);

        const upgrade = await acquire({ ownerID: "vm-a", lockType: "write", rangeStart: 0, rangeEnd: 10 });
        expect(upgrade.status).toBe(200);
        expect(await upgrade.json()).toMatchObject({ lock: { ownerID: "vm-a", lockType: "write", rangeEnd: 10 } });
        const blockedUpgrade = await acquire({ ownerID: "vm-a", lockType: "write", rangeStart: 0, rangeEnd: 99 });
        expect(blockedUpgrade.status).toBe(409);
        expect(await blockedUpgrade.json()).toMatchObject({ conflict: { ownerID: "vm-b" } });
        expect((await acquire({ ownerID: "vm-a", lockType: "read", rangeStart: 0, rangeEnd: 99 })).status).toBe(200);

        expect((await list()).map((lock) => [lock.ownerID, lock.lockType, lock.rangeStart, lock.rangeEnd])).toEqual([
          ["vm-a", "read", 0, 99],
          ["vm-b", "read", 50, 150],
          ["vm-c", "write", 200, -1],
        ]);

        const release = async (ownerID: string) => {
          const res = await ctx.app.request("/v1/files/locks/release", {
            method: "POST",
            headers,
            body: JSON.stringify({ path: "/shared.db", ownerID }),
          });
          expect(res.status).toBe(200);
          return await res.json();
        };
        expect(await release("vm-b")).toEqual({ released: true });
        expect(await release("vm-b")).toEqual({ released: false });
        expect((await acquire({ ownerID: "vm-c", lockType: "write", rangeStart: 100, rangeEnd: -1 })).status).toBe(200);

        expect((await acquire({ ownerID: "vm-a", lockType: "read", rangeStart: 0, rangeEnd: 99, ttlSeconds: 120 })).status).toBe(200);
        ctx.advance(31_000);
        expect((await list()).map((lock) => lock.ownerID)).toEqual(["vm-a"]);
        expect((await acquire({ ownerID: "vm-d", lockType: "write", rangeStart: 100 })).status).toBe(200);
        ctx.advance(120_000);
        expect(await list()).toEqual([]);

        expect((await acquire({ ownerID: "vm-a", lockType: "read", rangeStart: 10, rangeEnd: 5 })).status).toBe(400);
        expect((await acquire({ ownerID: "vm-a", lockType: "read", ttlSeconds: 301 })).status).toBe(400);
        const missing = await ctx.app.request("/v1/files/locks/acquire", {
          method: "POST",
          headers,
          body: JSON.stringify({ path: "/missing.db", ownerID: "vm-a", lockType: "read" }),
        });
        expect(missing.status).toBe(404);

        const keyRes = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces/${fileSpaceID}/keys`, {
          name: "reader",
          access: "read",
        }, ctx.ownerToken);
        const readerHeaders = {
          Authorization: `Bearer ${(await keyRes.json() as { secret: string }).secret}`,
          "Content-Type": "application/json",
        };
        expect((await acquire({ ownerID: "reader", lockType: "write" }, readerHeaders)).status).toBe(403);
        expect((await acquire({ ownerID: "reader", lockType: "read" }, readerHeaders)).status).toBe(200);
      } finally {
        await ctx.database?.close();
      }
    });

    it("assumes the BYO iamRoleArn with STS for bucket validation, presigned grants, and object writes", async () => {
      const ctx = await setup();
      try {
        const fsRes = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
          name: "RoleBucket",
          deviceID: "owner-mac",
        }, ctx.ownerToken);
        const fileSpaceID = (await fsRes.json() as { fileSpace: { id: string } }).fileSpace.id;
        const roleArn = "arn:aws:iam::111122223333:role/supadrive-byo";
        const putRes = await ctx.app.request(`/v1/teams/${ctx.teamID}/storage`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${ctx.ownerToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ bucket: "role-bucket", region: "eu-west-1", prefix: "acme", iamRoleArn: roleArn }),
        });
        expect(putRes.status).toBe(200);
        expect(await putRes.json()).toMatchObject({ isCustom: true, iamRoleArn: roleArn, hasCredentials: false });
        expect(ctx.validatorCalls.at(-1)).toEqual({ teamID: ctx.teamID, bucket: "role-bucket", region: "eu-west-1", iamRoleArn: roleArn });

        const headers = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
        };
        const assumed = { accessKeyId: "ASSUMEDKEYID", secretAccessKey: "assumed-secret", sessionToken: "sts-token-1" };
        const prepareRes = await ctx.app.request("/v1/files/uploads/prepare", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/clip.mov", sizeBytes: 12 }),
        });
        expect(prepareRes.status).toBe(201);
        expect(ctx.issuedGrants.at(-1)).toMatchObject({ bucket: "role-bucket", region: "eu-west-1", credentials: assumed });

        const writeRes = await ctx.app.request("/v1/files/content?path=/note.txt", {
          method: "PUT",
          headers: { ...headers, "Content-Type": "text/plain" },
          body: "hello",
        });
        expect(writeRes.status).toBe(201);
        expect(ctx.objectStore.putCredentials.at(-1)).toEqual(assumed);
        expect(ctx.stsCalls.length).toBeGreaterThan(0);
        expect(new Set(ctx.stsCalls.map((call) => JSON.stringify(call)))).toEqual(new Set([
          JSON.stringify({ roleArn, externalId: ctx.teamID, region: "eu-west-1" }),
        ]));
      } finally {
        await ctx.database?.close();
      }
    });

    it("defaults new managed_kms filespaces to the configured KMS key", async () => {
      const defaultKeyArn = "arn:aws:kms:us-east-1:111122223333:key/staging-default";
      const ctx = await setup({ kms: { defaultKeyArn } });
      try {
        const create = async (name: string, body: Record<string, unknown>) => {
          const res = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
            name,
            deviceID: "owner-mac",
            ...body,
          }, ctx.ownerToken);
          expect(res.status).toBe(200);
          return (await res.json() as { fileSpace: { kmsKeyArn: string | null } }).fileSpace;
        };
        expect((await create("Defaulted", { encryptionMode: "managed_kms" })).kmsKeyArn).toBe(defaultKeyArn);
        const explicitArn = "arn:aws:kms:us-east-1:111122223333:key/explicit";
        expect((await create("Explicit", { encryptionMode: "managed_kms", kmsKeyArn: explicitArn })).kmsKeyArn).toBe(explicitArn);
        expect((await create("Plain", { encryptionMode: "none" })).kmsKeyArn).toBeNull();
        expect(ctx.generateCalls).toEqual([defaultKeyArn, explicitArn]);
      } finally {
        await ctx.database?.close();
      }
    });

    it("locks a copy-on-write branch file after its origin item is deleted on main", async () => {
      const ctx = await setup();
      try {
        const fsRes = await postJSON(ctx.app, `/v1/teams/${ctx.teamID}/workspaces/${ctx.workspaceID}/file-spaces`, {
          name: "BranchLocks",
          deviceID: "owner-mac",
        }, ctx.ownerToken);
        const fileSpaceID = (await fsRes.json() as { fileSpace: { id: string } }).fileSpace.id;
        const headers = {
          Authorization: `Bearer ${ctx.ownerToken}`,
          "x-supadrive-team-id": ctx.teamID,
          "x-supadrive-workspace-id": ctx.workspaceID,
          "x-supadrive-file-space-id": fileSpaceID,
          "Content-Type": "application/json",
        };
        expect((await ctx.app.request("/v1/files/content?path=/db.sqlite", { method: "PUT", headers, body: "v1" })).status).toBe(201);
        const branchRes = await ctx.app.request("/v1/branches", { method: "POST", headers, body: JSON.stringify({ name: "agent" }) });
        expect(branchRes.status).toBe(201);
        const cowRes = await ctx.app.request("/v1/files/content?path=/db.sqlite&branch=agent", { method: "PUT", headers, body: "v2" });
        expect(cowRes.status).toBe(200);
        expect(await cowRes.json()).toMatchObject({ item: { branchID: "agent", originItemID: expect.any(String) } });
        expect((await ctx.app.request("/v1/files?path=/db.sqlite", { method: "DELETE", headers })).status).toBe(200);

        const acquire = async (ownerID: string, lockType: "read" | "write") => await ctx.app.request("/v1/files/locks/acquire", {
          method: "POST",
          headers,
          body: JSON.stringify({ path: "/db.sqlite", branch: "agent", ownerID, lockType }),
        });
        const first = await acquire("vm-a", "write");
        expect(first.status).toBe(200);
        expect(await first.json()).toMatchObject({ lock: { branchID: "agent", ownerID: "vm-a", lockType: "write" } });
        const second = await acquire("vm-b", "read");
        expect(second.status).toBe(409);
        expect(await second.json()).toMatchObject({ conflict: { ownerID: "vm-a", lockType: "write" } });
        const listed = await ctx.app.request("/v1/files/locks?path=/db.sqlite&branch=agent", { headers });
        expect((await listed.json() as { locks: unknown[] }).locks).toHaveLength(1);
      } finally {
        await ctx.database?.close();
      }
    });
  });
}
