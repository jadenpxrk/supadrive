import { describe, expect, it } from "vitest";

import { FileSpaceEventBroker } from "./file-space-events.js";

describe("FileSpaceEventBroker", () => {
  it("coalesces pending revisions and isolates Spaces", async () => {
    const broker = new FileSpaceEventBroker();
    const first = broker.subscribe("space-1");
    const second = broker.subscribe("space-2");

    broker.publish({ fileSpaceID: "space-1", revision: 3, emittedAt: "2026-08-14T12:00:00.000Z" });
    broker.publish({ fileSpaceID: "space-1", revision: 4, emittedAt: "2026-08-14T12:00:01.000Z" });

    await expect(first.next(50)).resolves.toMatchObject({ fileSpaceID: "space-1", revision: 4 });
    await expect(second.next(5)).resolves.toBeNull();
    first.close();
    second.close();
  });

  it("queues key revocations ahead of coalesced revisions", async () => {
    const broker = new FileSpaceEventBroker();
    const subscription = broker.subscribe("space-1");

    broker.publish({ fileSpaceID: "space-1", revision: 3, emittedAt: "2026-08-14T12:00:00.000Z" });
    broker.publish({ type: "key_revoked", fileSpaceID: "space-1", keyIDs: ["key-1"], emittedAt: "2026-08-14T12:00:01.000Z" });
    broker.publish({ fileSpaceID: "space-1", revision: 4, emittedAt: "2026-08-14T12:00:02.000Z" });

    await expect(subscription.next(50)).resolves.toMatchObject({ type: "key_revoked", keyIDs: ["key-1"] });
    await expect(subscription.next(50)).resolves.toMatchObject({ revision: 4 });
    await expect(subscription.next(5)).resolves.toBeNull();
    subscription.close();
  });

  it("delivers a revision to an active waiter and closes cleanly", async () => {
    const broker = new FileSpaceEventBroker();
    const subscription = broker.subscribe("space-1");
    const pending = subscription.next(100);

    broker.publish({ fileSpaceID: "space-1", revision: 7, emittedAt: "2026-08-14T12:00:00.000Z" });

    await expect(pending).resolves.toMatchObject({ revision: 7 });
    subscription.close();
    await expect(subscription.next(5)).resolves.toBeNull();
  });
});
