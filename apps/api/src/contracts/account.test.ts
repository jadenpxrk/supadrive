import { describe, expect, it } from "vitest";

import { createTeamSchema, googleLoginSchema, scheduleFileSpaceDeletionSchema, verifyLoginCodeSchema } from "./account.js";

describe("account contracts", () => {
  it("accepts valid bounded sign-in and workspace inputs", () => {
    expect(verifyLoginCodeSchema.parse({
      email: " Person@Example.com ",
      code: "123456",
      deviceID: "mac-1",
    })).toEqual({ email: "person@example.com", code: "123456", deviceID: "mac-1" });
    expect(createTeamSchema.parse({ name: "Design", deviceID: "mac-1" })).toEqual({
      name: "Design",
      deviceID: "mac-1",
    });
  });

  it("rejects malformed codes and oversized identity fields", () => {
    expect(verifyLoginCodeSchema.safeParse({
      email: "person@example.com",
      code: "12345",
      deviceID: "mac-1",
    }).success).toBe(false);
    expect(googleLoginSchema.safeParse({
      idToken: "a".repeat(16 * 1024 + 1),
      deviceID: "mac-1",
    }).success).toBe(false);
    expect(createTeamSchema.safeParse({ name: "a".repeat(256), deviceID: "mac-1" }).success).toBe(false);
    expect(scheduleFileSpaceDeletionSchema.safeParse({
      confirmationPhrase: "delete space",
      code: "123456",
    }).success).toBe(true);
    expect(scheduleFileSpaceDeletionSchema.safeParse({
      confirmationPhrase: "Delete Space",
      code: "123456",
    }).success).toBe(false);
  });
});
