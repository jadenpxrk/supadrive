export type ApiConfig = {
  nodeEnv: string;
  host?: string;
  port: number;
  databaseURL?: string;
  databaseDirectURL?: string;
  databaseReadURLs?: string[];
  databasePool?: DatabasePoolConfig;
  sessionSecret?: string;
  allowedLoginEmails: string[];
  returnLoginCodes: boolean;
  sessionTTLSeconds: number;
  allowLegacyStorageUploads: boolean;
  email: EmailConfig;
  google: GoogleConfig;
  openAI?: OpenAIConfig;
  storage: StorageConfig;
  fileProviderPush: FileProviderPushConfig;
  masterKeyBase64?: string;
  kms?: KmsConfig;
  regions?: RegionConfig;
};

export type DatabasePoolConfig = {
  max: number;
  readMax: number;
  idleTimeoutMs: number;
  connectionTimeoutMs: number;
  queryTimeoutMs: number;
};

export type RegionConfig = {
  multiZone: string[];
  highPerformance: string[];
};

export const defaultRegions: RegionConfig = {
  multiZone: ["us-east-1", "us-west-2", "eu-west-1", "ap-southeast-2"],
  highPerformance: ["us-east-1", "us-west-2"],
};

export type KmsConfig = {
  region?: string;
  accessKeyID?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  endpointURL?: string;
  defaultKeyArn?: string;
};

export type EmailConfig = {
  provider: "console" | "resend" | "postmark";
  apiKey?: string;
  from?: string;
};

export type GoogleConfig = {
  clientID?: string;
};

export type OpenAIConfig = {
  apiKey?: string;
  model?: string;
};

export type StorageConfig = {
  bucket: string;
  region: string;
  endpointURL?: string;
  prefix: string;
  accessKeyID?: string;
  secretAccessKey?: string;
  sessionToken?: string;
};

export type FileProviderPushConfig = {
  keyID?: string;
  teamID?: string;
  privateKey?: string;
  bundleID?: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const config: ApiConfig = {
    nodeEnv,
    host: env.HOST,
    port: parseInteger(env.PORT, 8080),
    databaseURL: env.DATABASE_URL,
    databaseDirectURL: env.DATABASE_DIRECT_URL?.trim() || undefined,
    databaseReadURLs: parseList(env.DATABASE_READ_URL, []),
    databasePool: {
      max: parseInteger(env.DATABASE_POOL_MAX, 20),
      readMax: parseInteger(env.DATABASE_READ_POOL_MAX, 20),
      idleTimeoutMs: parseInteger(env.DATABASE_IDLE_TIMEOUT_MS, 30_000),
      connectionTimeoutMs: parseInteger(env.DATABASE_CONNECT_TIMEOUT_MS, 5_000),
      queryTimeoutMs: parseInteger(env.DATABASE_QUERY_TIMEOUT_MS, 30_000),
    },
    sessionSecret: env.SESSION_SECRET,
    allowedLoginEmails: parseEmailList(env.SUPADRIVE_ALLOWED_LOGIN_EMAILS),
    returnLoginCodes: env.SUPADRIVE_API_RETURN_LOGIN_CODES === "1",
    sessionTTLSeconds: parseInteger(env.SUPADRIVE_SESSION_TTL_SECONDS, 60 * 60 * 24 * 30),
    allowLegacyStorageUploads: env.SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS === "true",
    email: {
      provider: emailProvider(env.SUPADRIVE_EMAIL_PROVIDER, nodeEnv),
      apiKey: env.EMAIL_PROVIDER_API_KEY,
      from: env.SUPADRIVE_EMAIL_FROM,
    },
    google: {
      clientID: env.SUPADRIVE_GOOGLE_CLIENT_ID,
    },
    openAI: {
      apiKey: env.OPENAI_API_KEY,
      model: env.SUPADRIVE_OPENAI_SEARCH_MODEL,
    },
    storage: {
      bucket: env.SUPADRIVE_STORAGE_BUCKET ?? "",
      region: env.SUPADRIVE_STORAGE_REGION ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? "",
      endpointURL: env.SUPADRIVE_STORAGE_ENDPOINT_URL,
      prefix: env.SUPADRIVE_STORAGE_PREFIX ?? "tenants",
      accessKeyID: env.SUPADRIVE_STORAGE_ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.SUPADRIVE_STORAGE_SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY,
      sessionToken: env.SUPADRIVE_STORAGE_SESSION_TOKEN ?? (env.SUPADRIVE_STORAGE_ACCESS_KEY_ID ? undefined : env.AWS_SESSION_TOKEN),
    },
    fileProviderPush: {
      keyID: env.SUPADRIVE_APNS_KEY_ID,
      teamID: env.SUPADRIVE_APNS_TEAM_ID,
      privateKey: env.SUPADRIVE_APNS_PRIVATE_KEY_BASE64
        ? Buffer.from(env.SUPADRIVE_APNS_PRIVATE_KEY_BASE64, "base64").toString("utf8")
        : undefined,
      bundleID: env.SUPADRIVE_IOS_BUNDLE_ID ?? "app.supadrive.mobile",
    },
    masterKeyBase64: env.SUPADRIVE_MASTER_KEY_BASE64,
    kms: {
      region: env.SUPADRIVE_KMS_REGION ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
      accessKeyID: env.SUPADRIVE_KMS_ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.SUPADRIVE_KMS_SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY,
      sessionToken: env.SUPADRIVE_KMS_SESSION_TOKEN ?? env.AWS_SESSION_TOKEN,
      endpointURL: env.SUPADRIVE_KMS_ENDPOINT_URL,
      defaultKeyArn: env.AWS_KMS_KEY_ARN,
    },
    regions: {
      multiZone: parseList(env.SUPADRIVE_MULTI_ZONE_REGIONS, defaultRegions.multiZone),
      highPerformance: parseList(env.SUPADRIVE_HIGH_PERFORMANCE_REGIONS, defaultRegions.highPerformance),
    },
  };
  validateConfig(config);
  return config;
}

function emailProvider(value: string | undefined, nodeEnv: string): EmailConfig["provider"] {
  if (value === "resend" || value === "postmark" || value === "console") {
    return value;
  }
  return nodeEnv === "production" ? "resend" : "console";
}

function parseEmailList(value: string | undefined): string[] {
  return [...new Set((value ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean))];
}

function parseList(value: string | undefined, fallback: string[]): string[] {
  const items = [...new Set((value ?? "").split(",").map((item) => item.trim()).filter(Boolean))];
  return items.length > 0 ? items : fallback;
}

function parseInteger(value: string | undefined, fallback: number): number {
  return value === undefined ? fallback : Number(value);
}

function validateConfig(config: ApiConfig): void {
  if (!Number.isInteger(config.port) || config.port <= 0 || config.port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  if (!Number.isSafeInteger(config.sessionTTLSeconds) || config.sessionTTLSeconds <= 0) {
    throw new Error("SUPADRIVE_SESSION_TTL_SECONDS must be a positive integer.");
  }
  if (config.databasePool) {
    const databasePoolChecks: [string, number][] = [
      ["DATABASE_POOL_MAX", config.databasePool.max],
      ["DATABASE_READ_POOL_MAX", config.databasePool.readMax],
      ["DATABASE_IDLE_TIMEOUT_MS", config.databasePool.idleTimeoutMs],
      ["DATABASE_CONNECT_TIMEOUT_MS", config.databasePool.connectionTimeoutMs],
      ["DATABASE_QUERY_TIMEOUT_MS", config.databasePool.queryTimeoutMs],
    ];
    for (const [name, value] of databasePoolChecks) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer.`);
      }
    }
  }
  if (config.allowedLoginEmails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error("SUPADRIVE_ALLOWED_LOGIN_EMAILS must contain comma-separated email addresses.");
  }
  const pushValues = [config.fileProviderPush.keyID, config.fileProviderPush.teamID, config.fileProviderPush.privateKey];
  if (pushValues.some(Boolean) && !pushValues.every(Boolean)) {
    throw new Error("SUPADRIVE_APNS_KEY_ID, SUPADRIVE_APNS_TEAM_ID, and SUPADRIVE_APNS_PRIVATE_KEY_BASE64 must be configured together.");
  }
  const missing = [
    ["SUPADRIVE_STORAGE_BUCKET", config.storage.bucket],
    ["SUPADRIVE_STORAGE_REGION", config.storage.region],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (config.nodeEnv !== "test" && missing.length > 0) {
    throw new Error(`Missing API storage configuration: ${missing.join(", ")}.`);
  }
  if (config.nodeEnv !== "production") {
    return;
  }
  if (config.email.provider === "console") {
    throw new Error("SUPADRIVE_EMAIL_PROVIDER must be resend or postmark in production.");
  }
  const productionMissing = [
    ["DATABASE_URL", config.databaseURL],
    ["SESSION_SECRET", config.sessionSecret],
    ["SUPADRIVE_STORAGE_ENDPOINT_URL", config.storage.endpointURL],
    ["SUPADRIVE_STORAGE_ACCESS_KEY_ID", config.storage.accessKeyID],
    ["SUPADRIVE_STORAGE_SECRET_ACCESS_KEY", config.storage.secretAccessKey],
  ].filter(([, value]) => !value).map(([name]) => name as string);
  missing.push(...productionMissing);
  if (!config.email.apiKey) {
    missing.push("EMAIL_PROVIDER_API_KEY");
  }
  if (!config.email.from) {
    missing.push("SUPADRIVE_EMAIL_FROM");
  }
  if (missing.length > 0) {
    throw new Error(`Missing production API configuration: ${missing.join(", ")}.`);
  }
  if (config.returnLoginCodes) {
    throw new Error("SUPADRIVE_API_RETURN_LOGIN_CODES must not be enabled in production.");
  }
}
