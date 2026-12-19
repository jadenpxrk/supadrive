import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { GoogleIDTokenVerifier, type GoogleAccountVerifier } from "./auth/google-id-token.js";
import type { ApiConfig } from "./config.js";
import { loadConfig } from "./config.js";
import { createEmailSender, type EmailSender } from "./email/email-sender.js";
import type { ReadinessCheck, SupadriveRouteContext } from "./routes/app-context.js";
import { registerAuthRoutes } from "./routes/auth-routes.js";
import { registerAISearchRoutes } from "./routes/ai-search-routes.js";
import { registerBranchRoutes } from "./routes/branch-routes.js";
import { registerE2eeRoutes } from "./routes/e2ee-routes.js";
import { registerFileSpaceRoutes } from "./routes/file-space-routes.js";
import { registerFilesApiRoutes } from "./routes/files-api-routes.js";
import { registerKeyRoutes } from "./routes/key-routes.js";
import { registerMcpRoutes } from "./routes/mcp-routes.js";
import { registerStorageRoutes, type StorageBucketValidator } from "./routes/storage-routes.js";
import { registerThumbnailRoutes } from "./routes/thumbnail-routes.js";
import { registerTeamRoutes } from "./routes/team-routes.js";
import { RequestRateLimiter, type RateLimiter } from "./security/rate-limiter.js";
import { createStsCredentialProvider, type StsCredentialProvider } from "./services/aws-sts.js";
import { createKeyWrapper, deriveMasterKey, type KeyWrapper } from "./services/envelope-crypto.js";
import { FileSpaceEventBroker } from "./services/file-space-events.js";
import { createFileProviderPushSender, type FileProviderPushSender } from "./services/file-provider-push.js";
import { OpenAIAISearchService, type AISearchService } from "./services/ai-search.js";
import { UnconfiguredStorageGrantIssuer, type StorageGrantIssuer } from "./storage/storage-grant-issuer.js";
import { UnconfiguredFileSpaceObjectStore, type FileSpaceObjectStore } from "./storage/file-space-object-store.js";
import type { AccountStore } from "./store/account-store.js";
import { MemoryAccountStore } from "./store/memory-account-store.js";

export type { ReadinessCheck };

export type AppDependencies = {
  config?: ApiConfig;
  store?: AccountStore;
  emailSender?: EmailSender;
  googleAccountVerifier?: GoogleAccountVerifier;
  storageGrantIssuer?: StorageGrantIssuer;
  fileSpaceObjectStore?: FileSpaceObjectStore;
  readiness?: ReadinessCheck;
  now?: () => Date;
  rateLimiter?: RateLimiter;
  fileSpaceEvents?: FileSpaceEventBroker;
  fileProviderPushSender?: FileProviderPushSender;
  aiSearchService?: AISearchService;
  keyWrapper?: KeyWrapper;
  stsCredentialProvider?: StsCredentialProvider;
  storageBucketValidator?: StorageBucketValidator;
};

export function createApp(deps: AppDependencies = {}): Hono {
  const config = deps.config ?? loadConfig();
  const store = deps.store ?? new MemoryAccountStore();
  const emailSender = deps.emailSender ?? createEmailSender(config.email);
  const googleAccountVerifier = deps.googleAccountVerifier
    ?? (config.google.clientID ? new GoogleIDTokenVerifier({ clientID: config.google.clientID }) : undefined);
  const storageGrantIssuer = deps.storageGrantIssuer ?? new UnconfiguredStorageGrantIssuer();
  const fileSpaceObjectStore = deps.fileSpaceObjectStore ?? new UnconfiguredFileSpaceObjectStore();
  const readiness = deps.readiness;
  const now = deps.now ?? (() => new Date());
  const rateLimiter = deps.rateLimiter ?? new RequestRateLimiter(() => now().getTime());
  const fileSpaceEvents = deps.fileSpaceEvents ?? new FileSpaceEventBroker();
  const fileProviderPushSender = deps.fileProviderPushSender ?? createFileProviderPushSender(config.fileProviderPush);
  const aiSearchService = deps.aiSearchService
    ?? (config.openAI?.apiKey && config.openAI.model
      ? new OpenAIAISearchService(config.openAI.apiKey, config.openAI.model)
      : undefined);
  const masterKey = deriveMasterKey(config);
  const keyWrapper = deps.keyWrapper ?? createKeyWrapper(config);
  const stsCredentialProvider = deps.stsCredentialProvider ?? createStsCredentialProvider(config);
  const storageBucketValidator = deps.storageBucketValidator;
  const app = new Hono();

  const notifyCommittedRevision: SupadriveRouteContext["notifyCommittedRevision"] = async (
    scope,
    revision,
    originDeviceID,
  ) => {
    fileSpaceEvents.publish({
      fileSpaceID: scope.fileSpaceID,
      revision,
      ...(scope.branchID ? { branchID: scope.branchID } : {}),
      emittedAt: now().toISOString(),
    });
    try {
      const tokens = await store.fileProviderPushTokens(scope);
      const results = await Promise.allSettled(tokens
        .filter((token) => token.deviceID !== originDeviceID)
        .map((token) => fileProviderPushSender.send({ token: token.token, environment: token.environment, domainID: scope.fileSpaceID })));
      for (const result of results) {
        if (result.status === "rejected") console.error("file provider push failed", result.reason);
      }
    } catch (error) {
      console.error("file provider push lookup failed", error);
    }
  };

  const ctx: SupadriveRouteContext = {
    config,
    store,
    emailSender,
    googleAccountVerifier,
    storageGrantIssuer,
    fileSpaceObjectStore,
    readiness,
    now,
    rateLimiter,
    fileSpaceEvents,
    fileProviderPushSender,
    aiSearchService,
    keyWrapper,
    masterKey,
    stsCredentialProvider,
    storageBucketValidator,
    notifyCommittedRevision,
    loginCodeAddressLimit: { limit: 10, windowMs: 60 * 60 * 1_000 },
    loginCodeEmailLimit: { limit: 5, windowMs: 15 * 60 * 1_000 },
    loginVerifyAddressLimit: { limit: 30, windowMs: 15 * 60 * 1_000 },
    loginVerifyEmailLimit: { limit: 10, windowMs: 15 * 60 * 1_000 },
  };

  app.use("*", async (context, next) => {
    await next();
    context.header("Strict-Transport-Security", "max-age=31536000");
  });

  app.use("/v1/*", async (context, next) => {
    await next();
    context.header("Cache-Control", "no-store");
    context.header("Referrer-Policy", "no-referrer");
    context.header("X-Content-Type-Options", "nosniff");
    context.header("X-Frame-Options", "DENY");
  });

  app.use("/v1/*", bodyLimit({
    maxSize: 1024 * 1024,
    onError: (context) => context.json({ error: "request body too large" }, 413),
  }));

  registerAuthRoutes(app, ctx);
  registerTeamRoutes(app, ctx);
  registerStorageRoutes(app, ctx);
  registerFileSpaceRoutes(app, ctx);
  registerKeyRoutes(app, ctx);
  registerBranchRoutes(app, ctx);
  registerFilesApiRoutes(app, ctx);
  registerE2eeRoutes(app, ctx);
  registerMcpRoutes(app, ctx);
  registerAISearchRoutes(app, ctx);
  registerThumbnailRoutes(app, ctx);
  app.notFound((context) => context.text("not found", 404));
  return app;
}
