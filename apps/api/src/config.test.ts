import { describe, expect, it } from "vitest";

import { loadConfig } from "./config.js";

const hostedR2 = {
  SUPADRIVE_STORAGE_BUCKET: "supadrive-test",
  SUPADRIVE_STORAGE_REGION: "auto",
  SUPADRIVE_STORAGE_ENDPOINT_URL: "https://example.r2.cloudflarestorage.com",
  SUPADRIVE_STORAGE_ACCESS_KEY_ID: "r2-key",
  SUPADRIVE_STORAGE_SECRET_ACCESS_KEY: "r2-secret",
};

describe("API config", () => {
  it("rejects invalid ports and session lifetimes", () => {
    expect(() => loadConfig({ NODE_ENV: "test", PORT: "65536" })).toThrow(
      "PORT must be an integer between 1 and 65535.",
    );
    expect(() => loadConfig({ NODE_ENV: "test", PORT: "not-a-number" })).toThrow(
      "PORT must be an integer between 1 and 65535.",
    );
    expect(() => loadConfig({
      NODE_ENV: "test",
      SUPADRIVE_SESSION_TTL_SECONDS: "1.5",
    })).toThrow("SUPADRIVE_SESSION_TTL_SECONDS must be a positive integer.");
  });

  it("normalizes the optional login allowlist", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      SUPADRIVE_ALLOWED_LOGIN_EMAILS: " Person@Example.com,person@example.com, second@example.com ",
    });

    expect(config.allowedLoginEmails).toEqual(["person@example.com", "second@example.com"]);
  });

  it("defaults legacy storage uploads off and enables only the explicit true value", () => {
    expect(loadConfig({ NODE_ENV: "test" }).allowLegacyStorageUploads).toBe(false);
    expect(loadConfig({ NODE_ENV: "test", SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS: "true" }).allowLegacyStorageUploads).toBe(true);
    expect(loadConfig({ NODE_ENV: "test", SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS: "1" }).allowLegacyStorageUploads).toBe(false);
  });

  it("decodes complete APNs credentials and rejects partial configuration", () => {
    const privateKey = "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----";
    const config = loadConfig({
      NODE_ENV: "test",
      SUPADRIVE_APNS_KEY_ID: "KEY123",
      SUPADRIVE_APNS_TEAM_ID: "TEAM123",
      SUPADRIVE_APNS_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64"),
    });
    expect(config.fileProviderPush).toMatchObject({ keyID: "KEY123", teamID: "TEAM123", privateKey });
    expect(() => loadConfig({ NODE_ENV: "test", SUPADRIVE_APNS_KEY_ID: "KEY123" })).toThrow(
      "SUPADRIVE_APNS_KEY_ID, SUPADRIVE_APNS_TEAM_ID, and SUPADRIVE_APNS_PRIVATE_KEY_BASE64 must be configured together.",
    );
  });

  it("rejects malformed login allowlists", () => {
    expect(() => loadConfig({
      NODE_ENV: "test",
      SUPADRIVE_ALLOWED_LOGIN_EMAILS: "not-an-email",
    })).toThrow("SUPADRIVE_ALLOWED_LOGIN_EMAILS must contain comma-separated email addresses.");
  });

  it("requires storage outside tests", () => {
    expect(() => loadConfig({ NODE_ENV: "development", PORT: "8080" })).toThrow(
      "Missing API storage configuration: SUPADRIVE_STORAGE_BUCKET, SUPADRIVE_STORAGE_REGION.",
    );
  });

  it("requires production storage settings", () => {
    expect(() => loadConfig({ NODE_ENV: "production", PORT: "8080" })).toThrow(
      "Missing API storage configuration: SUPADRIVE_STORAGE_BUCKET, SUPADRIVE_STORAGE_REGION.",
    );
  });

  it("requires production persistence, session, hosted R2, and email settings", () => {
    expect(() => loadConfig({
      NODE_ENV: "production",
      PORT: "8080",
      SUPADRIVE_STORAGE_BUCKET: "supadrive-test",
      SUPADRIVE_STORAGE_REGION: "auto",
    })).toThrow(
      "Missing production API configuration: DATABASE_URL, SESSION_SECRET, SUPADRIVE_STORAGE_ENDPOINT_URL, SUPADRIVE_STORAGE_ACCESS_KEY_ID, SUPADRIVE_STORAGE_SECRET_ACCESS_KEY, EMAIL_PROVIDER_API_KEY, SUPADRIVE_EMAIL_FROM.",
    );
  });

  it("rejects console email in production", () => {
    expect(() => loadConfig({
      NODE_ENV: "production",
      PORT: "8080",
      DATABASE_URL: "postgres://supadrive@example.test/supadrive",
      SESSION_SECRET: "test-secret",
      ...hostedR2,
      SUPADRIVE_EMAIL_PROVIDER: "console",
    })).toThrow("SUPADRIVE_EMAIL_PROVIDER must be resend or postmark in production.");
  });

  it("requires provider credentials for real production email", () => {
    expect(() => loadConfig({
      NODE_ENV: "production",
      PORT: "8080",
      DATABASE_URL: "postgres://supadrive@example.test/supadrive",
      SESSION_SECRET: "test-secret",
      ...hostedR2,
      SUPADRIVE_EMAIL_PROVIDER: "resend",
    })).toThrow(
      "Missing production API configuration: EMAIL_PROVIDER_API_KEY, SUPADRIVE_EMAIL_FROM.",
    );
  });

  it("rejects returned login codes in production", () => {
    expect(() => loadConfig({
      NODE_ENV: "production",
      PORT: "8080",
      DATABASE_URL: "postgres://supadrive@example.test/supadrive",
      SESSION_SECRET: "test-secret",
      ...hostedR2,
      EMAIL_PROVIDER_API_KEY: "email-key",
      SUPADRIVE_EMAIL_FROM: "Supadrive <no-reply@supadrive.app>",
      SUPADRIVE_API_RETURN_LOGIN_CODES: "1",
    })).toThrow("SUPADRIVE_API_RETURN_LOGIN_CODES must not be enabled in production.");
  });
});
