import { createSign } from "node:crypto";
import { connect } from "node:http2";

import type { FileProviderPushConfig } from "../config.js";

const pushRequestTimeoutMs = 10_000;

export type FileProviderPush = {
  token: string;
  environment: "sandbox" | "production";
  domainID: string;
};

export interface FileProviderPushSender {
  send(push: FileProviderPush): Promise<void>;
}

export class NoopFileProviderPushSender implements FileProviderPushSender {
  async send(): Promise<void> {}
}

export class APNsFileProviderPushSender implements FileProviderPushSender {
  private cachedAuthorization?: { value: string; expiresAt: number };

  constructor(private readonly config: Required<FileProviderPushConfig>, private readonly now: () => Date = () => new Date()) {}

  async send(push: FileProviderPush): Promise<void> {
    const origin = push.environment === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";
    const client = connect(origin);
    try {
      await new Promise<void>((resolve, reject) => {
        const request = client.request({
          ":method": "POST",
          ":path": `/3/device/${push.token}`,
          authorization: `bearer ${this.authorization()}`,
          "apns-topic": `${this.config.bundleID}.pushkit.fileprovider`,
          "apns-push-type": "fileprovider",
          "apns-priority": "10",
          "content-type": "application/json",
        });
        let status = 0;
        let responseBody = "";
        request.setEncoding("utf8");
        request.on("response", (headers) => { status = Number(headers[":status"] ?? 0); });
        request.on("data", (chunk: string) => { responseBody += chunk; });
        request.on("end", () => {
          if (status === 200) resolve();
          else reject(new Error(`APNs file provider push failed with ${status}: ${responseBody}`));
        });
        request.on("error", reject);
        request.setTimeout(pushRequestTimeoutMs, () => {
          request.destroy(new Error("APNs file provider push timed out"));
        });
        request.end(JSON.stringify({
          "container-identifier": "NSFileProviderWorkingSetContainerItemIdentifier",
          domain: push.domainID,
        }));
      });
    } finally {
      client.close();
    }
  }

  private authorization(): string {
    const nowSeconds = Math.floor(this.now().getTime() / 1_000);
    if (this.cachedAuthorization && this.cachedAuthorization.expiresAt > nowSeconds) return this.cachedAuthorization.value;
    const header = base64URL(JSON.stringify({ alg: "ES256", kid: this.config.keyID }));
    const claims = base64URL(JSON.stringify({ iss: this.config.teamID, iat: nowSeconds }));
    const unsigned = `${header}.${claims}`;
    const signature = createSign("SHA256")
      .update(unsigned)
      .sign({ key: this.config.privateKey, dsaEncoding: "ieee-p1363" });
    const value = `${unsigned}.${signature.toString("base64url")}`;
    this.cachedAuthorization = { value, expiresAt: nowSeconds + 50 * 60 };
    return value;
  }
}

export function createFileProviderPushSender(config: FileProviderPushConfig): FileProviderPushSender {
  if (!config.keyID || !config.teamID || !config.privateKey || !config.bundleID) return new NoopFileProviderPushSender();
  return new APNsFileProviderPushSender(config as Required<FileProviderPushConfig>);
}

function base64URL(value: string): string {
  return Buffer.from(value).toString("base64url");
}
