import type { Hono } from "hono";

import type { SupadriveRouteContext } from "./app-context.js";
import { registerFilesApiContentRoutes } from "./files-api-content-routes.js";
import { registerFilesApiMutationRoutes } from "./files-api-mutation-routes.js";
import { registerFilesApiSecurityRoutes } from "./files-api-security-routes.js";
import { registerFilesApiUploadRoutes } from "./files-api-upload-routes.js";

export {
  buildChildIndex,
  parseByteRange,
  parseSpacePath,
  resolveFilesTarget,
  resolvePathFromIndex,
  resolvePathItem,
  type FilesTarget,
} from "./files-api-helpers.js";

export function registerFilesApiRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  registerFilesApiSecurityRoutes(app, ctx);
  registerFilesApiUploadRoutes(app, ctx);
  registerFilesApiContentRoutes(app, ctx);
  registerFilesApiMutationRoutes(app, ctx);
}
