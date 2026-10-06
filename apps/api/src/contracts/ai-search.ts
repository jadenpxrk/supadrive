import { z } from "zod";

export const aiSearchRequestSchema = z.object({
  query: z.string().trim().min(3).max(500),
});

export const aiSearchModelResultSchema = z.object({
  results: z.array(z.object({
    id: z.string(),
    reason: z.string().trim().min(1).max(240),
    timestampSeconds: z.number().nonnegative().nullable(),
  })).max(10),
});

export type AISearchResult = {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
  contentType?: string;
  reason: string;
  timestampSeconds?: number;
};
