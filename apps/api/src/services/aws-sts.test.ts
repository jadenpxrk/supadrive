import { describe, expect, it } from "vitest";

import { resolveStorageCredentials } from "../routes/app-helpers.js";
import { defaultStorageBucketValidator } from "../routes/storage-routes.js";
import type { StorageGrantContext } from "../store/account-store.js";
import { AwsStsCredentialProvider, type StsCredentialProvider } from "./aws-sts.js";

function assumeRoleXML(input: { accessKeyId: string; secret: string; token: string; expiration: string }): string {
  return `<AssumeRoleResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
  <AssumeRoleResult>
    <Credentials>
      <AccessKeyId>${input.accessKeyId}</AccessKeyId>
      <SecretAccessKey>${input.secret}</SecretAccessKey>
      <SessionToken>${input.token}</SessionToken>
      <Expiration>${input.expiration}</Expiration>
    </Credentials>
  </AssumeRoleResult>
</AssumeRoleResponse>`;
}

function recordingFetch(responses: Array<() => Response>) {
  const requests: Array<{ url: string; headers: Record<string, string>; body: URLSearchParams }> = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: new URLSearchParams(String(init?.body)),
    });
    const next = responses.shift();
    if (!next) throw new Error("unexpected STS request");
    return next();
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("AwsStsCredentialProvider", () => {
  it("signs regional AssumeRole requests, decodes XML entities, and caches until five minutes before expiry", async () => {
    let now = new Date("2026-12-19T02:00:00.000Z");
    const { fetch, requests } = recordingFetch([
      () => new Response(assumeRoleXML({
        accessKeyId: "ASSUMEDKEYONE",
        secret: "secret&amp;one",
        token: "sts-token-1",
        expiration: "2026-12-19T03:00:00Z",
      }), { status: 200 }),
      () => new Response(assumeRoleXML({
        accessKeyId: "ASSUMEDKEYTWO",
        secret: "secret-two",
        token: "sts-token-2",
        expiration: "2026-12-19T04:00:00Z",
      }), { status: 200 }),
    ]);
    const provider = new AwsStsCredentialProvider({
      credentials: { accessKeyID: "TESTACCESSKEYID", secretAccessKey: "test-secret-key", sessionToken: "caller-token" },
      fetch,
      now: () => now,
    });
    const input = { roleArn: "arn:aws:iam::111122223333:role/byo", externalId: "team_1", region: "eu-west-1" };

    const first = await provider.assumeRole(input);
    expect(first).toEqual({
      accessKeyId: "ASSUMEDKEYONE",
      secretAccessKey: "secret&one",
      sessionToken: "sts-token-1",
      expiresAt: new Date("2026-12-19T03:00:00Z"),
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://sts.eu-west-1.amazonaws.com/");
    expect(Object.fromEntries(requests[0]!.body)).toEqual({
      Action: "AssumeRole",
      Version: "2011-06-15",
      RoleArn: input.roleArn,
      RoleSessionName: "supadrive-api",
      DurationSeconds: "3600",
      ExternalId: "team_1",
    });
    expect(requests[0]!.headers["X-Amz-Date"]).toBe("20261219T020000Z");
    expect(requests[0]!.headers["X-Amz-Security-Token"]).toBe("caller-token");
    expect(requests[0]!.headers["Content-Type"]).toBe("application/x-www-form-urlencoded; charset=utf-8");
    expect(requests[0]!.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=TESTACCESSKEYID\/20261219\/eu-west-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
    );

    now = new Date("2026-12-19T02:54:00.000Z");
    expect(await provider.assumeRole(input)).toBe(first);
    expect(requests).toHaveLength(1);

    now = new Date("2026-12-19T02:56:00.000Z");
    expect((await provider.assumeRole(input)).accessKeyId).toBe("ASSUMEDKEYTWO");
    expect(requests).toHaveLength(2);
  });

  it("uses the global endpoint without a region and keys the cache by external ID", async () => {
    const xml = () => new Response(assumeRoleXML({
      accessKeyId: "ASSUMEDKEY",
      secret: "secret",
      token: "sts-token",
      expiration: "2026-12-19T03:00:00Z",
    }), { status: 200 });
    const { fetch, requests } = recordingFetch([xml, xml]);
    const provider = new AwsStsCredentialProvider({
      credentials: async () => ({ accessKeyID: "TESTACCESSKEYID", secretAccessKey: "test-secret-key" }),
      fetch,
      now: () => new Date("2026-12-19T02:00:00.000Z"),
    });
    await provider.assumeRole({ roleArn: "arn:aws:iam::111122223333:role/byo" });
    await provider.assumeRole({ roleArn: "arn:aws:iam::111122223333:role/byo", externalId: "team_2" });
    expect(requests.map((request) => request.url)).toEqual(["https://sts.amazonaws.com/", "https://sts.amazonaws.com/"]);
    expect(requests[0]!.headers.Authorization).toContain("/us-east-1/sts/aws4_request");
    expect(requests[0]!.body.has("ExternalId")).toBe(false);
    expect(requests[1]!.body.get("ExternalId")).toBe("team_2");
  });

  it("reports STS errors and rejects malformed responses", async () => {
    const { fetch } = recordingFetch([
      () => new Response("<ErrorResponse><Error><Code>AccessDenied</Code><Message>not authorized &amp; denied</Message></Error></ErrorResponse>", { status: 403 }),
      () => new Response("<AssumeRoleResponse><AccessKeyId>ONLYKEY</AccessKeyId></AssumeRoleResponse>", { status: 200 }),
    ]);
    const provider = new AwsStsCredentialProvider({ credentials: { accessKeyID: "TESTACCESSKEYID", secretAccessKey: "test-secret-key" }, fetch });
    const input = { roleArn: "arn:aws:iam::111122223333:role/byo", region: "us-west-2" };
    await expect(provider.assumeRole(input)).rejects.toThrow("AWS STS AssumeRole failed (403): AccessDenied not authorized & denied");
    await expect(provider.assumeRole(input)).rejects.toThrow("AWS STS AssumeRole returned malformed credentials");
  });
});

describe("BYO iamRoleArn credentials", () => {
  const roleContext = {
    team: { id: "team_1" },
    appConfig: { region: "eu-west-1" },
    storageAuth: { isCustom: true, iamRoleArn: "arn:aws:iam::111122223333:role/byo" },
  } as unknown as StorageGrantContext;

  it("fails clearly without an STS provider", async () => {
    await expect(resolveStorageCredentials({ masterKey: null }, roleContext)).rejects.toThrow("AWS STS is not configured for iamRoleArn");
    await expect(defaultStorageBucketValidator({ teamID: "team_1", bucket: "b", region: "eu-west-1", iamRoleArn: "arn:aws:iam::111122223333:role/byo" }))
      .rejects.toThrow("AWS STS is not configured for iamRoleArn");
  });

  it("assumes the role with the team ID as external ID before checking the bucket", async () => {
    const calls: unknown[] = [];
    const provider: StsCredentialProvider = {
      async assumeRole(input) {
        calls.push(input);
        throw new Error("sts unavailable");
      },
    };
    await expect(defaultStorageBucketValidator(
      { teamID: "team_1", bucket: "b", region: "eu-west-1", iamRoleArn: "arn:aws:iam::111122223333:role/byo" },
      provider,
    )).rejects.toThrow("sts unavailable");
    expect(calls).toEqual([{ roleArn: "arn:aws:iam::111122223333:role/byo", externalId: "team_1", region: "eu-west-1" }]);
  });
});
