import { aiSearchModelResultSchema } from "../contracts/ai-search.js";

export type AISearchDocument = {
  id: string;
  name: string;
  path: string;
  contentType?: string;
  previewJPEG?: string;
};

export type AISearchMatch = {
  id: string;
  reason: string;
  timestampSeconds: number | null;
};

export type AISearchService = {
  search(query: string, documents: AISearchDocument[]): Promise<AISearchMatch[]>;
};

export class OpenAIAISearchService implements AISearchService {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async search(query: string, documents: AISearchDocument[]): Promise<AISearchMatch[]> {
    const manifest = documents.map((document) => ({
      id: document.id,
      name: document.name,
      path: document.path,
      contentType: document.contentType,
    }));
    const content: Array<Record<string, unknown>> = [{
      type: "input_text",
      text: [
        `Find the files that best match this memory: ${JSON.stringify(query)}`,
        "Rank only supplied file IDs. Use names, paths, content types, and visual previews.",
        "A preview is labeled by the text immediately before it. Return no result when evidence is weak.",
        "Set timestampSeconds to null unless the supplied evidence explicitly identifies a video timestamp.",
        `Files: ${JSON.stringify(manifest)}`,
      ].join("\n"),
    }];
    for (const document of documents) {
      if (document.previewJPEG) {
        content.push({ type: "input_text", text: `Visual preview for file ID ${document.id}:` });
        content.push({ type: "input_image", detail: "low", image_url: `data:image/jpeg;base64,${document.previewJPEG}` });
      }
    }

    const response = await this.fetcher("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        reasoning: { effort: "medium" },
        input: [{ role: "user", content }],
        text: {
          format: {
            type: "json_schema",
            name: "supadrive_search_results",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              properties: {
                results: {
                  type: "array",
                  maxItems: 10,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      id: { type: "string" },
                      reason: { type: "string" },
                      timestampSeconds: { type: ["number", "null"] },
                    },
                    required: ["id", "reason", "timestampSeconds"],
                  },
                },
              },
              required: ["results"],
            },
          },
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`OpenAI search failed (${response.status})`);
    }
    const payload = await response.json() as {
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    };
    const outputText = payload.output
      ?.flatMap((item) => item.content ?? [])
      .find((item) => item.type === "output_text")?.text;
    if (!outputText) {
      throw new Error("OpenAI search returned no results");
    }
    return aiSearchModelResultSchema.parse(JSON.parse(outputText)).results;
  }
}
