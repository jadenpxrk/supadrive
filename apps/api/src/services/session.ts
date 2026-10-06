import { createHash, randomInt } from "node:crypto";

export function sessionTokenDigest(token: string): string {
  return `sha256:${createHash("sha256").update(token).digest("hex")}`;
}

export function sessionExpiry(now = new Date(), ttlSeconds: number): string {
  return new Date(now.getTime() + ttlSeconds * 1000).toISOString();
}

export function loginCodeExpiry(now = new Date()): string {
  return new Date(now.getTime() + 10 * 60 * 1000).toISOString();
}

export function createLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}
