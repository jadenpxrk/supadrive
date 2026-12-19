import type { ApiConfig } from "../config.js";
import type { AwsSigV4Credentials } from "./aws-sigv4.js";

export type AwsCredentialSource = AwsSigV4Credentials | (() => Promise<AwsSigV4Credentials>);

export type Ec2InstanceCredentialsOptions = {
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
};

const IMDS_BASE_URL = "http://169.254.169.254";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export async function resolveAwsCredentials(source: AwsCredentialSource): Promise<AwsSigV4Credentials> {
  return typeof source === "function" ? await source() : source;
}

export function ec2InstanceCredentials(options: Ec2InstanceCredentialsOptions = {}): () => Promise<AwsSigV4Credentials> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  let cached: { credentials: AwsSigV4Credentials; expiresAt: Date } | undefined;
  let pending: Promise<{ credentials: AwsSigV4Credentials; expiresAt: Date }> | undefined;

  const request = async (path: string, init: RequestInit): Promise<string> => {
    const response = await fetchFn(`${IMDS_BASE_URL}${path}`, { ...init, signal: AbortSignal.timeout(2_000) });
    if (!response.ok) {
      throw new Error(`EC2 instance metadata request failed (${response.status})`);
    }
    return await response.text();
  };

  const load = async () => {
    const token = await request("/latest/api/token", {
      method: "PUT",
      headers: { "X-aws-ec2-metadata-token-ttl-seconds": "21600" },
    });
    const headers = { "X-aws-ec2-metadata-token": token };
    const roleName = (await request("/latest/meta-data/iam/security-credentials/", { headers })).split("\n")[0]?.trim();
    if (!roleName) {
      throw new Error("EC2 instance metadata has no IAM role");
    }
    const body = JSON.parse(await request(`/latest/meta-data/iam/security-credentials/${encodeURIComponent(roleName)}`, { headers })) as {
      Code?: string;
      AccessKeyId?: string;
      SecretAccessKey?: string;
      Token?: string;
      Expiration?: string;
    };
    const expiresAt = new Date(body.Expiration ?? "");
    if ((body.Code && body.Code !== "Success") || !body.AccessKeyId || !body.SecretAccessKey || !body.Token || Number.isNaN(expiresAt.getTime())) {
      throw new Error("EC2 instance metadata returned malformed credentials");
    }
    return {
      credentials: { accessKeyID: body.AccessKeyId, secretAccessKey: body.SecretAccessKey, sessionToken: body.Token },
      expiresAt,
    };
  };

  return async () => {
    if (cached && cached.expiresAt.getTime() - now().getTime() > REFRESH_MARGIN_MS) {
      return cached.credentials;
    }
    pending ??= load().finally(() => {
      pending = undefined;
    });
    cached = await pending;
    return cached.credentials;
  };
}

export function instanceCredentialsEnabled(config: ApiConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(config.kms?.region || config.storage.region)
    && config.nodeEnv !== "test"
    && env.AWS_EC2_METADATA_DISABLED !== "true";
}
