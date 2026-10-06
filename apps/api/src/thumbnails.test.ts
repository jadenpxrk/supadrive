import { describe, expect, it } from "vitest";
import { createFixture, FakeFileSpaceObjectStore, postJSON } from "./files-test-helpers.js";

// A bounded JPEG frame header for validating the preview transport contract.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 240, 1, 64, 1, 1, 0x11, 0, 0xff, 0xd9]).toString("base64");

async function setup() {
  const fixture = await createFixture(new FakeFileSpaceObjectStore());
  const created = await postJSON(fixture.app, `${fixture.basePath}/items`, {
    deviceID: "ios-test", idempotencyKey: "preview-file", baseRevision: 0,
    kind: "file", name: "Clip & take.mp4", contentType: "video/mp4", sizeBytes: 42,
  }, fixture.token);
  const pending = await created.json() as { item: { id: string }; upload: { id: string; objectKey: string } };
  const url = `${fixture.basePath}/thumbnail?path=${encodeURIComponent("/Clip & take.mp4")}`;
  const put = (body: unknown, token = fixture.token) => fixture.app.request(url, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { ...fixture, pending, url, put };
}

describe("shared thumbnails", () => {
  it("stores the thumbnail before publishing the file or its revision event", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const f = await createFixture(objectStore);
    let release!: () => void;
    let started!: () => void;
    const writing = new Promise<void>((resolve) => { started = resolve; });
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const put = objectStore.putThumbnail.bind(objectStore);
    objectStore.putThumbnail = async (input) => { started(); await blocked; await put(input); };
    const request = {
      deviceID: "ios-test", idempotencyKey: "atomic-preview", baseRevision: 0,
      kind: "file", name: "instant.mp4", contentType: "video/mp4", sizeBytes: 42, thumbnailJPEG: jpeg,
    };
    const pending = postJSON(f.app, `${f.basePath}/items`, request, f.token);
    await writing;
    expect(objectStore.published).toHaveLength(0);
    let readCompleted = false;
    const concurrentRead = f.app.request(`${f.basePath}/items`, { headers: { Authorization: `Bearer ${f.secondaryToken}` } }).then((response) => { readCompleted = true; return response; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(readCompleted).toBe(false);
    release();
    expect((await pending).status).toBe(201);
    expect(await (await concurrentRead).json()).toMatchObject({ revision: 1, items: [{ name: "instant.mp4" }] });
    const controller = new AbortController();
    const events = await f.app.request(`${f.basePath}/events?after=0`, { headers: { Authorization: `Bearer ${f.secondaryToken}` }, signal: controller.signal });
    const event = await events.body!.getReader().read();
    controller.abort();
    expect(new TextDecoder().decode(event.value)).toContain('"revision":1');
    const preview = await f.app.request(`${f.basePath}/thumbnail?path=instant.mp4`, { headers: { Authorization: `Bearer ${f.secondaryToken}` } });
    expect(await preview.json()).toMatchObject({ jpeg, uploading: true });
    expect((await postJSON(f.app, `${f.basePath}/items`, request, f.token)).status).toBe(201);
    expect(objectStore.thumbnails.size).toBe(1);
    expect(objectStore.verifications).toBe(0);
  });

  it("does not publish a file when its thumbnail cannot be stored", async () => {
    const objectStore = new FakeFileSpaceObjectStore();
    const f = await createFixture(objectStore);
    objectStore.putThumbnail = async () => { throw new Error("storage unavailable"); };
    const response = await postJSON(f.app, `${f.basePath}/items`, {
      deviceID: "ios-test", idempotencyKey: "failed-preview", baseRevision: 0,
      kind: "file", name: "failed.mp4", sizeBytes: 42, thumbnailJPEG: jpeg,
    }, f.token);
    expect(response.status).toBeGreaterThanOrEqual(400);
    const snapshot = await f.app.request(`${f.basePath}/items`, { headers: { Authorization: `Bearer ${f.token}` } });
    expect(await snapshot.json()).toMatchObject({ revision: 0, items: [] });
  });

  it("shares a preview with another device before the video finishes uploading", async () => {
    const f = await setup();
    const response = await f.put({ objectKey: f.pending.upload.objectKey, jpeg });
    expect(response.status, await response.clone().text()).toBe(200);
    const read = await f.app.request(f.url, { headers: { Authorization: `Bearer ${f.secondaryToken}` } });
    expect(await read.json()).toEqual({ objectKey: f.pending.upload.objectKey, uploading: true, jpeg });
    expect(f.objectStore?.verifications).toBe(0);
    f.objectStore?.uploadedSizes.set(f.pending.upload.objectKey, 42);
    await postJSON(f.app, `${f.basePath}/uploads/${f.pending.upload.id}/finalize`, {
      deviceID: "ios-test", idempotencyKey: "finish", baseRevision: 0,
    }, f.token);
    const complete = await f.app.request(f.url, { headers: { Authorization: `Bearer ${f.secondaryToken}` } });
    expect(await complete.json()).toEqual({ objectKey: f.pending.upload.objectKey, uploading: false, jpeg });
  });

  it("rejects unauthenticated, invalid, oversized and stale previews", async () => {
    const f = await setup();
    expect((await f.app.request(f.url)).status).toBe(401);
    expect((await f.put({ objectKey: "wrong", jpeg })).status).toBe(409);
    expect((await f.put({ objectKey: f.pending.upload.objectKey, jpeg: "YWJj" })).status).toBe(400);
    expect((await f.put({ objectKey: f.pending.upload.objectKey, jpeg: "A".repeat(200_000) })).status).toBe(413);
    const user = await f.store.createUser({ email: "outsider@example.com" });
    const session = await f.store.createSession({ userID: user.id, deviceID: "outsider", expiresAt: "2027-01-01T00:00:00.000Z" });
    expect((await f.put({ objectKey: f.pending.upload.objectKey, jpeg }, session.token)).status).toBe(404);
    expect((await f.app.request(f.url, { headers: { Authorization: `Bearer ${session.token}` } })).status).toBe(404);
  });
});
