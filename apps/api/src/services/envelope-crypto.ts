import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

import type { ApiConfig } from "../config.js";

const ENVELOPE_MAGIC = Buffer.from("SDE1", "ascii");
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = ENVELOPE_MAGIC.length + IV_LENGTH + TAG_LENGTH;
const DEK_LENGTH = 32;
const LOCAL_PREFIX = "local:";
const KMS_PREFIX = "kms:";

export function isEncryptedEnvelope(payload: Uint8Array | Buffer): boolean {
  return payload.byteLength >= HEADER_LENGTH
    && ENVELOPE_MAGIC.every((byte, index) => payload[index] === byte);
}

export function encryptEnvelope(dek: Buffer, plaintext: Buffer, aad: string): Buffer {
  assertKeyLength(dek, "data encryption key");
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", dek, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([ENVELOPE_MAGIC, iv, tag, ciphertext]);
}

export function decryptEnvelope(dek: Buffer, payload: Buffer, aad: string): Buffer {
  assertKeyLength(dek, "data encryption key");
  if (!isEncryptedEnvelope(payload)) {
    throw new Error("invalid encrypted envelope");
  }
  const iv = payload.subarray(ENVELOPE_MAGIC.length, ENVELOPE_MAGIC.length + IV_LENGTH);
  const tag = payload.subarray(ENVELOPE_MAGIC.length + IV_LENGTH, HEADER_LENGTH);
  const ciphertext = payload.subarray(HEADER_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", dek, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encryptSecretString(masterKey: Buffer, plaintext: string): string {
  return encryptEnvelope(masterKey, Buffer.from(plaintext, "utf8"), "supadrive-secret").toString("base64");
}

export function decryptSecretString(masterKey: Buffer, encoded: string): string {
  const payload = Buffer.from(encoded, "base64");
  return decryptEnvelope(masterKey, payload, "supadrive-secret").toString("utf8");
}

export function deriveMasterKey(input: {
  masterKeyBase64?: string;
  sessionSecret?: string;
  nodeEnv: string;
}): Buffer | null {
  if (input.masterKeyBase64) {
    const key = Buffer.from(input.masterKeyBase64, "base64");
    assertKeyLength(key, "SUPADRIVE_MASTER_KEY_BASE64");
    return key;
  }
  if (input.nodeEnv === "production") {
    return null;
  }
  return createHash("sha256")
    .update(input.sessionSecret || "supadrive-dev-master-key")
    .digest();
}

export type KeyWrapper = {
  generateDataKey(kmsKeyArn?: string): Promise<{ plaintextDek: Buffer; wrappedDek: string }>;
  decryptDataKey(wrappedDek: string, kmsKeyArn?: string): Promise<Buffer>;
};

export class LocalMasterKeyWrapper implements KeyWrapper {
  constructor(private readonly masterKey: Buffer | null) {
    if (masterKey !== null) {
      assertKeyLength(masterKey, "master key");
    }
  }

  async generateDataKey(): Promise<{ plaintextDek: Buffer; wrappedDek: string }> {
    const masterKey = this.requireMasterKey();
    const plaintextDek = randomBytes(DEK_LENGTH);
    const wrappedDek = `${LOCAL_PREFIX}${encryptSecretString(masterKey, plaintextDek.toString("base64"))}`;
    return { plaintextDek, wrappedDek };
  }

  async decryptDataKey(wrappedDek: string): Promise<Buffer> {
    const masterKey = this.requireMasterKey();
    const encoded = wrappedDek.startsWith(LOCAL_PREFIX) ? wrappedDek.slice(LOCAL_PREFIX.length) : wrappedDek;
    const dek = Buffer.from(decryptSecretString(masterKey, encoded), "base64");
    assertKeyLength(dek, "data encryption key");
    return dek;
  }

  private requireMasterKey(): Buffer {
    if (!this.masterKey) {
      throw new Error("encryption master key is not configured");
    }
    return this.masterKey;
  }
}

export type AwsKmsKeyWrapperOptions = {
  region?: string;
  accessKeyID?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  endpointURL?: string;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
};

export class AwsKmsKeyWrapper implements KeyWrapper {
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly now: () => Date;

  constructor(private readonly options: AwsKmsKeyWrapperOptions) {
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
  }

  async generateDataKey(kmsKeyArn?: string): Promise<{ plaintextDek: Buffer; wrappedDek: string }> {
    if (!kmsKeyArn) {
      throw new Error("kmsKeyArn is required for AWS KMS key wrapping");
    }
    const response = await this.callKms<{ Plaintext?: string; CiphertextBlob?: string }>(
      "TrentService.GenerateDataKey",
      { KeyId: kmsKeyArn, KeySpec: "AES_256" },
      kmsKeyArn,
    );
    if (!response.Plaintext || !response.CiphertextBlob) {
      throw new Error("AWS KMS GenerateDataKey returned incomplete response");
    }
    const plaintextDek = Buffer.from(response.Plaintext, "base64");
    assertKeyLength(plaintextDek, "data encryption key");
    return { plaintextDek, wrappedDek: `${KMS_PREFIX}${response.CiphertextBlob}` };
  }

  async decryptDataKey(wrappedDek: string, kmsKeyArn?: string): Promise<Buffer> {
    const ciphertextBlob = wrappedDek.startsWith(KMS_PREFIX) ? wrappedDek.slice(KMS_PREFIX.length) : wrappedDek;
    const payload: Record<string, string> = { CiphertextBlob: ciphertextBlob };
    if (kmsKeyArn) {
      payload.KeyId = kmsKeyArn;
    }
    const response = await this.callKms<{ Plaintext?: string }>(
      "TrentService.Decrypt",
      payload,
      kmsKeyArn,
    );
    if (!response.Plaintext) {
      throw new Error("AWS KMS Decrypt returned no plaintext key");
    }
    const dek = Buffer.from(response.Plaintext, "base64");
    assertKeyLength(dek, "data encryption key");
    return dek;
  }

  private async callKms<T>(target: string, bodyObject: Record<string, string>, kmsKeyArn?: string): Promise<T> {
    const accessKeyID = this.options.accessKeyID;
    const secretAccessKey = this.options.secretAccessKey;
    if (!accessKeyID || !secretAccessKey) {
      throw new Error("AWS KMS credentials are not configured");
    }
    const region = extractKmsRegion(kmsKeyArn) ?? this.options.region;
    if (!region) {
      throw new Error("AWS KMS region is not configured");
    }
    const endpoint = this.options.endpointURL ?? `https://kms.${region}.amazonaws.com/`;
    const url = new URL(endpoint);
    const body = JSON.stringify(bodyObject);
    const payloadHash = sha256Hex(body);
    const amzDate = formatAmzDate(this.now());
    const dateStamp = amzDate.slice(0, 8);
    const service = "kms";
    const headers: Record<string, string> = {
      "content-type": "application/x-amz-json-1.1",
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      "x-amz-target": target,
      ...(this.options.sessionToken ? { "x-amz-security-token": this.options.sessionToken } : {}),
    };
    const sortedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join("");
    const signedHeaders = sortedHeaderNames.join(";");
    const canonicalRequest = [
      "POST",
      url.pathname || "/",
      url.search ? url.search.slice(1) : "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");
    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");
    const signingKey = deriveSigV4SigningKey(secretAccessKey, dateStamp, region, service);
    const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestHeaders: Record<string, string> = {
      "Content-Type": "application/x-amz-json-1.1",
      "X-Amz-Content-Sha256": payloadHash,
      "X-Amz-Date": amzDate,
      "X-Amz-Target": target,
      Authorization: authorization,
      ...(this.options.sessionToken ? { "X-Amz-Security-Token": this.options.sessionToken } : {}),
    };

    const response = await this.fetchFn(url.toString(), {
      method: "POST",
      headers: requestHeaders,
      body,
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`AWS KMS request failed (${response.status}): ${errorText}`);
    }
    return await response.json() as T;
  }
}

export class CompositeKeyWrapper implements KeyWrapper {
  constructor(
    private readonly local: KeyWrapper,
    private readonly awsKms?: KeyWrapper,
  ) {}

  async generateDataKey(kmsKeyArn?: string): Promise<{ plaintextDek: Buffer; wrappedDek: string }> {
    if (kmsKeyArn) {
      if (!this.awsKms) {
        throw new Error("AWS KMS is not configured for custom kmsKeyArn");
      }
      return await this.awsKms.generateDataKey(kmsKeyArn);
    }
    return await this.local.generateDataKey();
  }

  async decryptDataKey(wrappedDek: string, kmsKeyArn?: string): Promise<Buffer> {
    if (wrappedDek.startsWith(KMS_PREFIX) || kmsKeyArn) {
      if (!this.awsKms) {
        throw new Error("AWS KMS is not configured for custom kmsKeyArn");
      }
      return await this.awsKms.decryptDataKey(wrappedDek, kmsKeyArn);
    }
    return await this.local.decryptDataKey(wrappedDek);
  }
}

export function createKeyWrapper(config: ApiConfig): KeyWrapper {
  const masterKey = deriveMasterKey(config);
  const local = new LocalMasterKeyWrapper(masterKey);
  const awsKms = config.kms?.accessKeyID && config.kms?.secretAccessKey
    ? new AwsKmsKeyWrapper(config.kms)
    : undefined;
  return new CompositeKeyWrapper(local, awsKms);
}

function extractKmsRegion(kmsKeyArn: string | undefined): string | undefined {
  if (!kmsKeyArn) return undefined;
  const parts = kmsKeyArn.split(":");
  if (parts.length >= 6 && parts[0] === "arn" && parts[2] === "kms" && parts[3]) {
    return parts[3];
  }
  return undefined;
}

function assertKeyLength(key: Buffer, label: string): void {
  if (key.byteLength !== DEK_LENGTH) {
    throw new Error(`${label} must be ${DEK_LENGTH} bytes`);
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}

function deriveSigV4SigningKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

function formatAmzDate(date: Date): string {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}
