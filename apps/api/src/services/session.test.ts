import { describe, expect, it } from "vitest";

import { createLoginCode, loginCodeExpiry, sessionExpiry } from "./session.js";

describe("session helpers", () => {
  it("creates fixed-width numeric login codes", () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      expect(createLoginCode()).toMatch(/^\d{6}$/);
    }
  });

  it("calculates login-code and session expiry timestamps", () => {
    const now = new Date("2026-08-30T12:00:00.000Z");

    expect(loginCodeExpiry(now)).toBe("2026-08-30T12:10:00.000Z");
    expect(sessionExpiry(now, 3_600)).toBe("2026-08-30T13:00:00.000Z");
  });
});
