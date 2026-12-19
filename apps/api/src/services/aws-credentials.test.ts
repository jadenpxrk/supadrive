import { describe, expect, it } from "vitest";

import { testConfig } from "../files-test-helpers.js";
import { ec2InstanceCredentials, instanceCredentialsEnabled } from "./aws-credentials.js";
import { AwsKmsKeyWrapper } from "./envelope-crypto.js";

type RecordedRequest = { method: string; url: string; headers: Record<string, string> };

function metadataFetch(credentials: Array<Record<string, string>>) {
  const requests: RecordedRequest[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const request = { method: init?.method ?? "GET", url: String(url), headers: (init?.headers ?? {}) as Record<string, string> };
    requests.push(request);
    if (request.url.endsWith("/latest/api/token")) {
      return new Response(`imds-token-${requests.filter((candidate) => candidate.method === "PUT").length}`);
    }
    if (request.url.endsWith("/security-credentials/")) {
      return new Response("supadrive-api-role\n");
    }
    if (request.url.endsWith("/security-credentials/supadrive-api-role")) {
      const next = credentials.shift();
      if (!next) throw new Error("unexpected credential request");
      return new Response(JSON.stringify(next));
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("EC2 instance metadata credentials", () => {
  it("uses IMDSv2 to discover the role, caches credentials, and refreshes five minutes before expiry", async () => {
    let now = new Date("2026-12-19T02:00:00.000Z");
    const { fetch, requests } = metadataFetch([
      { Code: "Success", AccessKeyId: "INSTANCEKEYONE", SecretAccessKey: "instance-secret-1", Token: "imds-session-1", Expiration: "2026-12-19T03:00:00Z" },
      { Code: "Success", AccessKeyId: "INSTANCEKEYTWO", SecretAccessKey: "instance-secret-2", Token: "imds-session-2", Expiration: "2026-12-19T04:00:00Z" },
    ]);
    const resolve = ec2InstanceCredentials({ fetch, now: () => now });

    const [first, concurrent] = await Promise.all([resolve(), resolve()]);
    expect(first).toEqual({ accessKeyID: "INSTANCEKEYONE", secretAccessKey: "instance-secret-1", sessionToken: "imds-session-1" });
    expect(concurrent).toBe(first);
    expect(requests.map((request) => [request.method, request.url])).toEqual([
      ["PUT", "http://169.254.169.254/latest/api/token"],
      ["GET", "http://169.254.169.254/latest/meta-data/iam/security-credentials/"],
      ["GET", "http://169.254.169.254/latest/meta-data/iam/security-credentials/supadrive-api-role"],
    ]);
    expect(requests[0]!.headers).toEqual({ "X-aws-ec2-metadata-token-ttl-seconds": "21600" });
    expect(requests[1]!.headers).toEqual({ "X-aws-ec2-metadata-token": "imds-token-1" });
    expect(requests[2]!.headers).toEqual({ "X-aws-ec2-metadata-token": "imds-token-1" });

    now = new Date("2026-12-19T02:54:00.000Z");
    expect(await resolve()).toBe(first);
    expect(requests).toHaveLength(3);

    now = new Date("2026-12-19T02:56:00.000Z");
    expect((await resolve()).accessKeyID).toBe("INSTANCEKEYTWO");
    expect(requests).toHaveLength(6);
    expect(requests[4]!.headers).toEqual({ "X-aws-ec2-metadata-token": "imds-token-2" });
  });

  it("rejects malformed or failed metadata credentials", async () => {
    const { fetch } = metadataFetch([{ Code: "Failure", AccessKeyId: "", SecretAccessKey: "", Token: "", Expiration: "" }]);
    await expect(ec2InstanceCredentials({ fetch })()).rejects.toThrow("EC2 instance metadata returned malformed credentials");
    const denied = (async () => new Response("forbidden", { status: 403 })) as typeof globalThis.fetch;
    await expect(ec2InstanceCredentials({ fetch: denied })()).rejects.toThrow("EC2 instance metadata request failed (403)");
  });

  it("signs KMS requests with instance credentials when no static keys exist", async () => {
    const { fetch: imdsFetch } = metadataFetch([
      { Code: "Success", AccessKeyId: "INSTANCEKEYONE", SecretAccessKey: "instance-secret-1", Token: "imds-session-1", Expiration: "2026-12-19T03:00:00Z" },
    ]);
    const kmsHeaders: Array<Record<string, string>> = [];
    const kmsFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      kmsHeaders.push(init?.headers as Record<string, string>);
      return new Response(JSON.stringify({ Plaintext: Buffer.alloc(32, 7).toString("base64") }));
    }) as typeof globalThis.fetch;
    const now = () => new Date("2026-12-19T02:00:00.000Z");
    const wrapper = new AwsKmsKeyWrapper({
      region: "us-west-2",
      credentials: ec2InstanceCredentials({ fetch: imdsFetch, now }),
      fetch: kmsFetch,
      now,
    });
    expect(await wrapper.decryptDataKey("kms:blob")).toEqual(Buffer.alloc(32, 7));
    expect(kmsHeaders[0]!["X-Amz-Security-Token"]).toBe("imds-session-1");
    expect(kmsHeaders[0]!.Authorization).toContain("Credential=INSTANCEKEYONE/20261219/us-west-2/kms/aws4_request");
  });

  it("enables instance credentials only outside tests with a region and metadata allowed", () => {
    const production = { ...testConfig, nodeEnv: "production", storage: { ...testConfig.storage, region: "us-east-1" } };
    expect(instanceCredentialsEnabled(production, {})).toBe(true);
    expect(instanceCredentialsEnabled(production, { AWS_EC2_METADATA_DISABLED: "true" })).toBe(false);
    expect(instanceCredentialsEnabled({ ...production, nodeEnv: "test" }, {})).toBe(false);
    expect(instanceCredentialsEnabled({ ...production, storage: { ...production.storage, region: "" } }, {})).toBe(false);
  });
});
