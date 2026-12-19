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
import type { StorageGrantIssueInput } from "./storage/storage-grant-issuer.js";
import { storageGrantMethod } from "./storage/storage-grant-issuer.js";
import type { AccountStore } from "./store/account-store.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";
import { PostgresAccountStore } from "./store/postgres-account-store.js";

const testMasterKey = randomBytes(32);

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
    async function setup() {
      let database: PostgresDatabase | undefined;
      let store: AccountStore;
      if (backend === "postgres") {
        database = testDatabase();
        await runMigrations(database);
        store = new PostgresAccountStore(database);
      } else {
        store = new MemoryAccountStore();
      }
      const objectStore = new FakeFileSpaceObjectStore();
      const issuedGrants: StorageGrantIssueInput[] = [];
      const seenPreviews: Array<string | undefined> = [];
      const validatorCalls: Array<unknown> = [];
      let failValidator = false;
      const app = createApp({
        config: encryptionTestConfig,
        store,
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
        now: () => new Date("2026-12-19T02:00:00.000Z"),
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
  });
}
