import { createHash, randomBytes } from "node:crypto";

export const ACCESS_KEY_PREFIX = "sd_k_";

export function isAccessKeyToken(token: string): boolean {
  return token.startsWith(ACCESS_KEY_PREFIX);
}

export function generateAccessKeySecret(): { secret: string; keyPrefix: string; keyHash: string } {
  const secret = `${ACCESS_KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
  return {
    secret,
    keyPrefix: secret.slice(0, 12),
    keyHash: hashAccessKeySecret(secret),
  };
}

export function hashAccessKeySecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}
