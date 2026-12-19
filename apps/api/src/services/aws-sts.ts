import type { ApiConfig } from "../config.js";
import { ec2InstanceCredentials, instanceCredentialsEnabled, resolveAwsCredentials, type AwsCredentialSource } from "./aws-credentials.js";
import { signAwsSigV4Request } from "./aws-sigv4.js";

export type StsAssumedCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiresAt: Date;
};

export type StsCredentialProvider = {
  assumeRole(input: {
    roleArn: string;
    externalId?: string;
    region?: string;
  }): Promise<StsAssumedCredentials>;
};

export type AwsStsCredentialProviderOptions = {
  credentials: AwsCredentialSource;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
};

const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export class AwsStsCredentialProvider implements StsCredentialProvider {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly now: () => Date;
  private readonly cache = new Map<string, StsAssumedCredentials>();

  constructor(private readonly options: AwsStsCredentialProviderOptions) {
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  async assumeRole(input: {
    roleArn: string;
    externalId?: string;
    region?: string;
  }): Promise<StsAssumedCredentials> {
    const region = input.region || "us-east-1";
    const cacheKey = `${input.roleArn}\0${input.externalId ?? ""}\0${region}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt.getTime() - this.now().getTime() > REFRESH_MARGIN_MS) {
      return cached;
    }
    const params = new URLSearchParams({
      Action: "AssumeRole",
      Version: "2011-06-15",
      RoleArn: input.roleArn,
      RoleSessionName: "supadrive-api",
      DurationSeconds: "3600",
    });
    if (input.externalId) params.set("ExternalId", input.externalId);
    const endpoint = input.region ? `https://sts.${input.region}.amazonaws.com/` : "https://sts.amazonaws.com/";
    const signed = signAwsSigV4Request({
      url: new URL(endpoint),
      service: "sts",
      region,
      credentials: await resolveAwsCredentials(this.options.credentials),
      contentType: "application/x-www-form-urlencoded; charset=utf-8",
      body: params.toString(),
      now: this.now(),
    });
    const response = await this.fetchFn(signed.url, { method: "POST", headers: signed.headers, body: signed.body });
    const text = await response.text();
    if (!response.ok) {
      const code = xmlValue(text, "Code");
      const message = xmlValue(text, "Message");
      throw new Error(`AWS STS AssumeRole failed (${response.status})${code ? `: ${code}` : ""}${message ? ` ${message}` : ""}`);
    }
    const accessKeyId = xmlValue(text, "AccessKeyId");
    const secretAccessKey = xmlValue(text, "SecretAccessKey");
    const sessionToken = xmlValue(text, "SessionToken");
    const expiration = xmlValue(text, "Expiration");
    const expiresAt = expiration ? new Date(expiration) : undefined;
    if (!accessKeyId || !secretAccessKey || !sessionToken || !expiresAt || Number.isNaN(expiresAt.getTime())) {
      throw new Error("AWS STS AssumeRole returned malformed credentials");
    }
    const credentials = { accessKeyId, secretAccessKey, sessionToken, expiresAt };
    this.cache.set(cacheKey, credentials);
    return credentials;
  }
}

export function createStsCredentialProvider(config: ApiConfig): StsCredentialProvider | undefined {
  const source = [config.kms, config.storage].find((candidate) => candidate?.accessKeyID && candidate.secretAccessKey);
  if (source?.accessKeyID && source.secretAccessKey) {
    return new AwsStsCredentialProvider({
      credentials: {
        accessKeyID: source.accessKeyID,
        secretAccessKey: source.secretAccessKey,
        ...(source.sessionToken ? { sessionToken: source.sessionToken } : {}),
      },
    });
  }
  return instanceCredentialsEnabled(config)
    ? new AwsStsCredentialProvider({ credentials: ec2InstanceCredentials() })
    : undefined;
}

function xmlValue(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  return match ? decodeXmlEntities(match[1]!.trim()) : undefined;
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_entity, code: string) => {
    switch (code) {
    case "amp": return "&";
    case "lt": return "<";
    case "gt": return ">";
    case "quot": return "\"";
    case "apos": return "'";
    default: return String.fromCodePoint(code.startsWith("#x") ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    }
  });
}
