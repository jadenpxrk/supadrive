import { HeadBucketCommand } from "@aws-sdk/client-s3";
import type { Hono } from "hono";

import { defaultRegions } from "../config.js";
import { putTeamStorageConfigSchema, type TeamStorageConfigResponse } from "../contracts/storage-config.js";
import type { StsCredentialProvider } from "../services/aws-sts.js";
import { encryptSecretString } from "../services/envelope-crypto.js";
import { objectStoreClient } from "../storage/object-store-client.js";
import { sessionTokenFromAuthorization, type TeamStorageConfigRecord } from "../store/account-store.js";
import type { SupadriveRouteContext } from "./app-context.js";
import { jsonError } from "./errors.js";

export type StorageBucketValidatorInput = {
  teamID: string;
  bucket: string;
  region: string;
  endpointURL?: string;
  accessKeyID?: string;
  secretAccessKey?: string;
  iamRoleArn?: string;
};

export type StorageBucketValidator = (input: StorageBucketValidatorInput) => Promise<void>;

export async function defaultStorageBucketValidator(
  input: StorageBucketValidatorInput,
  stsCredentialProvider?: StsCredentialProvider,
): Promise<void> {
  let credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
  if (input.accessKeyID && input.secretAccessKey) {
    credentials = { accessKeyId: input.accessKeyID, secretAccessKey: input.secretAccessKey };
  } else if (input.iamRoleArn) {
    if (!stsCredentialProvider) {
      throw new Error("AWS STS is not configured for iamRoleArn");
    }
    const assumed = await stsCredentialProvider.assumeRole({
      roleArn: input.iamRoleArn,
      externalId: input.teamID,
      region: input.region,
    });
    credentials = { accessKeyId: assumed.accessKeyId, secretAccessKey: assumed.secretAccessKey, sessionToken: assumed.sessionToken };
  } else {
    return;
  }
  const client = objectStoreClient({ region: input.region, endpointURL: input.endpointURL, ...credentials });
  await client.send(new HeadBucketCommand({ Bucket: input.bucket }));
}

function toStorageConfigResponse(record: TeamStorageConfigRecord): TeamStorageConfigResponse {
  return {
    teamID: record.teamID,
    isCustom: record.isCustom,
    bucket: record.bucket,
    region: record.region,
    endpointURL: record.endpointURL ?? null,
    prefix: record.prefix,
    iamRoleArn: record.iamRoleArn ?? null,
    kmsKeyArn: record.kmsKeyArn ?? null,
    hasCredentials: Boolean(record.accessKeyIDEnc && record.secretAccessKeyEnc),
    updatedAt: record.updatedAt ?? null,
  };
}

export function registerStorageRoutes(app: Hono, ctx: SupadriveRouteContext): void {
  const { config, store, now, masterKey, storageBucketValidator } = ctx;

  app.get("/v1/regions", (context) => {
    const { multiZone, highPerformance } = config.regions ?? defaultRegions;
    return context.json({
      regions: [...new Set([...multiZone, ...highPerformance])],
      multiZoneRegions: multiZone,
      highPerformanceRegions: highPerformance,
    });
  });

  app.get("/v1/teams/:teamID/storage", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const record = await store.teamStorageConfig({
        teamID: context.req.param("teamID"),
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json(toStorageConfigResponse(record));
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.put("/v1/teams/:teamID/storage", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const teamID = context.req.param("teamID");
      const currentTime = now();
      await store.teamStorageConfig({ teamID, token, now: currentTime, storage: config.storage });
      const input = putTeamStorageConfigSchema.parse(await context.req.json());

      let accessKeyIDEnc: string | undefined;
      let secretAccessKeyEnc: string | undefined;
      if (input.accessKeyID && input.secretAccessKey) {
        if (!masterKey) {
          throw new Error("encryption master key is not configured");
        }
        accessKeyIDEnc = encryptSecretString(masterKey, input.accessKeyID);
        secretAccessKeyEnc = encryptSecretString(masterKey, input.secretAccessKey);
      }

      const validator = storageBucketValidator ?? (config.nodeEnv === "test"
        ? undefined
        : (validatorInput: StorageBucketValidatorInput) => defaultStorageBucketValidator(validatorInput, ctx.stsCredentialProvider));
      if (validator) {
        try {
          await validator({
            teamID,
            bucket: input.bucket,
            region: input.region,
            ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
            ...(input.accessKeyID ? { accessKeyID: input.accessKeyID } : {}),
            ...(input.secretAccessKey ? { secretAccessKey: input.secretAccessKey } : {}),
            ...(input.iamRoleArn ? { iamRoleArn: input.iamRoleArn } : {}),
          });
        } catch (validationError) {
          const message = validationError instanceof Error ? validationError.message : "bucket check failed";
          throw new Error(`bucket validation failed: ${message}`);
        }
      }

      const record = await store.setTeamStorageConfig({
        teamID,
        token,
        now: currentTime,
        bucket: input.bucket,
        region: input.region,
        ...(input.endpointURL ? { endpointURL: input.endpointURL } : {}),
        prefix: input.prefix,
        ...(accessKeyIDEnc ? { accessKeyIDEnc } : {}),
        ...(secretAccessKeyEnc ? { secretAccessKeyEnc } : {}),
        ...(input.iamRoleArn ? { iamRoleArn: input.iamRoleArn } : {}),
        ...(input.kmsKeyArn ? { kmsKeyArn: input.kmsKeyArn } : {}),
      });
      return context.json(toStorageConfigResponse(record));
    } catch (error) {
      return jsonError(context, error);
    }
  });

  app.delete("/v1/teams/:teamID/storage", async (context) => {
    try {
      const token = sessionTokenFromAuthorization(context.req.header("authorization"));
      if (!token) {
        return context.text("missing session token", 401);
      }
      const record = await store.deleteTeamStorageConfig({
        teamID: context.req.param("teamID"),
        token,
        now: now(),
        storage: config.storage,
      });
      return context.json(toStorageConfigResponse(record));
    } catch (error) {
      return jsonError(context, error);
    }
  });
}
