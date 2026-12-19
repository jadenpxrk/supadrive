import type { Hono } from "hono";

import type { ApiConfig } from "../config.js";
import type { GoogleAccountVerifier } from "../auth/google-id-token.js";
import type { EmailSender } from "../email/email-sender.js";
import type { FileProviderPushSender } from "../services/file-provider-push.js";
import type { FileSpaceEventBroker } from "../services/file-space-events.js";
import type { AISearchService } from "../services/ai-search.js";
import type { StsCredentialProvider } from "../services/aws-sts.js";
import type { KeyWrapper } from "../services/envelope-crypto.js";
import type { RateLimiter, RateLimitPolicy } from "../security/rate-limiter.js";
import type { AccountStore } from "../store/account-store.js";
import type { FileSpaceObjectStore } from "../storage/file-space-object-store.js";
import type { StorageGrantIssuer } from "../storage/storage-grant-issuer.js";
import type { StorageBucketValidator } from "./storage-routes.js";
import { fileSpaceScope } from "./app-helpers.js";

export type ReadinessCheck = {
  check(): Promise<void>;
};

export type SupadriveRouteContext = {
  config: ApiConfig;
  store: AccountStore;
  emailSender: EmailSender;
  googleAccountVerifier?: GoogleAccountVerifier;
  storageGrantIssuer: StorageGrantIssuer;
  fileSpaceObjectStore: FileSpaceObjectStore;
  readiness?: ReadinessCheck;
  now: () => Date;
  rateLimiter: RateLimiter;
  fileSpaceEvents: FileSpaceEventBroker;
  fileProviderPushSender: FileProviderPushSender;
  aiSearchService?: AISearchService;
  keyWrapper: KeyWrapper;
  masterKey: Buffer | null;
  stsCredentialProvider?: StsCredentialProvider;
  storageBucketValidator?: StorageBucketValidator;
  notifyCommittedRevision: (
    scope: ReturnType<typeof fileSpaceScope> & { branchID?: string },
    revision: number,
    originDeviceID?: string,
  ) => Promise<void>;
  loginCodeAddressLimit: RateLimitPolicy;
  loginCodeEmailLimit: RateLimitPolicy;
  loginVerifyAddressLimit: RateLimitPolicy;
  loginVerifyEmailLimit: RateLimitPolicy;
};

export type RegisterRoutes = (app: Hono, ctx: SupadriveRouteContext) => void;
