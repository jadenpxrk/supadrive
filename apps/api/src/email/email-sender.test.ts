import { describe, expect, it } from "vitest";

import { formatLoginCodeExpiry, ResendEmailSender } from "./email-sender.js";

describe("email sender", () => {
  it("formats login code expiry as readable UTC text", () => {
    expect(formatLoginCodeExpiry("2026-07-06T00:13:06.558Z")).toBe("Jul 6, 2026, 12:13 AM UTC");
  });

  it("bounds outbound email requests with a timeout signal", async () => {
    const sender = new ResendEmailSender(
      { apiKey: "test-key", from: "Supadrive <no-reply@example.com>" },
      async (_input, init) => {
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return new Response(null, { status: 200 });
      },
    );

    await sender.sendLoginCode({
      email: "person@example.com",
      code: "123456",
      expiresAt: "2026-08-30T12:10:00.000Z",
    });
  });
});
