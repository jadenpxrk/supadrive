import { createHash } from "node:crypto";
import type { Hono } from "hono";

import { aiSearchRequestSchema, type AISearchResult } from "../contracts/ai-search.js";
import { thumbnailObjectKey } from "../contracts/thumbnails.js";
import type { FileSpaceItem } from "../contracts/files.js";
import type { AISearchDocument } from "../services/ai-search.js";
import { isEncryptedEnvelope } from "../services/envelope-crypto.js";
import { sessionTokenFromAuthorization } from "../store/account-store.js";
import { bootstrapFileSpace, decryptThumbnail, fileSpaceDekResolver, fileSpaceScope, itemPaths, rateLimit, resolveStorageCredentials } from "./app-helpers.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";

const maxSearchDocuments = 100;
const maxVisualPreviews = 24;

export function registerAISearchRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  app.post("/v1/teams/:teamID/workspaces/:workspaceID/file-spaces/:fileSpaceID/ai-search", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) return context.text("missing session token", 401);
      if (!ctx.aiSearchService) return context.json({ error: "AI search is not configured." }, 503);
      const limited = await rateLimit(
        context,
        ctx.rateLimiter,
        `ai-search:${createHash("sha256").update(token).digest("hex")}`,
        { limit: 20, windowMs: 60_000 },
      );
      if (limited) return limited;

      const input = aiSearchRequestSchema.parse(await context.req.json());
      const scope = fileSpaceScope(context, token, ctx.now(), ctx.config.storage, "read");
      const grantContext = await ctx.store.storageGrantContext(scope);
      if (grantContext.fileSpace.encryptionMode === "client_e2ee") {
        return context.json({ error: "AI search is disabled on client_e2ee drives", code: "client_e2ee_forbidden" }, 403);
      }
      const credentials = await resolveStorageCredentials(ctx, grantContext);
      await bootstrapFileSpace(ctx.fileSpaceObjectStore, ctx.store, grantContext, scope, credentials);
      const snapshot = await ctx.store.fileSpaceSnapshot(scope);
      const paths = itemPaths(snapshot.items);
      const candidates = snapshot.items
        .filter((item) => item.kind === "file" && item.uploadStatus !== "uploading")
        .sort((left, right) => candidateScore(right, paths.get(right.id) ?? right.name, input.query)
          - candidateScore(left, paths.get(left.id) ?? left.name, input.query))
        .slice(0, maxSearchDocuments);
      const visualIDs = new Set(candidates.filter(isVisualFile).slice(0, maxVisualPreviews).map((item) => item.id));
      const storage = grantContext.appConfig;
      const resolveDek = grantContext.fileSpace.encryptionMode === "managed_kms"
        ? fileSpaceDekResolver(ctx.store, ctx.keyWrapper, scope)
        : null;

      const documents = await Promise.all(candidates.map(async (item): Promise<AISearchDocument> => {
        const path = paths.get(item.id) ?? item.name;
        const thumbKey = item.objectKey ? thumbnailObjectKey(storage.objectPrefix!, item.id, item.objectKey) : null;
        let preview = visualIDs.has(item.id) && thumbKey
          ? await ctx.fileSpaceObjectStore.getThumbnail({
            bucket: storage.bucket!,
            region: storage.region!,
            endpointURL: storage.endpointURL,
            objectKey: thumbKey,
            ...(credentials ? { credentials } : {}),
          }).catch(() => null)
          : null;
        if (preview && resolveDek && thumbKey && isEncryptedEnvelope(preview)) {
          preview = await decryptThumbnail(resolveDek, Buffer.from(preview), `${scope.fileSpaceID}:thumb:${thumbKey}`, item.dekVersion ?? 1);
        }
        return {
          id: item.id,
          name: item.name,
          path,
          ...(item.contentType ? { contentType: item.contentType } : {}),
          ...(preview ? { previewJPEG: Buffer.from(preview).toString("base64") } : {}),
        };
      }));
      const matches = await ctx.aiSearchService.search(input.query, documents);
      const byID = new Map(candidates.map((item) => [item.id, item]));
      const results: AISearchResult[] = [];
      for (const match of matches) {
        const item = byID.get(match.id);
        if (!item || results.some((result) => result.id === item.id)) continue;
        results.push({
          id: item.id,
          name: item.name,
          path: `/${paths.get(item.id) ?? item.name}`,
          sizeBytes: item.sizeBytes ?? 0,
          ...(item.contentType ? { contentType: item.contentType } : {}),
          reason: match.reason,
          ...(match.timestampSeconds === null ? {} : { timestampSeconds: match.timestampSeconds }),
        });
      }
      return context.json({ results });
    } catch (error) {
      return jsonError(context, error);
    }
  });
}

function candidateScore(item: FileSpaceItem, path: string, query: string): number {
  const haystack = path.toLowerCase();
  const lexical = query.toLowerCase().split(/\W+/).filter((word) => word.length > 2)
    .reduce((score, word) => score + (haystack.includes(word) ? 100 : 0), 0);
  const searchable = isVisualFile(item) || isPDF(item) || isTextFile(item) ? 10 : 0;
  return lexical + searchable + Date.parse(item.modifiedAt) / 1e15;
}

function isVisualFile(item: FileSpaceItem): boolean {
  return /^(image|video)\//.test(item.contentType ?? "")
    || /\.(mov|mp4|m4v|avi|mkv|webm|jpe?g|png|heic|heif|gif|webp|tiff?)$/i.test(item.name);
}

function isPDF(item: FileSpaceItem): boolean {
  return item.contentType === "application/pdf" || /\.pdf$/i.test(item.name);
}

function isTextFile(item: FileSpaceItem): boolean {
  return /^(text\/|application\/(json|xml))/.test(item.contentType ?? "")
    || /\.(txt|md|csv|json|xml)$/i.test(item.name);
}
