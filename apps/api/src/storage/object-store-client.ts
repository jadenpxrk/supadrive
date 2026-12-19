import { S3Client } from "@aws-sdk/client-s3";

export type ObjectStoreCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
};

export type ObjectStoreClientInput = {
  region: string;
  endpointURL?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
};

// The AWS SDK default checksum mode breaks Cloudflare R2 uploads, so checksums stay opt-in.
export function objectStoreClient(input: ObjectStoreClientInput): S3Client {
  const endpoint = input.endpointURL?.trim() || undefined;
  return new S3Client({
    region: input.region || "auto",
    endpoint,
    forcePathStyle: Boolean(endpoint),
    credentials: input.accessKeyId && input.secretAccessKey
      ? {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
          ...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
        }
      : undefined,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}
