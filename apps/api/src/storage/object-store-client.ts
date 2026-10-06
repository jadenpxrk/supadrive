import { S3Client } from "@aws-sdk/client-s3";

export type ObjectStoreClientInput = {
  region: string;
  endpointURL?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
};

// The AWS SDK default checksum mode breaks Cloudflare R2 uploads, so checksums stay opt-in.
export function objectStoreClient(input: ObjectStoreClientInput): S3Client {
  return new S3Client({
    region: input.region || "auto",
    endpoint: input.endpointURL,
    forcePathStyle: Boolean(input.endpointURL),
    credentials: input.accessKeyId && input.secretAccessKey
      ? {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
        }
      : undefined,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}
