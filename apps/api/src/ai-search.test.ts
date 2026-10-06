import { describe, expect, it } from "vitest";

import type { AISearchDocument, AISearchService } from "./services/ai-search.js";
import { FakeFileSpaceObjectStore, createFixture, postJSON } from "./files-test-helpers.js";

describe("AI file search", () => {
  it("is unavailable without a server-side OpenAI configuration", async () => {
    const fixture = await createFixture(new FakeFileSpaceObjectStore());
    const response = await postJSON(fixture.app, `${fixture.basePath}/ai-search`, { query: "blue pricing page" }, fixture.token);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "AI search is not configured." });
  });

  it("searches authorized file metadata without downloading originals", async () => {
    const objectStore = new FakeFileSpaceObjectStore(JSON.stringify({
      schemaVersion: 1,
      workspace: "Test Workspace",
      files: [
        {
          fileID: "assumption",
          path: "Finance/assumptions.pdf",
          logicalSizeBytes: 24,
          modifiedTime: "2026-08-13T12:00:00.000Z",
          type: "application/pdf",
          key: "objects/assumptions.pdf",
        },
        {
          fileID: "clip",
          path: "Video/final_final_v3.mp4",
          logicalSizeBytes: 1_000,
          modifiedTime: "2026-08-12T12:00:00.000Z",
          type: "video/mp4",
          key: "objects/final.mp4",
        },
      ],
    }));
    objectStore.objects.set("objects/assumptions.pdf", Buffer.from("%PDF-1.4 15% revenue"));
    let received: AISearchDocument[] = [];
    const aiSearchService: AISearchService = {
      async search(query, documents) {
        expect(query).toBe("the PDF with the 15% revenue assumption");
        received = documents;
        const match = documents.find((document) => document.name === "assumptions.pdf")!;
        return [{ id: match.id, reason: "Contains the 15% revenue assumption.", timestampSeconds: null }];
      },
    };
    const fixture = await createFixture(objectStore, undefined, undefined, undefined, aiSearchService);

    const response = await postJSON(
      fixture.app,
      `${fixture.basePath}/ai-search`,
      { query: "the PDF with the 15% revenue assumption" },
      fixture.token,
    );

    expect(response.status, await response.clone().text()).toBe(200);
    expect(received.find((document) => document.name === "assumptions.pdf")).toMatchObject({
      name: "assumptions.pdf",
      path: "Finance/assumptions.pdf",
      contentType: "application/pdf",
    });
    await expect(response.json()).resolves.toEqual({
      results: [{
        id: expect.any(String),
        name: "assumptions.pdf",
        path: "/Finance/assumptions.pdf",
        sizeBytes: 24,
        contentType: "application/pdf",
        reason: "Contains the 15% revenue assumption.",
      }],
    });
  });

  it("requires an authenticated filespace session", async () => {
    const aiSearchService: AISearchService = { async search() { return []; } };
    const fixture = await createFixture(new FakeFileSpaceObjectStore(), undefined, undefined, undefined, aiSearchService);
    const response = await fixture.app.request(`${fixture.basePath}/ai-search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "night camera clip" }),
    });

    expect(response.status).toBe(401);
  });
});
