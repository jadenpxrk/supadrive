import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import { GoogleIDTokenVerifier } from "./google-id-token.js";

describe("GoogleIDTokenVerifier", () => {
  it("verifies a Google ID token against Google JWKs", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const verifier = new GoogleIDTokenVerifier({
      clientID: "supadrive-google-client-id",
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      fetchImpl: async () => Response.json({ keys: [{ ...jwk, kid: "test-key" }] }),
    });
    const token = signedToken(privateKey, {
      aud: "supadrive-google-client-id",
      email: "Person@Example.com",
      email_verified: "true",
      exp: 1_767_312_000,
      iss: "https://accounts.google.com",
      name: "Person Example",
      sub: "google-subject",
    });

    await expect(verifier.verify(token)).resolves.toEqual({
      email: "person@example.com",
      name: "Person Example",
      subject: "google-subject",
    });
  });

  it("rejects the wrong audience", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const verifier = new GoogleIDTokenVerifier({
      clientID: "supadrive-google-client-id",
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      fetchImpl: async () => Response.json({ keys: [{ ...jwk, kid: "test-key" }] }),
    });
    const token = signedToken(privateKey, {
      aud: "other-client-id",
      email: "person@example.com",
      email_verified: true,
      exp: 1_767_225_600,
      iss: "https://accounts.google.com",
      sub: "google-subject",
    });

    await expect(verifier.verify(token)).rejects.toThrow("invalid Google token audience");
  });

  it("caches Google signing keys using the response lifetime", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    let requests = 0;
    const verifier = new GoogleIDTokenVerifier({
      clientID: "supadrive-google-client-id",
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      fetchImpl: async (_input, init) => {
        requests += 1;
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return Response.json(
          { keys: [{ ...jwk, kid: "test-key" }] },
          { headers: { "Cache-Control": "public, max-age=3600" } },
        );
      },
    });
    const token = signedToken(privateKey, {
      aud: "supadrive-google-client-id",
      email: "person@example.com",
      email_verified: true,
      exp: 1_767_312_000,
      iss: "https://accounts.google.com",
      sub: "google-subject",
    });

    await verifier.verify(token);
    await verifier.verify(token);

    expect(requests).toBe(1);
  });

  it("rejects oversized tokens before fetching signing keys", async () => {
    let requests = 0;
    const verifier = new GoogleIDTokenVerifier({
      clientID: "supadrive-google-client-id",
      fetchImpl: async () => {
        requests += 1;
        return Response.json({ keys: [] });
      },
    });

    await expect(verifier.verify("a".repeat(16 * 1024 + 1))).rejects.toThrow("too large");
    expect(requests).toBe(0);
  });
});

function signedToken(privateKey: KeyObject, payload: Record<string, unknown>): string {
  const header = { alg: "RS256", kid: "test-key", typ: "JWT" };
  const encodedHeader = base64URL(JSON.stringify(header));
  const encodedPayload = base64URL(JSON.stringify(payload));
  const signature = sign("RSA-SHA256", Buffer.from(`${encodedHeader}.${encodedPayload}`), privateKey);
  return `${encodedHeader}.${encodedPayload}.${signature.toString("base64url")}`;
}

function base64URL(value: string): string {
  return Buffer.from(value).toString("base64url");
}
