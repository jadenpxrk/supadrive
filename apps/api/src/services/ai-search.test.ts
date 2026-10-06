import { describe, expect, it, vi } from "vitest";

import { OpenAIAISearchService } from "./ai-search.js";

describe("OpenAI AI search", () => {
  it("uses the configured low-cost model and parses structured results", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      output: [{ content: [{
        type: "output_text",
        text: JSON.stringify({ results: [{ id: "file-1", reason: "Blue pricing page", timestampSeconds: null }] }),
      }] }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const service = new OpenAIAISearchService("test-key", "gpt-5.6-luna", fetcher);

    await expect(service.search("blue pricing page", [{
      id: "file-1",
      name: "screenshot.png",
      path: "Screenshots/screenshot.png",
      contentType: "image/png",
      previewJPEG: Buffer.from("jpeg").toString("base64"),
    }])).resolves.toEqual([{ id: "file-1", reason: "Blue pricing page", timestampSeconds: null }]);

    expect(fetcher).toHaveBeenCalledOnce();
    const request = fetcher.mock.calls[0]![1]!;
    expect(request.headers).toEqual({ Authorization: "Bearer test-key", "Content-Type": "application/json" });
    const body = JSON.parse(String(request.body)) as {
      model: string;
      reasoning: { effort: string };
      input: unknown[];
    };
    expect(body.model).toBe("gpt-5.6-luna");
    expect(body.reasoning).toEqual({ effort: "medium" });
    expect(JSON.stringify(body.input)).toContain("data:image/jpeg;base64,");
  });

  it("does not accept malformed model output", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      output: [{ content: [{ type: "output_text", text: JSON.stringify({ results: [{ id: "file-1" }] }) }] }],
    }), { status: 200 }));
    const service = new OpenAIAISearchService("test-key", "gpt-5.6-luna", fetcher);

    await expect(service.search("find it", [])).rejects.toThrow();
  });
});
